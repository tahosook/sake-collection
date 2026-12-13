import { BottleRecord, SAKE_CATEGORIES, SakeCategory } from '../types/sake';
import { calculateOpenedDays, getTodayDateString } from './bottleUtils';
import {
  CATEGORY_ATTRIBUTE_LABELS,
  getBottleVintageYear,
  hasVintageYearCategory,
} from './categories';
import { generateGroupKey, isInStockBottle, normalizeSakeName } from './sortAndGroup';
import { isValidCalendarDate } from './validation';

export const OPENED_BOTTLE_PREFERENCES = [
  'prefer_opened',
  'opened_only',
  'no_preference',
] as const;

export type OpenedBottlePreference = (typeof OPENED_BOTTLE_PREFERENCES)[number];

export const REFERENCE_PRICE_FILTER_OPTIONS = ['all', 'under_5000'] as const;
export type ReferencePriceFilter = (typeof REFERENCE_PRICE_FILTER_OPTIONS)[number];
export const REFERENCE_PRICE_UNDER_5000_LIMIT_YEN = 5000;

export const NO_MATCHING_BOTTLES_MESSAGE =
  '条件に一致するお酒がありません。種類の選択・相場目安の価格帯・「開封済みの扱い」を見直してください。';

export const FIXED_SUGGESTION_COUNT = 5;

export const MAX_MEAL_DESCRIPTION_CHARS = 500;
export const MAX_ADDITIONAL_NOTE_CHARS = 200;
export const MAX_TASTE_SUMMARY_CHARS = 45;
export const SHORT_TASTE_SUMMARY_CHARS = 20;
export const PROMPT_AUTO_COMPACT_THRESHOLD = 20000;
export const PROMPT_LENGTH_WARN_THRESHOLD = 25000;

export const TASTE_SUMMARY_MODES = ['full', 'short', 'omitted'] as const;
export type TasteSummaryMode = (typeof TASTE_SUMMARY_MODES)[number];

export const PAIRING_QUICK_PREFERENCE_CHIPS = [
  'さっぱり合わせたい',
  'しっかり・重めが良い',
  '燗酒・お湯割りも可',
  'ソーダ割り・ハイボール向け',
  '低アルコール寄り',
  '少し特別な一本を開けたい',
] as const;

/** 相談フォームの入力条件 */
export interface FoodPairingConsultInput {
  mealDescription: string;
  openedPreference: OpenedBottlePreference;
  referencePriceFilter: ReferencePriceFilter;
  selectedCategories: SakeCategory[];
  additionalNote: string;
}

/**
 * プロンプト生成用のプライバシー遮断済みグループスナップショット
 * purchaseInfo / tastingNote / referencePrice / wantToBuyAgain / sources / photoIds は
 * 型定義上いっさい保持しない。
 */
export interface PairingBottleGroup {
  groupKey: string;
  name: string;
  category: SakeCategory;
  volumeMl: number | null;
  abv: number | null;
  vintageYear: number | null;
  formattedAttributes: string[];
  openedCount: number;
  unopenedCount: number;
  earliestOpenedDate: string | null;
  earliestOpenedDays: number | null;
  tasteSummary: string | null;
}

/** 種類別セクション */
export interface PairingCategorySection {
  category: SakeCategory;
  groups: PairingBottleGroup[];
}

/** 対象在庫の集計統計 */
export interface PairingInventorySummary {
  totalGroups: number;
  totalBottles: number;
  openedBottles: number;
  unopenedBottles: number;
  categoryBottleCounts: Array<{ category: SakeCategory; count: number }>;
}

/** プロンプト構築結果 */
export type BuildFoodPairingPromptResult =
  | {
      ok: true;
      prompt: string;
      charCount: number;
      isLongPrompt: boolean;
      tasteSummaryMode: TasteSummaryMode;
      summary: Omit<PairingInventorySummary, 'categoryBottleCounts'>;
      sections: PairingCategorySection[];
    }
  | {
      ok: false;
      reason: 'empty_meal' | 'meal_too_long' | 'note_too_long' | 'no_matching_bottles';
      message: string;
    };

function normalizeInlineText(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeMultilineText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n')
    .trim();
}

function truncateTasteSummary(
  text: string,
  maxChars: number = MAX_TASTE_SUMMARY_CHARS
): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) {
    return text;
  }
  if (maxChars <= 1) {
    return chars.slice(0, Math.max(0, maxChars)).join('');
  }
  return `${chars.slice(0, maxChars - 1).join('')}…`;
}

function getValidOpenedDate(bottle: BottleRecord): string | null {
  if (bottle.status !== 'opened' || !bottle.openedDate) {
    return null;
  }
  return isValidCalendarDate(bottle.openedDate) ? bottle.openedDate : null;
}

/**
 * グループ内ボトルの代表値決定・補完用の決定論的比較関数
 * （購入情報・登録日・更新日・感想メモに一切依存しない）
 */
function compareBottlesWithinGroupForPairing(a: BottleRecord, b: BottleRecord): number {
  if (a.status !== b.status) {
    return a.status === 'opened' ? -1 : 1;
  }

  if (a.status === 'opened' && b.status === 'opened') {
    const dateA = getValidOpenedDate(a);
    const dateB = getValidOpenedDate(b);
    if (dateA !== dateB) {
      if (dateA === null) return 1;
      if (dateB === null) return -1;
      return dateA.localeCompare(dateB);
    }
  }

  return a.id.localeCompare(b.id);
}

/**
 * 同一種類セクション内のグループ並び順比較関数
 * （購入情報に一切依存しない決定論的順序）
 */
function comparePairingGroups(a: PairingBottleGroup, b: PairingBottleGroup): number {
  const hasOpenedA = a.openedCount > 0;
  const hasOpenedB = b.openedCount > 0;
  if (hasOpenedA !== hasOpenedB) {
    return hasOpenedA ? -1 : 1;
  }

  if (hasOpenedA && hasOpenedB && a.earliestOpenedDate !== b.earliestOpenedDate) {
    if (a.earliestOpenedDate === null) return 1;
    if (b.earliestOpenedDate === null) return -1;
    return a.earliestOpenedDate.localeCompare(b.earliestOpenedDate);
  }

  const nameDiff = a.name.localeCompare(b.name, 'ja');
  if (nameDiff !== 0) {
    return nameDiff;
  }

  if (a.volumeMl !== b.volumeMl) {
    if (a.volumeMl === null) return 1;
    if (b.volumeMl === null) return -1;
    return a.volumeMl - b.volumeMl;
  }

  if (a.vintageYear !== b.vintageYear) {
    if (a.vintageYear === null) return 1;
    if (b.vintageYear === null) return -1;
    return a.vintageYear - b.vintageYear;
  }

  return a.groupKey.localeCompare(b.groupKey);
}

function formatAttributeToken(key: string, rawValue: string | number): string | null {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) return null;
    if (key === 'vintageYear') {
      return `${rawValue}年`;
    }
    return String(rawValue);
  }

  const normalized = normalizeInlineText(rawValue);
  if (normalized.length === 0) return null;

  switch (key) {
    case 'ricePolishingRatio':
      return normalized.startsWith('精米') ? normalized : `精米${normalized}`;
    case 'vintageYear':
      return normalized.endsWith('年') ? normalized : `${normalized}年`;
    case 'botanicals':
      return `ボタニカル:${normalized}`;
    case 'ingredients':
      return `原料:${normalized}`;
    case 'baseLiquor':
      return `ベース:${normalized}`;
    default:
      return normalized;
  }
}

function extractFormattedAttributes(
  category: SakeCategory,
  sortedGroupBottles: BottleRecord[]
): string[] {
  const allowedLabelMap = CATEGORY_ATTRIBUTE_LABELS[category] ?? {};
  const allowedKeys = Object.keys(allowedLabelMap);
  const tokens: string[] = [];

  for (const key of allowedKeys) {
    for (const bottle of sortedGroupBottles) {
      const attrs = (bottle.categoryAttributes ?? {}) as Record<string, unknown>;
      if (!Object.hasOwn(attrs, key)) continue;
      const val = attrs[key];
      if (typeof val !== 'string' && typeof val !== 'number') continue;
      const formatted = formatAttributeToken(key, val);
      if (formatted !== null) {
        tokens.push(formatted);
        break;
      }
    }
  }

  return tokens;
}

function extractTasteSummary(sortedGroupBottles: BottleRecord[]): string | null {
  for (const bottle of sortedGroupBottles) {
    const taste = bottle.description?.tasteProfile;
    if (typeof taste === 'string') {
      const normalized = normalizeInlineText(taste);
      if (normalized.length > 0) {
        return truncateTasteSummary(normalized);
      }
    }
  }

  for (const bottle of sortedGroupBottles) {
    const summary = bottle.description?.summary;
    if (typeof summary === 'string') {
      const normalized = normalizeInlineText(summary);
      if (normalized.length > 0) {
        return truncateTasteSummary(normalized);
      }
    }
  }

  return null;
}

function formatStatusTag(group: PairingBottleGroup): string | null {
  const { openedCount, unopenedCount, earliestOpenedDays } = group;
  const daysSuffix = earliestOpenedDays !== null ? `(${earliestOpenedDays}日)` : '';

  if (openedCount === 1 && unopenedCount === 0) {
    return `開封${daysSuffix}`;
  }
  if (openedCount >= 2 && unopenedCount === 0) {
    const oldestSuffix = earliestOpenedDays !== null ? `・最古${earliestOpenedDays}日` : '';
    return `開封${openedCount}本${oldestSuffix}`;
  }
  if (openedCount === 0 && unopenedCount === 1) {
    return null;
  }
  if (openedCount === 0 && unopenedCount >= 2) {
    return `未${unopenedCount}本`;
  }
  return `開封${openedCount}${daysSuffix}/未${unopenedCount}`;
}

function buildOpenedPreferenceInstruction(
  openedPreference: OpenedBottlePreference,
  openedBottlesCount: number
): string {
  switch (openedPreference) {
    case 'prefer_opened':
      if (openedBottlesCount > 0) {
        return 'まずは [開封…] のお酒を優先し、未開封に特筆して合う銘柄がある場合のみ「未開封からのおすすめ」として別枠で1〜2本添える。開封日数が長いお酒が合う場合は飲み頃も一言添える。';
      }
      return '対象は現在すべて未開封のため、食事との相性が最も良いお酒を選ぶ。';
    case 'opened_only':
      return '下記一覧は開封済みのみのため、この中から食事に合うものを選ぶ。';
    case 'no_preference':
      return '開封済み・未開封を問わず、食事との相性が最も良いお酒をフラットに選ぶ。';
  }
}

/**
 * 削除済み・飲み切り・手放したを除外した全在庫の集計統計を返す純粋関数
 */
export function getInStockPairingInventorySummary(
  bottles: BottleRecord[]
): PairingInventorySummary {
  const inStock = bottles.filter(isInStockBottle);
  const groupKeys = new Set<string>();
  const categoryCountMap = new Map<SakeCategory, number>();

  let openedBottles = 0;
  let unopenedBottles = 0;

  for (const bottle of inStock) {
    groupKeys.add(generateGroupKey(bottle));
    if (bottle.status === 'opened') {
      openedBottles += 1;
    } else {
      unopenedBottles += 1;
    }
    categoryCountMap.set(bottle.category, (categoryCountMap.get(bottle.category) ?? 0) + 1);
  }

  const categoryBottleCounts: Array<{ category: SakeCategory; count: number }> = [];
  for (const category of SAKE_CATEGORIES) {
    const count = categoryCountMap.get(category) ?? 0;
    if (count > 0) {
      categoryBottleCounts.push({ category, count });
    }
  }

  return {
    totalGroups: groupKeys.size,
    totalBottles: inStock.length,
    openedBottles,
    unopenedBottles,
    categoryBottleCounts,
  };
}

/**
 * 相談フォームの初期入力状態を構築する純粋関数
 */
export function createInitialFoodPairingInput(): FoodPairingConsultInput {
  return {
    mealDescription: '',
    openedPreference: 'no_preference',
    referencePriceFilter: 'all',
    selectedCategories: [],
    additionalNote: '',
  };
}

/**
 * クイック補助チップのトグル追加・削除を 200 文字上限内で安全に行う純粋関数
 */
export function toggleQuickPreferenceChip(currentNote: string, chip: string): string {
  const normalizedChip = normalizeInlineText(chip);
  if (normalizedChip.length === 0) {
    return currentNote;
  }

  const segments = currentNote
    .split('、')
    .map((segment) => normalizeInlineText(segment))
    .filter((segment) => segment.length > 0);

  if (segments.includes(normalizedChip)) {
    return segments.filter((segment) => segment !== normalizedChip).join('、');
  }

  const candidate = [...segments, normalizedChip].join('、');
  if (Array.from(candidate).length > MAX_ADDITIONAL_NOTE_CHARS) {
    return currentNote;
  }
  return candidate;
}

function matchesReferencePriceFilter(
  bottle: BottleRecord,
  filter: ReferencePriceFilter
): boolean {
  if (filter === 'all') {
    return true;
  }
  const estimated = bottle.referencePrice?.estimatedPriceYen;
  return (
    typeof estimated === 'number' &&
    Number.isFinite(estimated) &&
    estimated >= 0 &&
    estimated < REFERENCE_PRICE_UNDER_5000_LIMIT_YEN
  );
}

/**
 * 在庫ボトルを絞り込み・グループ集約し、プライバシー遮断済みセクション配列を返す純粋関数
 */
export function collectPairingSections(
  bottles: BottleRecord[],
  options: {
    openedPreference: OpenedBottlePreference;
    referencePriceFilter?: ReferencePriceFilter;
    selectedCategories: SakeCategory[];
    includeTasteSummary?: boolean;
    todayDate?: string;
  }
): PairingCategorySection[] {
  const todayDate = options.todayDate ?? getTodayDateString();
  const includeTasteSummary = options.includeTasteSummary ?? true;
  const referencePriceFilter = options.referencePriceFilter ?? 'all';
  const selectedCategorySet =
    options.selectedCategories.length > 0 ? new Set(options.selectedCategories) : null;

  const filtered = bottles.filter((bottle) => {
    if (!isInStockBottle(bottle)) return false;
    if (options.openedPreference === 'opened_only' && bottle.status !== 'opened') {
      return false;
    }
    if (!matchesReferencePriceFilter(bottle, referencePriceFilter)) {
      return false;
    }
    if (selectedCategorySet !== null && !selectedCategorySet.has(bottle.category)) {
      return false;
    }
    return true;
  });

  const groupMap = new Map<string, BottleRecord[]>();
  for (const bottle of filtered) {
    const key = generateGroupKey(bottle);
    const list = groupMap.get(key);
    if (list) {
      list.push(bottle);
    } else {
      groupMap.set(key, [bottle]);
    }
  }

  const categoryBuckets = new Map<SakeCategory, PairingBottleGroup[]>();

  for (const [groupKey, rawGroupBottles] of groupMap.entries()) {
    const sortedBottles = [...rawGroupBottles].sort(compareBottlesWithinGroupForPairing);
    const primaryBottle = sortedBottles[0];
    if (!primaryBottle) continue;

    let openedCount = 0;
    let unopenedCount = 0;
    let earliestOpenedBottle: BottleRecord | null = null;
    let earliestOpenedDate: string | null = null;

    for (const bottle of sortedBottles) {
      if (bottle.status === 'opened') {
        openedCount += 1;
        const validDate = getValidOpenedDate(bottle);
        if (validDate !== null && (earliestOpenedDate === null || validDate < earliestOpenedDate)) {
          earliestOpenedDate = validDate;
          earliestOpenedBottle = bottle;
        }
      } else {
        unopenedCount += 1;
      }
    }

    const earliestOpenedDays =
      earliestOpenedBottle !== null
        ? calculateOpenedDays(earliestOpenedBottle, todayDate)
        : null;

    let abv: number | null = null;
    for (const bottle of sortedBottles) {
      if (typeof bottle.abv === 'number' && Number.isFinite(bottle.abv)) {
        abv = bottle.abv;
        break;
      }
    }

    let vintageYear: number | null = null;
    if (hasVintageYearCategory(primaryBottle.category)) {
      for (const bottle of sortedBottles) {
        const y = getBottleVintageYear(bottle);
        if (y !== null) {
          vintageYear = y;
          break;
        }
      }
    }

    const group: PairingBottleGroup = {
      groupKey,
      name: normalizeInlineText(normalizeSakeName(primaryBottle.name)),
      category: primaryBottle.category,
      volumeMl:
        typeof primaryBottle.volumeMl === 'number' && Number.isFinite(primaryBottle.volumeMl)
          ? primaryBottle.volumeMl
          : null,
      abv,
      vintageYear,
      formattedAttributes: extractFormattedAttributes(primaryBottle.category, sortedBottles),
      openedCount,
      unopenedCount,
      earliestOpenedDate,
      earliestOpenedDays,
      tasteSummary: includeTasteSummary ? extractTasteSummary(sortedBottles) : null,
    };

    const bucket = categoryBuckets.get(group.category);
    if (bucket) {
      bucket.push(group);
    } else {
      categoryBuckets.set(group.category, [group]);
    }
  }

  const sections: PairingCategorySection[] = [];
  for (const category of SAKE_CATEGORIES) {
    const groups = categoryBuckets.get(category);
    if (!groups || groups.length === 0) continue;
    groups.sort(comparePairingGroups);
    sections.push({ category, groups });
  }

  return sections;
}

/**
 * 銘柄名にすでに含まれる 2 文字以上の属性トークン（接頭辞付きトークンは除外対象外）を除去する純粋関数
 */
export function dedupeAttributesAgainstName(
  name: string,
  attributes: readonly string[]
): string[] {
  const normalizedName = name.normalize('NFKC').toLowerCase();
  if (!normalizedName) {
    return [...attributes];
  }

  return attributes.filter((token) => {
    // 接頭辞に意味があるトークン（ボタニカル: / 原料: / ベース: / 精米...）は除去しない
    if (
      token.startsWith('ボタニカル:') ||
      token.startsWith('原料:') ||
      token.startsWith('ベース:') ||
      token.startsWith('精米')
    ) {
      return true;
    }

    const normalizedToken = token.normalize('NFKC').toLowerCase();
    const matchTarget = /^\d{4}年$/.test(normalizedToken)
      ? normalizedToken.slice(0, 4)
      : normalizedToken;

    // 1文字属性（「赤」「白」等）は誤一致防止のため常に残す
    if (Array.from(matchTarget).length < 2) {
      return true;
    }

    return !normalizedName.includes(matchTarget);
  });
}

function buildPairingGroupVolumeIdentityKey(group: PairingBottleGroup): string {
  return `${group.category}::${normalizeSakeName(group.name)}::${group.vintageYear ?? ''}`;
}

/**
 * 1 銘柄グループを 1 行の Markdown 箇条書きへ整形する純粋関数
 */
export function formatPairingGroupLine(
  group: PairingBottleGroup,
  includeTasteSummary: boolean = true,
  options: { includeVolume?: boolean; maxTasteChars?: number } = {}
): string {
  const statusTag = formatStatusTag(group);
  const statusSegment = statusTag ? ` [${statusTag}]` : '';
  const specParts: string[] = [];
  if (options.includeVolume && group.volumeMl !== null) {
    specParts.push(`${group.volumeMl}ml`);
  }
  if (group.abv !== null) {
    specParts.push(`${group.abv}%`);
  }
  const specSuffix = specParts.length > 0 ? ` ${specParts.join(' ')}` : '';

  const segments: string[] = [`- ${group.name}${statusSegment}${specSuffix}`];

  const visibleAttributes = dedupeAttributesAgainstName(group.name, group.formattedAttributes);
  if (visibleAttributes.length > 0) {
    segments.push(visibleAttributes.join('・'));
  }

  if (includeTasteSummary && group.tasteSummary !== null && group.tasteSummary.length > 0) {
    const tasteText =
      options.maxTasteChars !== undefined
        ? truncateTasteSummary(group.tasteSummary, options.maxTasteChars)
        : group.tasteSummary;
    if (tasteText.length > 0) {
      segments.push(`味:${tasteText}`);
    }
  }

  return segments.join('｜');
}

/**
 * 食事に合うお酒の相談用 Gemini プロンプトを構築する純粋関数
 */
function validateFoodPairingPromptInput(
  input: FoodPairingConsultInput
):
  | { ok: true; normalizedMeal: string }
  | {
      ok: false;
      reason: 'empty_meal' | 'meal_too_long' | 'note_too_long';
      message: string;
    } {
  if (Array.from(input.mealDescription).length > MAX_MEAL_DESCRIPTION_CHARS) {
    return {
      ok: false,
      reason: 'meal_too_long',
      message: `食事の内容は${MAX_MEAL_DESCRIPTION_CHARS}文字以内で入力してください。`,
    };
  }

  const normalizedMeal = normalizeMultilineText(input.mealDescription);
  if (normalizedMeal.length === 0) {
    return {
      ok: false,
      reason: 'empty_meal',
      message: '食事の内容を入力してください。',
    };
  }

  if (Array.from(input.additionalNote).length > MAX_ADDITIONAL_NOTE_CHARS) {
    return {
      ok: false,
      reason: 'note_too_long',
      message: `その他の希望は${MAX_ADDITIONAL_NOTE_CHARS}文字以内で入力してください。`,
    };
  }

  return { ok: true, normalizedMeal };
}

/**
 * 算出済みのセクション配列から「食事に合うお酒の相談」用プロンプトを組み立てる純粋関数
 */
export function buildFoodPairingPromptFromSections(
  sections: PairingCategorySection[],
  input: FoodPairingConsultInput
): BuildFoodPairingPromptResult {
  const inputValidation = validateFoodPairingPromptInput(input);
  if (!inputValidation.ok) {
    return inputValidation;
  }
  const { normalizedMeal } = inputValidation;

  if (sections.length === 0) {
    return {
      ok: false,
      reason: 'no_matching_bottles',
      message: NO_MATCHING_BOTTLES_MESSAGE,
    };
  }

  let totalGroups = 0;
  let openedBottles = 0;
  let unopenedBottles = 0;
  const volumeIdentityCounts = new Map<string, number>();

  for (const section of sections) {
    totalGroups += section.groups.length;
    for (const group of section.groups) {
      openedBottles += group.openedCount;
      unopenedBottles += group.unopenedCount;
      const volIdentityKey = buildPairingGroupVolumeIdentityKey(group);
      volumeIdentityCounts.set(volIdentityKey, (volumeIdentityCounts.get(volIdentityKey) ?? 0) + 1);
    }
  }
  const totalBottles = openedBottles + unopenedBottles;

  const openedPreferenceInstruction = buildOpenedPreferenceInstruction(
    input.openedPreference,
    openedBottles
  );

  const normalizedAdditionalNote = normalizeInlineText(input.additionalNote);
  const additionalNoteSection =
    normalizedAdditionalNote.length > 0 ? `\n【追加希望】\n${normalizedAdditionalNote}\n` : '';

  const renderPrompt = (mode: TasteSummaryMode): string => {
    const includeTaste = mode !== 'omitted';
    const maxTasteChars = mode === 'short' ? SHORT_TASTE_SUMMARY_CHARS : undefined;

    const sectionBlocks = sections.map((section) => {
      const lines = section.groups.map((group) => {
        const hasMultipleVolumes =
          (volumeIdentityCounts.get(buildPairingGroupVolumeIdentityKey(group)) ?? 0) >= 2;
        return formatPairingGroupLine(group, includeTaste, {
          includeVolume: hasMultipleVolumes,
          maxTasteChars,
        });
      });
      return `### ${section.category}（${section.groups.length}銘柄）\n${lines.join('\n')}`;
    });

    return `ソムリエ・利酒師・バーテンダーの知識で、下記「今日の食事」に合うお酒を提案してください。

【ルール】
1. 必ず下記「手持ち一覧」の銘柄だけから選ぶ（一覧外・買い足し提案禁止）。
2. ${openedPreferenceInstruction}
3. 提案数は${FIXED_SUGGESTION_COUNT}本（合うものが少なければ合う分だけ）。該当が乏しければ正直に伝え次善候補と飲み方の工夫を挙げる。
4. 各提案は100字以内を目安に、誇張なく具体的にまとめる（銘柄名・状態／合う理由／飲み方・温度・割り方）。

【今日の食事】
${normalizedMeal}
${additionalNoteSection}
【手持ち一覧（${totalGroups}銘柄・${totalBottles}本／開封済${openedBottles}本）】
※状態印なし＝未開封1本、[開封…]＝開封済（括弧内は経過日数）

${sectionBlocks.join('\n\n')}`;
  };

  const hasAnyTasteSummary = sections.some((section) =>
    section.groups.some(
      (group) => group.tasteSummary !== null && group.tasteSummary.length > 0
    )
  );

  let tasteSummaryMode: TasteSummaryMode = 'full';
  let prompt = renderPrompt('full');

  if (hasAnyTasteSummary && prompt.length > PROMPT_AUTO_COMPACT_THRESHOLD) {
    const shortPrompt = renderPrompt('short');
    if (
      shortPrompt.length <= PROMPT_AUTO_COMPACT_THRESHOLD &&
      shortPrompt.length < prompt.length
    ) {
      tasteSummaryMode = 'short';
      prompt = shortPrompt;
    } else {
      const omittedPrompt = renderPrompt('omitted');
      if (omittedPrompt.length < prompt.length) {
        tasteSummaryMode = 'omitted';
        prompt = omittedPrompt;
      }
    }
  }

  const charCount = prompt.length;

  return {
    ok: true,
    prompt,
    charCount,
    isLongPrompt: charCount > PROMPT_LENGTH_WARN_THRESHOLD,
    tasteSummaryMode,
    summary: {
      totalGroups,
      totalBottles,
      openedBottles,
      unopenedBottles,
    },
    sections,
  };
}

export function buildFoodPairingPrompt(
  bottles: BottleRecord[],
  input: FoodPairingConsultInput,
  options: { todayDate?: string } = {}
): BuildFoodPairingPromptResult {
  const inputValidation = validateFoodPairingPromptInput(input);
  if (!inputValidation.ok) {
    return inputValidation;
  }

  const sections = collectPairingSections(bottles, {
    openedPreference: input.openedPreference,
    referencePriceFilter: input.referencePriceFilter,
    selectedCategories: input.selectedCategories,
    todayDate: options.todayDate,
  });

  return buildFoodPairingPromptFromSections(sections, input);
}

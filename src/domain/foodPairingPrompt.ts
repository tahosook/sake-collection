import { BottleRecord, SAKE_CATEGORIES, SakeCategory } from '../types/sake';
import { calculateOpenedDays, getTodayDateString } from './bottleUtils';
import {
  CATEGORY_ATTRIBUTE_LABELS,
  CATEGORY_ORDER,
  hasVintageYearCategory,
} from './categories';
import { generateGroupKey, normalizeSakeName } from './sortAndGroup';
import { isValidCalendarDate } from './validation';

export const OPENED_BOTTLE_PREFERENCES = [
  'prefer_opened',
  'opened_only',
  'no_preference',
] as const;

export type OpenedBottlePreference = (typeof OPENED_BOTTLE_PREFERENCES)[number];

export const SUGGESTION_COUNT_OPTIONS = [3, 5] as const;
export type SuggestionCountOption = (typeof SUGGESTION_COUNT_OPTIONS)[number];

export const MAX_MEAL_DESCRIPTION_CHARS = 500;
export const MAX_ADDITIONAL_NOTE_CHARS = 200;
export const MAX_TASTE_SUMMARY_CHARS = 60;
export const PROMPT_LENGTH_WARN_THRESHOLD = 25000;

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
  selectedCategories: SakeCategory[];
  suggestionCount: SuggestionCountOption;
  additionalNote: string;
  includeTasteSummary: boolean;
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
      summary: Omit<PairingInventorySummary, 'categoryBottleCounts'>;
      sections: PairingCategorySection[];
    }
  | {
      ok: false;
      reason: 'empty_meal' | 'meal_too_long' | 'note_too_long' | 'no_matching_bottles';
      message: string;
    };

const OPENED_PREFERENCE_LABELS: Record<OpenedBottlePreference, string> = {
  prefer_opened: '開封済みを優先',
  opened_only: '開封済みのみ',
  no_preference: 'こだわりなし',
};

function isInStockBottle(bottle: BottleRecord): boolean {
  return !bottle.deleted && (bottle.status === 'unopened' || bottle.status === 'opened');
}

function normalizeInlineText(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeMultilineText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n')
    .trim();
}

function truncateTasteSummary(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= MAX_TASTE_SUMMARY_CHARS) {
    return text;
  }
  return `${chars.slice(0, MAX_TASTE_SUMMARY_CHARS - 1).join('')}…`;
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

function formatStatusTag(group: PairingBottleGroup): string {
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
    return '未開封';
  }
  if (openedCount === 0 && unopenedCount >= 2) {
    return `未開封${unopenedCount}本`;
  }
  return `開封${openedCount}${daysSuffix}/未開封${unopenedCount}`;
}

function buildOpenedPreferenceInstruction(
  openedPreference: OpenedBottlePreference,
  openedBottlesCount: number
): string {
  switch (openedPreference) {
    case 'prefer_opened':
      if (openedBottlesCount > 0) {
        return 'まずは [開封] のお酒を優先して候補を選んでください。開封済みで十分に合うものがあれば開封済み中心で構いませんが、未開封に特に相性の良い銘柄がある場合は「未開封からのおすすめ」として別枠で1〜2本添えてください。開封からの経過日数が長いお酒で食事に合うものがあれば、飲み頃や早めに楽しむ観点も一言添えてください。';
      }
      return '対象のお酒は現在すべて未開封です。食事との相性が最も良いお酒を選んでください。';
    case 'opened_only':
      return '下記の一覧は現在開封済みのお酒のみです。この中から食事に合うものを選んでください。';
    case 'no_preference':
      return '開封済み・未開封の区別にはこだわらず、食事との相性が最も良いお酒をフラットに選んでください。';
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
export function createInitialFoodPairingInput(
  bottles: BottleRecord[]
): FoodPairingConsultInput {
  const summary = getInStockPairingInventorySummary(bottles);
  return {
    mealDescription: '',
    openedPreference: summary.openedBottles > 0 ? 'prefer_opened' : 'no_preference',
    selectedCategories: [],
    suggestionCount: 3,
    additionalNote: '',
    includeTasteSummary: true,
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

/**
 * 在庫ボトルを絞り込み・グループ集約し、プライバシー遮断済みセクション配列を返す純粋関数
 */
export function collectPairingSections(
  bottles: BottleRecord[],
  options: {
    openedPreference: OpenedBottlePreference;
    selectedCategories: SakeCategory[];
    includeTasteSummary: boolean;
    todayDate?: string;
  }
): PairingCategorySection[] {
  const todayDate = options.todayDate ?? getTodayDateString();
  const selectedCategorySet =
    options.selectedCategories.length > 0 ? new Set(options.selectedCategories) : null;

  const filtered = bottles.filter((bottle) => {
    if (!isInStockBottle(bottle)) return false;
    if (options.openedPreference === 'opened_only' && bottle.status !== 'opened') {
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
        const attrs = bottle.categoryAttributes as { vintageYear?: number | null };
        if (typeof attrs.vintageYear === 'number' && Number.isFinite(attrs.vintageYear)) {
          vintageYear = attrs.vintageYear;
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
      tasteSummary: options.includeTasteSummary ? extractTasteSummary(sortedBottles) : null,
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
 * 1 銘柄グループを 1 行の Markdown 箇条書きへ整形する純粋関数
 */
export function formatPairingGroupLine(
  group: PairingBottleGroup,
  includeTasteSummary: boolean
): string {
  const statusTag = formatStatusTag(group);
  const specParts: string[] = [];
  if (group.volumeMl !== null) {
    specParts.push(`${group.volumeMl}ml`);
  }
  if (group.abv !== null) {
    specParts.push(`${group.abv}%`);
  }
  const specSuffix = specParts.length > 0 ? ` ${specParts.join(' ')}` : '';

  const segments: string[] = [`- ${group.name} [${statusTag}]${specSuffix}`];

  if (group.formattedAttributes.length > 0) {
    segments.push(group.formattedAttributes.join(' / '));
  }

  if (includeTasteSummary && group.tasteSummary !== null && group.tasteSummary.length > 0) {
    segments.push(`味: ${group.tasteSummary}`);
  }

  return segments.join(' | ');
}

/**
 * 食事に合うお酒の相談用 Gemini プロンプトを構築する純粋関数
 */
export function buildFoodPairingPrompt(
  bottles: BottleRecord[],
  input: FoodPairingConsultInput,
  options: { todayDate?: string } = {}
): BuildFoodPairingPromptResult {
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

  const sections = collectPairingSections(bottles, {
    openedPreference: input.openedPreference,
    selectedCategories: input.selectedCategories,
    includeTasteSummary: input.includeTasteSummary,
    todayDate: options.todayDate,
  });

  if (sections.length === 0) {
    return {
      ok: false,
      reason: 'no_matching_bottles',
      message: '条件に一致するお酒がありません。種類の選択や「開封済みの扱い」を見直してください。',
    };
  }

  let totalGroups = 0;
  let openedBottles = 0;
  let unopenedBottles = 0;
  for (const section of sections) {
    totalGroups += section.groups.length;
    for (const group of section.groups) {
      openedBottles += group.openedCount;
      unopenedBottles += group.unopenedCount;
    }
  }
  const totalBottles = openedBottles + unopenedBottles;

  const openedPreferenceInstruction = buildOpenedPreferenceInstruction(
    input.openedPreference,
    openedBottles
  );
  const openedPreferenceLabel = OPENED_PREFERENCE_LABELS[input.openedPreference];

  const uniqueSelectedCategories = Array.from(new Set(input.selectedCategories)).sort(
    (a, b) => (CATEGORY_ORDER[a] ?? 999) - (CATEGORY_ORDER[b] ?? 999)
  );
  const categoryScopeLabel =
    uniqueSelectedCategories.length === 0 ? 'すべて' : uniqueSelectedCategories.join('・');

  const normalizedAdditionalNote = normalizeInlineText(input.additionalNote);

  const conditionLines: string[] = [
    `- 開封済みの扱い: ${openedPreferenceLabel}`,
    `- 対象の種類: ${categoryScopeLabel}`,
    `- 提案本数: ${input.suggestionCount}本`,
  ];
  if (normalizedAdditionalNote.length > 0) {
    conditionLines.push(`- その他の希望: ${normalizedAdditionalNote}`);
  }

  const sectionBlocks = sections.map((section) => {
    const lines = section.groups.map((group) =>
      formatPairingGroupLine(group, input.includeTasteSummary)
    );
    return `### ${section.category}（${section.groups.length}銘柄）\n${lines.join('\n')}`;
  });

  const prompt = `あなたはソムリエ・利酒師・バーテンダーの知識を持つお酒の案内役です。
以下の「今日の食事」と「希望条件」に合うお酒を、下記の「手持ちのお酒一覧」の中だけから選んで提案してください。

【重要なルール】
1. 必ず下記の「手持ちのお酒一覧」に記載されている銘柄だけから選んでください。一覧にない銘柄や、買い足しの提案はしないでください。
2. ${openedPreferenceInstruction}
3. 提案数は${input.suggestionCount}本（合うお酒が少ない場合は無理に増やさず、合うものだけ）にしてください。
4. それぞれの提案について、以下の項目をスマホで読みやすく簡潔にまとめてください。
   - 銘柄名（種類・状態）
   - 合う理由（食事の味付け・脂・香り・温度感との相性）
   - おすすめの飲み方・温度帯・割り方（この食事に合わせる前提で）
5. 誇張や過度な美辞麗句は避け、実際に試しやすい具体的な提案にしてください。もし手持ちの中に強く合うものが見当たらない場合は、正直に伝えた上で「比較的合わせやすい次善の候補と飲み方の工夫」を挙げてください。

【今日の食事】
${normalizedMeal}

【希望条件】
${conditionLines.join('\n')}

【手持ちのお酒一覧（計 ${totalGroups}銘柄・${totalBottles}本／うち開封済み ${openedBottles}本）】
※各行の [ ] 内は状態と本数（括弧内は開封からの経過日数）です。

${sectionBlocks.join('\n\n')}`;

  const charCount = prompt.length;

  return {
    ok: true,
    prompt,
    charCount,
    isLongPrompt: charCount > PROMPT_LENGTH_WARN_THRESHOLD,
    summary: {
      totalGroups,
      totalBottles,
      openedBottles,
      unopenedBottles,
    },
    sections,
  };
}

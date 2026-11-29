import {
  BottleRecord,
  CategoryAttributes,
  DescriptionSource,
  SakeCategory,
  SakeDescription,
} from '../types/sake';
import { CATEGORY_ATTRIBUTE_LABELS } from './categories';
import { CATEGORY_DESCRIPTION_AXES, extractJsonFromText } from './geminiPrompt';

export const MAX_CORRECTION_SOURCE_URLS = 3;
export const MAX_CORRECTION_NOTE_LENGTH = 200;
export const DESCRIPTION_MIN_GUIDELINE_CHARS = 300;
export const DESCRIPTION_MAX_GUIDELINE_CHARS = 500;

export const EXPLANATION_CORRECTION_ERROR_CODES = [
  'URL_FETCH_FAILED',
  'CONTENT_MISMATCH',
  'INSUFFICIENT_INFO',
  'GENERATION_FAILED',
] as const;

export type ExplanationCorrectionErrorCode =
  (typeof EXPLANATION_CORRECTION_ERROR_CODES)[number];

/** 説明修正用プロンプト生成・比較に必要な対象ボトル情報（個人情報・購入情報は含めない） */
export interface ExplanationCorrectionTarget {
  name: string;
  category: SakeCategory;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: CategoryAttributes;
  description: SakeDescription | null;
  sources: DescriptionSource[];
}

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  error?: string;
}

export interface CorrectionUrlsValidationResult {
  valid: boolean;
  normalizedUrls: string[];
  errors: string[];
}

export interface ExplanationCorrectionProposal {
  description: SakeDescription;
  sources: DescriptionSource[];
  characterCount: number;
  warnings: string[];
}

export type ExplanationCorrectionFailureKind =
  | 'gemini_reported'
  | 'invalid_json'
  | 'invalid_schema';

export interface ExplanationCorrectionFailure {
  kind: ExplanationCorrectionFailureKind;
  errorCode?: ExplanationCorrectionErrorCode;
  title: string;
  reasons: string[];
  hint: string;
}

export type ExplanationCorrectionValidationResult =
  | { success: true; proposal: ExplanationCorrectionProposal }
  | { success: false; failure: ExplanationCorrectionFailure };

export type DescriptionFieldKey = keyof SakeDescription;

export interface DescriptionDiffSummary {
  changedFields: DescriptionFieldKey[];
  hasDescriptionChange: boolean;
  hasSourcesChange: boolean;
  hasAnyChange: boolean;
}

export type ExplanationCorrectionStep = 'input_url' | 'paste_json' | 'compare';

/**
 * 説明修正モーダルの 3 ステップ進行・検証状態
 * URL 変更に伴うプロンプト再生成や戻る操作で古い jsonText / 検証結果が残留しないよう純粋関数で遷移する
 */
export interface ExplanationCorrectionFlowState {
  step: ExplanationCorrectionStep;
  submittedUrls: string[];
  generatedPrompt: string;
  jsonText: string;
  parseFailure: ExplanationCorrectionFailure | null;
  proposal: ExplanationCorrectionProposal | null;
}

const DESCRIPTION_FIELD_KEYS: readonly DescriptionFieldKey[] = [
  'summary',
  'tasteProfile',
  'background',
  'servingSuggestion',
];

const USER_EDITED_EXPLANATION_KEYS = [
  'description.summary',
  'description.tasteProfile',
  'description.background',
  'description.servingSuggestion',
  'sources',
] as const;

const ERROR_CODE_METADATA: Record<
  ExplanationCorrectionErrorCode,
  { title: string; defaultReason: string; hint: string }
> = {
  URL_FETCH_FAILED: {
    title: '指定された URL の内容を取得できませんでした',
    defaultReason: 'URL にアクセスできないか、ページの内容を読み取れませんでした。',
    hint: 'URL の誤り・リンク切れ・ログイン必須ページでないか確認し、公開されている公式ページ等の URL で再度お試しください。',
  },
  CONTENT_MISMATCH: {
    title: '指定された URL は対象のお酒と異なる商品のページです',
    defaultReason: 'ページの内容が対象のお酒の銘柄・仕様と一致しませんでした。',
    hint: '対象ボトル（銘柄名・ヴィンテージ・特定名称等）と一致する商品ページの URL を指定してください。',
  },
  INSUFFICIENT_INFO: {
    title: '指定された URL には解説を作成するための十分な情報がありませんでした',
    defaultReason: '味わい・背景・飲み方などを裏付ける情報がページ内で不足していました。',
    hint: '商品スペックや味わいの記載がある公式サイト・正規販売店ページの URL を指定するか、参考 URL を追加してください。',
  },
  GENERATION_FAILED: {
    title: '説明の生成に失敗しました',
    defaultReason: '指定された情報から説明文を作成できませんでした。',
    hint: 'もう一度 Gemini で実行するか、別の情報源 URL をお試しください。',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** IPv4 アドレスがループバック・プライベート・リンクローカル・未指定領域か判定する */
function isPrivateOrLocalIpv4(hostname: string): boolean {
  const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;

  const octets = match.slice(1).map(Number);
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }

  const [a, b] = octets;
  if (a === undefined || b === undefined) return false;

  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8 (ループバック)
    (a === 169 && b === 254) || // 169.254.0.0/16 (リンクローカル)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (プライベート)
    (a === 192 && b === 168) // 192.168.0.0/16 (プライベート)
  );
}

/** ホスト名が外部から参照不可のローカル・プライベートアドレスか判定する */
function isLocalOrPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  if (isPrivateOrLocalIpv4(host)) {
    return true;
  }

  // IPv6 ループバック・未指定・ULA・リンクローカル・IPv4射影
  if (host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    return true;
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (isPrivateOrLocalIpv4(mapped)) {
      return true;
    }
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMatch && hexMatch[1] && hexMatch[2]) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrLocalIpv4(ipv4);
    }
  }

  return false;
}

function getCanonicalUrlKey(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.hostname.length === 0
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * 説明修正用の情報源 URL を検証する純粋関数
 * 公開 Web 上の http / https URL のみを受理し、ローカル・プライベートアドレス等を拒否する
 */
export function validateCorrectionUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: null,
      error: '情報源の URL を入力してください。',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: null,
      error: '有効な URL 形式ではありません（例: https://example.com/...）。',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: null,
      error: 'URL は http:// または https:// で始まる公開ページを指定してください。',
    };
  }

  if (!parsed.hostname || isLocalOrPrivateHost(parsed.hostname)) {
    return {
      valid: false,
      normalizedUrl: null,
      error: 'ローカル環境やプライベートネットワークの URL は指定できません。公開ページの URL を入力してください。',
    };
  }

  return {
    valid: true,
    normalizedUrl: trimmed,
  };
}

/**
 * 複数の情報源 URL を検証・重複排除する純粋関数（1〜3件）
 */
export function validateCorrectionUrls(
  rawUrls: readonly string[]
): CorrectionUrlsValidationResult {
  const nonEmpty = rawUrls.map((u) => u.trim()).filter((u) => u.length > 0);
  if (nonEmpty.length === 0) {
    return {
      valid: false,
      normalizedUrls: [],
      errors: ['正しい情報源の URL を1件以上入力してください。'],
    };
  }

  const errors: string[] = [];
  const normalizedUrls: string[] = [];
  const seenKeys = new Set<string>();

  for (const raw of nonEmpty) {
    const res = validateCorrectionUrl(raw);
    if (!res.valid || !res.normalizedUrl) {
      if (res.error) {
        errors.push(`${raw}: ${res.error}`);
      }
      continue;
    }

    const key = getCanonicalUrlKey(res.normalizedUrl) ?? res.normalizedUrl;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      normalizedUrls.push(res.normalizedUrl);
    }
  }

  if (errors.length > 0) {
    return {
      valid: false,
      normalizedUrls: [],
      errors,
    };
  }

  if (normalizedUrls.length > MAX_CORRECTION_SOURCE_URLS) {
    return {
      valid: false,
      normalizedUrls: [],
      errors: [`指定できる情報源 URL は最大${MAX_CORRECTION_SOURCE_URLS}件までです。`],
    };
  }

  return {
    valid: true,
    normalizedUrls,
    errors: [],
  };
}

/**
 * BottleRecord から説明修正に必要な公開情報のみを切り出す純粋関数（購入情報・感想メモを遮断）
 */
export function toExplanationCorrectionTarget(
  bottle: BottleRecord
): ExplanationCorrectionTarget {
  return {
    name: bottle.name,
    category: bottle.category,
    abv: bottle.abv,
    volumeMl: bottle.volumeMl,
    categoryAttributes: bottle.categoryAttributes,
    description: bottle.description,
    sources: bottle.sources,
  };
}

/**
 * 4部構成解説の文字数合計（トリム後）を算出する純粋関数
 */
export function countDescriptionChars(description: SakeDescription): number {
  return (
    description.summary.trim().length +
    description.tasteProfile.trim().length +
    description.background.trim().length +
    description.servingSuggestion.trim().length
  );
}

/**
 * 指定された情報源 URL に基づいて説明を作り直す Gemini 相談用プロンプトを構築する純粋関数
 */
export function buildExplanationCorrectionPrompt(
  target: ExplanationCorrectionTarget,
  options: {
    sourceUrls: readonly string[];
    correctionNote?: string;
  }
): string {
  const urlValidation = validateCorrectionUrls(options.sourceUrls);
  if (!urlValidation.valid || urlValidation.normalizedUrls.length === 0) {
    throw new Error(
      urlValidation.errors[0] ?? '有効な情報源 URL が指定されていません。'
    );
  }

  const axes = CATEGORY_DESCRIPTION_AXES[target.category];
  const attrLabels = CATEGORY_ATTRIBUTE_LABELS[target.category] ?? {};
  const attrEntries = Object.entries(target.categoryAttributes ?? {})
    .filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '')
    .map(([key, val]) => `${attrLabels[key] ?? key}: ${String(val)}`);

  const bottleInfoLines: string[] = [
    `- 銘柄名: ${target.name}`,
    `- 種類: ${target.category}`,
  ];
  if (target.volumeMl !== null) {
    bottleInfoLines.push(`- 容量: ${target.volumeMl}ml`);
  }
  if (target.abv !== null) {
    bottleInfoLines.push(`- 度数: ${target.abv}%`);
  }
  if (attrEntries.length > 0) {
    bottleInfoLines.push(`- 種類別属性: ${attrEntries.join(' / ')}`);
  }

  const trimmedNote = options.correctionNote?.trim() ?? '';
  if (trimmedNote.length > 0) {
    const safeNote = trimmedNote.slice(0, MAX_CORRECTION_NOTE_LENGTH);
    bottleInfoLines.push(`- ユーザーからの修正ポイント: ${safeNote}`);
  }

  const currentDesc = target.description;
  const currentLines = currentDesc
    ? [
        `- ①ひとことで: ${currentDesc.summary || '未登録'}`,
        `- ②味わい: ${currentDesc.tasteProfile || '未登録'}`,
        `- ③背景: ${currentDesc.background || '未登録'}`,
        `- ④飲み方: ${currentDesc.servingSuggestion || '未登録'}`,
      ]
    : [
        '- ①ひとことで: 未登録',
        '- ②味わい: 未登録',
        '- ③背景: 未登録',
        '- ④飲み方: 未登録',
      ];

  const sourceUrlLines = urlValidation.normalizedUrls.map(
    (url, index) => `${index + 1}. ${url}`
  );

  return `登録済みのお酒の解説（4部構成）に誤りがあるため、指定する正しい情報源URLの内容をもとに解説を作り直してください。
挨拶や補足文は一切含めず、下記のJSON形式のコードブロック1つだけを出力してください。

【対象のお酒】
${bottleInfoLines.join('\n')}

【現在の解説（誤りが含まれる可能性があるため流用禁止）】
${currentLines.join('\n')}

【正しい情報源URL（最優先で参照すること）】
${sourceUrlLines.join('\n')}

【${target.category}の解説（description）の記述軸】
- ②味わい: ${axes.tasteAxis}
- ③背景: ${axes.backgroundAxis}
- ④飲み方: ${axes.servingAxis}

【厳守する正確さの原則】
1. 指定された情報源URLの内容を中心に、信頼できるWeb情報（公式サイト・蔵元/蒸留所・正規輸入元・酒販店等）で裏付けが取れた事実のみを書いてください。
2. 現在の解説の内容は誤っている前提とし、指定URLで裏が取れない限り引き継がないでください。
3. 不確かな情報は絶対に推測で埋めず、解説文中に「不明」と明記してください。
4. 文体は事実ベースで淡々と書き、「至高の」「極上の」「奇跡の」といった宣伝文句や誇張は禁止します。
5. 解説（description）は4部構成（①ひとことで ②味わい ③背景 ④飲み方）とし、文字数は4部合計で${DESCRIPTION_MIN_GUIDELINE_CHARS}〜${DESCRIPTION_MAX_GUIDELINE_CHARS}字を目安としますが、不明点が多い場合は正確さを最優先して短くなって構いません。
6. sources 配列には、指定された情報源URLを必ず含め、補足で参照した信頼できるURLがあればあわせて記載してください。
7. 指定されたURLの内容を取得・閲覧できない場合（404、アクセス制限、ログイン必須、リンク切れ等）、対象のお酒と別の商品のページである場合、または裏付け情報が不足している場合は、推測で説明を作らず必ず【失敗時JSONフォーマット】で出力してください。
※出力する JSON 内には /* */ や // などのコメントを一切含めないでください（純粋な JSON のみを出力してください）。

【成功時JSONフォーマット】
\`\`\`json
{
  "status": "ok",
  "description": {
    "summary": "① ひとことで（概要と特徴、1〜2文）",
    "tasteProfile": "② 味わい（種類に応じた軸で淡々と記述）",
    "background": "③ 背景・歴史（生産者の所在地や歴史、製法・原材料等）",
    "servingSuggestion": "④ おすすめの飲み方（適温・グラス・割り方・合う料理等）"
  },
  "sources": [
    {
      "title": "参照元のサイト名またはページタイトル",
      "url": "https://example.com/..."
    }
  ]
}
\`\`\`

【失敗時JSONフォーマット（URL取得不可・別銘柄・情報不足の場合）】
\`\`\`json
{
  "status": "error",
  "errorCode": "URL_FETCH_FAILED",
  "reason": "指定されたURLの内容を取得できませんでした（具体的な理由）"
}
\`\`\`
※errorCode は次から選択: "URL_FETCH_FAILED"（URL内容を取得できない）, "CONTENT_MISMATCH"（対象のお酒と別商品のページ）, "INSUFFICIENT_INFO"（裏付け情報が不足）, "GENERATION_FAILED"（その他の生成失敗）`;
}

/**
 * ユーザーが渡した URL を先頭に確実に記録し、Gemini 出力の有効な出典を統合する純粋関数
 */
export function mergeSubmittedUrlsIntoSources(
  submittedUrls: readonly string[],
  rawSources: unknown
): { sources: DescriptionSource[]; warnings: string[] } {
  const warnings: string[] = [];
  const geminiSourcesByKey = new Map<string, DescriptionSource>();
  const extraSources: DescriptionSource[] = [];

  if (Array.isArray(rawSources)) {
    for (const item of rawSources) {
      if (!isRecord(item)) continue;
      const rawUrl = typeof item['url'] === 'string' ? item['url'].trim() : '';
      if (!rawUrl) continue;

      const canonicalKey = getCanonicalUrlKey(rawUrl);
      if (!canonicalKey) {
        warnings.push(`不正な形式の出典URL「${rawUrl}」を除外しました。`);
        continue;
      }

      const title =
        typeof item['title'] === 'string' && item['title'].trim().length > 0
          ? item['title'].trim()
          : undefined;
      const entry: DescriptionSource = {
        url: rawUrl,
        ...(title ? { title } : {}),
      };

      if (!geminiSourcesByKey.has(canonicalKey)) {
        geminiSourcesByKey.set(canonicalKey, entry);
        extraSources.push(entry);
      }
    }
  } else if (rawSources !== undefined && rawSources !== null) {
    warnings.push('出典（sources）が配列形式ではなかったため、指定されたURLのみを記録しました。');
  }

  const finalSources: DescriptionSource[] = [];
  const includedKeys = new Set<string>();

  // 1. ユーザーが渡した URL を先頭に確実に配置（Gemini 側にタイトルがあれば引き継ぐ）
  for (const rawSubmitted of submittedUrls) {
    const trimmed = rawSubmitted.trim();
    if (!trimmed) continue;
    const key = getCanonicalUrlKey(trimmed);
    if (!key || includedKeys.has(key)) continue;

    includedKeys.add(key);
    const matched = geminiSourcesByKey.get(key);
    finalSources.push({
      url: trimmed,
      ...(matched?.title ? { title: matched.title } : {}),
    });
  }

  // 2. Gemini が補足として返した他の有効な出典 URL を後続に追加
  for (const extra of extraSources) {
    const key = getCanonicalUrlKey(extra.url);
    if (!key || includedKeys.has(key)) continue;
    includedKeys.add(key);
    finalSources.push(extra);
  }

  return { sources: finalSources, warnings };
}

function normalizeErrorCode(rawCode: unknown): ExplanationCorrectionErrorCode {
  if (typeof rawCode === 'string') {
    const upper = rawCode.trim().toUpperCase();
    if (
      (EXPLANATION_CORRECTION_ERROR_CODES as readonly string[]).includes(upper)
    ) {
      return upper as ExplanationCorrectionErrorCode;
    }
  }
  return 'GENERATION_FAILED';
}

function buildGeminiReportedFailure(
  obj: Record<string, unknown>
): ExplanationCorrectionFailure {
  const errorCode = normalizeErrorCode(obj['errorCode']);
  const meta = ERROR_CODE_METADATA[errorCode];

  const reasonCandidates = [obj['reason'], obj['message'], obj['error']]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim());

  const reasons =
    reasonCandidates.length > 0 ? [reasonCandidates[0]!] : [meta.defaultReason];

  return {
    kind: 'gemini_reported',
    errorCode,
    title: meta.title,
    reasons,
    hint: meta.hint,
  };
}

/**
 * Gemini から返された説明修正結果 JSON を厳密に検証する純粋関数
 * 明示的エラー・構文エラー・スキーマ不正のいずれも現在値を変更せず失敗理由を返す
 */
export function parseAndValidateExplanationCorrectionJson(
  rawInput: unknown,
  options: { submittedUrls: readonly string[] }
): ExplanationCorrectionValidationResult {
  let parsed: unknown = rawInput;

  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return {
        success: false,
        failure: {
          kind: 'invalid_json',
          title: 'Gemini の回答が入力されていません',
          reasons: ['Gemini から返された JSON テキストを貼り付けてください。'],
          hint: 'ステップ1でコピーしたプロンプトを Gemini に送信し、返された JSON をそのまま貼り付けてください。',
        },
      };
    }

    const jsonStr = extractJsonFromText(trimmed);
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      return {
        success: false,
        failure: {
          kind: 'invalid_json',
          title: 'JSON として読み取れませんでした',
          reasons: [
            'JSON 形式が正しくないか、URL の内容を取得できない旨の文章がそのまま返された可能性があります。',
          ],
          hint: 'Gemini の出力が途中で切れていないか確認し、エラーメッセージのみが返った場合は URL を見直してください。',
        },
      };
    }
  }

  if (!isRecord(parsed)) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '取り込みデータの形式が不正です',
        reasons: ['回答は JSON オブジェクト（{ ... }）形式である必要があります。'],
        hint: 'プロンプトで指定した JSON フォーマットの出力を貼り付けてください。',
      },
    };
  }

  // 1. 明示的失敗 JSON の判定（fail-closed: description が併存してもエラー優先）
  const hasErrorStatus = parsed['status'] === 'error';
  const hasNonEmptyErrorCode =
    typeof parsed['errorCode'] === 'string' && parsed['errorCode'].trim().length > 0;
  const hasNonEmptyError =
    typeof parsed['error'] === 'string' && parsed['error'].trim().length > 0;

  if (hasErrorStatus || hasNonEmptyErrorCode || hasNonEmptyError) {
    return {
      success: false,
      failure: buildGeminiReportedFailure(parsed),
    };
  }

  if (
    'status' in parsed &&
    parsed['status'] !== undefined &&
    parsed['status'] !== 'ok'
  ) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '回答データのステータスが不正です',
        reasons: [`未対応の status 値です: ${String(parsed['status'])}`],
        hint: '成功時は status: "ok"、取得不可時は status: "error" の JSON を出力させてください。',
      },
    };
  }

  // 2. description（4部構成）の検証
  const rawDesc = parsed['description'];
  if (!isRecord(rawDesc)) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '解説データ（description）が含まれていません',
        reasons: ['解説（description）がオブジェクト形式で出力されませんでした。'],
        hint: 'URL の情報不足や出力異常の可能性があります。別の情報源 URL で再度お試しください。',
      },
    };
  }

  for (const key of DESCRIPTION_FIELD_KEYS) {
    if (typeof rawDesc[key] !== 'string') {
      return {
        success: false,
        failure: {
          kind: 'invalid_schema',
          title: '解説データの形式が不正です',
          reasons: [
            `解説の項目「${key}」が文字列ではありません（4部すべて文字列である必要があります）。`,
          ],
          hint: 'プロンプトを再送信して、4部構成の JSON が出力されたことを確認してください。',
        },
      };
    }
  }

  const description: SakeDescription = {
    summary: (rawDesc['summary'] as string).trim(),
    tasteProfile: (rawDesc['tasteProfile'] as string).trim(),
    background: (rawDesc['background'] as string).trim(),
    servingSuggestion: (rawDesc['servingSuggestion'] as string).trim(),
  };

  if (
    !description.summary &&
    !description.tasteProfile &&
    !description.background &&
    !description.servingSuggestion
  ) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '解説の内容がすべて空欄でした',
        reasons: ['4部構成（ひとことで／味わい／背景／飲み方）がすべて空文字でした。'],
        hint: '指定した URL に十分な情報があるか確認し、別の公式ページ URL 等をお試しください。',
      },
    };
  }

  const warnings: string[] = [];

  if (
    !description.summary ||
    !description.tasteProfile ||
    !description.background ||
    !description.servingSuggestion
  ) {
    warnings.push(
      '解説の4部のうち一部が空欄です（不明な項目は「不明」と記載することを推奨します）。'
    );
  }

  const characterCount = countDescriptionChars(description);
  if (characterCount > DESCRIPTION_MAX_GUIDELINE_CHARS) {
    warnings.push(
      `解説の合計文字数が目安（${DESCRIPTION_MIN_GUIDELINE_CHARS}〜${DESCRIPTION_MAX_GUIDELINE_CHARS}字）を超えています（現在: ${characterCount}字）。`
    );
  }

  // 3. 出典 URL の統合（ユーザーが渡した URL の記録保証）
  const mergedSources = mergeSubmittedUrlsIntoSources(
    options.submittedUrls,
    parsed['sources']
  );
  warnings.push(...mergedSources.warnings);

  return {
    success: true,
    proposal: {
      description,
      sources: mergedSources.sources,
      characterCount,
      warnings,
    },
  };
}

function areSourcesEqual(
  left: readonly DescriptionSource[],
  right: readonly DescriptionSource[]
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i]!;
    const b = right[i]!;
    if (a.url.trim() !== b.url.trim()) return false;
    if ((a.title ?? '').trim() !== (b.title ?? '').trim()) return false;
  }
  return true;
}

/**
 * 現在の解説・出典と修正案の差分を判定する純粋関数
 */
export function diffSakeDescriptions(
  current: { description: SakeDescription | null; sources: DescriptionSource[] },
  proposed: { description: SakeDescription; sources: DescriptionSource[] }
): DescriptionDiffSummary {
  const changedFields: DescriptionFieldKey[] = [];

  for (const key of DESCRIPTION_FIELD_KEYS) {
    const currentVal = (current.description?.[key] ?? '').trim();
    const proposedVal = proposed.description[key].trim();
    if (currentVal !== proposedVal) {
      changedFields.push(key);
    }
  }

  const hasDescriptionChange =
    current.description === null || changedFields.length > 0;
  const hasSourcesChange = !areSourcesEqual(current.sources, proposed.sources);

  return {
    changedFields,
    hasDescriptionChange,
    hasSourcesChange,
    hasAnyChange: hasDescriptionChange || hasSourcesChange,
  };
}

/**
 * 確認済みの修正案を既存 BottleRecord へイミュータブルに適用する純粋関数
 * description, sources, userEditedFields（4部＋sources）, updatedAt のみを更新する
 */
export function applyExplanationCorrection<C extends SakeCategory>(
  bottle: BottleRecord<C>,
  proposal: Pick<ExplanationCorrectionProposal, 'description' | 'sources'>,
  options: { nowIso?: string } = {}
): BottleRecord<C> {
  const editedSet = new Set(bottle.userEditedFields);
  for (const key of USER_EDITED_EXPLANATION_KEYS) {
    editedSet.add(key);
  }

  return {
    ...bottle,
    description: {
      summary: proposal.description.summary,
      tasteProfile: proposal.description.tasteProfile,
      background: proposal.description.background,
      servingSuggestion: proposal.description.servingSuggestion,
    },
    sources: proposal.sources.map((src) => ({
      url: src.url,
      ...(src.title ? { title: src.title } : {}),
    })),
    userEditedFields: Array.from(editedSet),
    updatedAt: options.nowIso ?? new Date().toISOString(),
  };
}

/**
 * 説明修正フローの初期状態を返す純粋関数
 */
export function createInitialCorrectionFlowState(): ExplanationCorrectionFlowState {
  return {
    step: 'input_url',
    submittedUrls: [],
    generatedPrompt: '',
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * プロンプト生成・再生成時の状態遷移（古い貼り付け済み JSON・失敗・修正案を必ず消去する）
 */
export function transitionCorrectionOnPromptGenerated(
  payload: { submittedUrls: readonly string[]; generatedPrompt: string }
): ExplanationCorrectionFlowState {
  return {
    step: 'paste_json',
    submittedUrls: [...payload.submittedUrls],
    generatedPrompt: payload.generatedPrompt,
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * 「URL入力に戻る」時の状態遷移（古い貼り付け済み JSON・失敗・修正案を消去する）
 */
export function transitionCorrectionOnBackToUrlInput(
  state: ExplanationCorrectionFlowState
): ExplanationCorrectionFlowState {
  return {
    ...state,
    step: 'input_url',
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * JSON テキスト編集時の状態遷移
 */
export function transitionCorrectionOnJsonTextChange(
  state: ExplanationCorrectionFlowState,
  jsonText: string
): ExplanationCorrectionFlowState {
  return {
    ...state,
    jsonText,
    parseFailure: null,
  };
}

/**
 * 貼り付け済み JSON の検証実行時の状態遷移
 */
export function transitionCorrectionOnValidateJson(
  state: ExplanationCorrectionFlowState
): ExplanationCorrectionFlowState {
  const result = parseAndValidateExplanationCorrectionJson(state.jsonText, {
    submittedUrls: state.submittedUrls,
  });

  if (!result.success) {
    return {
      ...state,
      parseFailure: result.failure,
      proposal: null,
    };
  }

  return {
    ...state,
    step: 'compare',
    parseFailure: null,
    proposal: result.proposal,
  };
}

/**
 * 比較画面から「JSON貼り付けに戻る」時の状態遷移
 */
export function transitionCorrectionOnBackToPasteJson(
  state: ExplanationCorrectionFlowState
): ExplanationCorrectionFlowState {
  return {
    ...state,
    step: 'paste_json',
  };
}

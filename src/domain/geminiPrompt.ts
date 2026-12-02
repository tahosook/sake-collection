import {
  SakeCategory,
  SAKE_CATEGORIES,
  CategoryAttributes,
  SakeDescription,
  DescriptionSource,
  ReferencePriceBasis,
  ReferencePriceInfo,
  REFERENCE_PRICE_BASES,
  BottleRecord,
} from '../types/sake';
import {
  getCategoryAttributeDefs,
  isAllowedCategoryAttributeKey,
  isSakeCategory,
} from './categories';
import { isValidCalendarDate, isValidHttpUrl } from './validation';
import { getTodayDateString, CreateBottleInput } from './bottleUtils';
import { NormalizedCropBox } from './photoUtils';

/**
 * Gemini 配列一括取り込みの上限件数 (最大6本)
 */
export const MAX_GEMINI_BATCH_SIZE = 6;

/**
 * 種類別の解説の軸定義（正本: docs/step2-design.md §2）
 */
export interface DescriptionAxis {
  tasteAxis: string;      // ② 味わいの軸
  backgroundAxis: string; // ③ 背景の軸
  servingAxis: string;    // ④ 飲み方の軸
}

export const CATEGORY_DESCRIPTION_AXES: Record<SakeCategory, DescriptionAxis> = {
  '日本酒': {
    tasteAxis: '香り（吟醸香・穏やかさ）、甘辛・酸味・旨味のバランス、口当たりとキレ',
    backgroundAxis: '蔵元の所在地・歴史、使用米・精米歩合・仕込みの特徴',
    servingAxis: 'おすすめの温度帯（雪冷え〜花冷え〜常温〜ぬる燗〜熱燗）、合う料理の系統',
  },
  'ワイン': {
    tasteAxis: '果実味、酸味、タンニン（渋み）・ボディ（重さ）、余韻',
    backgroundAxis: '生産者（ドメーヌ／ワイナリー）、産地（AOC/GI等）と畑・ヴィンテージの特徴',
    servingAxis: '適温、グラスの形状や抜栓後の変化、相性の良い料理',
  },
  'スパークリングワイン': {
    tasteAxis: '泡のきめ細かさや持続性、果実味・酸味・甘辛度（ドサージュ）、熟成由来の香り（ブリオッシュ・トースト等）と余韻',
    backgroundAxis: '生産者（メゾン／ワイナリー）、産地（シャンパーニュ・カヴァ・プロセッコ等のAOC/DOC）と製法（瓶内二次発酵・シャルマ方式等）・熟成期間・ヴィンテージ／NVの特徴',
    servingAxis: '適温（6〜10℃等）、グラスの形状（フルート／白ワイングラス等）、相性の良い料理や乾杯・食中酒としての楽しみ方',
  },
  'ウイスキー': {
    tasteAxis: 'ピート（スモーキーさ）の有無と強さ、樽由来の香味（シェリー樽・バーボン樽等）、甘みと余韻',
    backgroundAxis: '蒸留所の地域（スコッチ地域区分・ジャパニーズ等）・歴史、原酒構成・製法の特徴',
    servingAxis: 'ストレート／トワイスアップ／ロック／ハイボール等の向き不向き',
  },
  'ジン': {
    tasteAxis: 'ジュニパーベリーを基調とした主なボタニカルの香りの立ち方（柑橘・スパイス・ハーブ・フローラル等）、ドライさ',
    backgroundAxis: '蒸留所の国・地域、ベーススピリッツや特徴的なボタニカル・蒸留法',
    servingAxis: 'ジントニック／ジンソーダ／マティーニ等のカクテル適性、添えるガーニッシュ',
  },
  '焼酎': {
    tasteAxis: '原料（芋・麦・米・黒糖等）由来の香りと甘み、麹（黒麹・白麹・黄麹）や蒸留法（常圧・減圧）によるコクとキレ',
    backgroundAxis: '蔵元の所在地、原料品種や仕込み・熟成（甕貯蔵・樽熟成等）の特徴',
    servingAxis: 'ロック／水割り／お湯割り／ソーダ割り等の適した割り方',
  },
  'ビール': {
    tasteAxis: 'ホップの香りと苦味（IBU感）、モルトのコク・甘み・ロースト感、酸味やマウスフィール',
    backgroundAxis: 'ブルワリー（醸造所）の所在地・成り立ち、そのビアスタイルの特徴や副原料',
    servingAxis: '適温、注ぎ方やグラス、相性の良い食事',
  },
  'ブランデー': {
    tasteAxis: '果実香・熟成香（バニラ・ナッツ・ドライフルーツ・スパイス等）、まろやかさと余韻',
    backgroundAxis: '産地（コニャックのクリュ、アルマニャック、カルヴァドス等）、メゾンと熟成年数・等級の背景',
    servingAxis: 'ストレート（チューリップグラス等）、加水、食後酒としての楽しみ方',
  },
  'シェリー': {
    tasteAxis: 'タイプ（フィノ／マンサニージャ／オロロソ等）そのものが決める辛口・甘口、フロールや酸化熟成の風味',
    backgroundAxis: 'ボデガ（生産者）と熟成地、ソレラ・システムによる熟成の特徴',
    servingAxis: '適温（フィノ等はしっかり冷やす等）、タパス等の合わせ方',
  },
  'ウォッカ': {
    tasteAxis: '原料由来の口当たり（なめらかさ・とろみ・キレ）とほのかな甘み',
    backgroundAxis: '生産国・蒸留所、蒸留回数や濾過方法・仕込み水の特徴',
    servingAxis: '冷凍庫で冷やしてストレート、ソーダ・トニック割り、カクテルベース',
  },
  '梅酒・果実酒': {
    tasteAxis: '果実由来の香りと甘み・酸味のバランス、ベース酒（日本酒・焼酎・ブランデー等）のコクやアルコール感、口当たり（とろみ・果肉感・すっきり感）と余韻',
    backgroundAxis: '生産者・蔵元の所在地や背景、使用果実の品種・産地、ベース酒や漬け込み・熟成などの製法の特徴',
    servingAxis: 'ロック／ソーダ割り／ストレート／お湯割り／水割り等の定番の飲み方、温度帯や合う料理・デザート',
  },
  'その他': {
    tasteAxis: '主原料・製法に由来する香り、甘み・酸味・苦味・アルコール感のバランス',
    backgroundAxis: '生産者・産地、そのお酒の分類（ラム・テキーラ・紹興酒・ハーブ系リキュール・ミード等）と製法',
    servingAxis: 'ストレート／ロック／ソーダ割り等の定番の飲み方',
  },
};

/**
 * 相場目安（referencePrice）の判断ルール共通定数
 * 登録用プロンプトおよび既登録ボトル再推定用プロンプトの単一正本
 */
export const REFERENCE_PRICE_PROMPT_RULES = `【相場目安（referencePrice）】
- 税込・日本円整数のみ。容量（volumeMl）違い混同禁止。
- 優先1（"market"）: 同商品・同容量の国内販売情報（酒販店・公式・EC）があれば実売目安を入れ、note に容量条件や参照元種別を記載。
- 優先2（"inferred"）: 国内販売情報がない場合のみ、根拠(a)〜(d)があれば推測可（note に容量と根拠を20〜40字で明記）: (a)同商品・同容量のメーカー希望小売価格（税込換算） (b)同一銘柄の別容量換算 (c)同生産者同格品や同格同容量類似銘柄の国内相場 (d)海外公式・現地価格の税込換算。
- 推測禁止: (a)〜(d)が成り立たない場合は estimatedPriceYen: null、estimationBasis: null（または省略）。`;

/**
 * SAKE_CATEGORIES と CATEGORY_ATTRIBUTE_DEFS から種類別の主要属性ガイド行を自動生成する純粋関数
 */
export function buildCategoryAttributesPromptGuide(): string {
  return SAKE_CATEGORIES.map((category) => {
    const defs = getCategoryAttributeDefs(category);
    if (defs.length === 0) {
      return `- ${category}: 空オブジェクト {}`;
    }
    const items = defs.map((def) => `${def.key}（${def.promptHint ?? def.label}）`);
    return `- ${category}: ${items.join(', ')}`;
  }).join('\n');
}

/**
 * Gemini 相談用プロンプトを構築する純粋関数
 */
export function buildGeminiConsultationPrompt(options: {
  todayDate?: string;
  allowBatch?: boolean;
} = {}): string {
  void options.todayDate;
  const allowBatch = options.allowBatch ?? false;
  const formatInstruction = allowBatch
    ? `単体は { ... }、複数本写る集合写真は左/上から最大${MAX_GEMINI_BATCH_SIZE}本までのJSON配列 [ {...}, ... ]（7本以上は主要な${MAX_GEMINI_BATCH_SIZE}本のみ）とし、複数本時は各要素に全体写真（左上(0,0)〜右下(1000,1000)整数）の切り抜き座標 "cropBox": [ymin, xmin, ymax, xmax] を付与（インデント省略JSON可）。`
    : '必ず単一JSONオブジェクト { ... } のみ（配列不可）を出力。';

  return `添付写真（ラベル等）とWeb検索の裏付けから、挨拶・補足・コメント（/* */・//）なしの純粋なJSONコードブロック1つのみを出力してください。${formatInstruction}

【厳守する原則】
1. ラベルと信頼できるWeb情報（公式・蔵元/蒸留所・正規輸入元・酒販店等）で裏付けが取れた事実のみを淡々と記述（宣伝文句・誇張禁止）。
2. 不確かな情報は推測せず属性値は null、解説文中は「不明」と明記。
3. description は判定した category 固有の観点で4部構成（①ひとことで ②味わい ③背景・産地・製法 ④飲み方・適温・料理）とし、他種類の観点・用語を混ぜず、4部合計300〜500字目安（不明が多い場合は正確さ優先で短縮可）。複数本時は1本ごとに判定種類の観点で記述。
4. referencePrice のみ下述ルールで推測可（推測価格や根拠は description に書かない）。数値項目（abv・volumeMl・estimatedPriceYen）は単位・カンマ・引用符なしの数値型または null。
5. category は先入観なく写真とWebから下記${SAKE_CATEGORIES.length}種類から1つ選択（発泡性ワイン→「スパークリングワイン」、梅酒・果実リキュール→「梅酒・果実酒」、テキーラ・ラム・紹興酒等→「その他」）。

${REFERENCE_PRICE_PROMPT_RULES}

【categoryAttributes（全${SAKE_CATEGORIES.length}種類と主要属性キー／不明は省略またはnull）】
${buildCategoryAttributesPromptGuide()}

【出力JSON例（実データに置換）】
\`\`\`json
{
  "name": "銘柄名",
  "category": "日本酒",
  "abv": 15.0,
  "volumeMl": 720,
  "categoryAttributes": { "brewery": "蔵元名", "ricePolishingRatio": "50%", "specificName": "純米大吟醸" },
  "description": {
    "summary": "①ひとことで",
    "tasteProfile": "②味わい",
    "background": "③背景",
    "servingSuggestion": "④飲み方"
  },
  "sources": [{ "title": "参照元名", "url": "https://example.com/..." }],
  "referencePrice": { "estimatedPriceYen": 3500, "estimationBasis": "market", "note": "720ml 実売目安" }
}
\`\`\``;
}

/**
 * Gemini から取り込む JSON の型定義
 */
export interface GeminiImportPayload {
  name: string;
  category: SakeCategory;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: Record<string, string | number | null>;
  description: SakeDescription | null;
  sources: DescriptionSource[];
  referencePrice: ReferencePriceInfo | null;
  cropBox?: NormalizedCropBox | null;
}

/**
 * Gemini 取り込みの検証結果型（単一オブジェクト用）
 */
export type GeminiValidationResult =
  | {
      success: true;
      data: GeminiImportPayload;
      warnings: string[];
    }
  | {
      success: false;
      errors: string[];
    };

/**
 * 切り抜き範囲（cropBox）の座標許容誤差（0..1000 スケール基準で ±10 = 1%）
 */
export const CROP_BOX_TOLERANCE = 10;

/**
 * 切り抜き範囲（cropBox）の最小寸法（元画像の3%以上: 30）
 */
export const MIN_CROP_DIMENSION = 30;

/**
 * 値が有限な数値であるかを判定するガード関数
 */
function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

/**
 * Gemini が出力した切り抜き座標（cropBox）を検証・正規化する純粋関数
 *
 * 入力形式:
 * - オブジェクト: { ymin, xmin, ymax, xmax }
 * - 配列: [ymin, xmin, ymax, xmax]（要素数ちょうど4）
 * - 0..1 の小数表現または 0..1000 の整数表現
 *
 * 有効条件:
 * - 各座標が変換前に typeof 'number' かつ Number.isFinite（文字列・真偽値・null・欠落キーは不可）
 * - 配列形式は要素数がちょうど4
 * - わずかな丸め誤差（±CROP_BOX_TOLERANCE = ±10）以内の範囲（-10 <= coord <= 1010）に収まっていること（許容内は 0..1000 へクランプ）
 * - 許容範囲を超える値は不正座標として警告付きで cropBox: null（写真なし）へフォールバック
 * - 0 <= ymin < ymax <= 1000 かつ 0 <= xmin < xmax <= 1000
 * - 幅・高さともに MIN_CROP_DIMENSION (30, 元画像の3%) 以上
 *
 * 未指定・null は写真なし（cropBox: null, 警告なし）
 * 不正座標は警告付きで写真なし（cropBox: null）にフォールバック
 */
export function validateAndNormalizeCropBox(rawCropBox: unknown): {
  cropBox: NormalizedCropBox | null;
  warning?: string;
} {
  if (rawCropBox === undefined || rawCropBox === null || rawCropBox === '') {
    return { cropBox: null };
  }

  let rawYmin: unknown;
  let rawXmin: unknown;
  let rawYmax: unknown;
  let rawXmax: unknown;

  if (Array.isArray(rawCropBox)) {
    if (rawCropBox.length !== 4) {
      return {
        cropBox: null,
        warning: '切り抜き範囲（cropBox）の配列形式は要素数が4である必要があります。写真なしで取り込みます。',
      };
    }
    [rawYmin, rawXmin, rawYmax, rawXmax] = rawCropBox;
  } else if (typeof rawCropBox === 'object' && rawCropBox !== null) {
    const o = rawCropBox as Record<string, unknown>;
    rawYmin = o['ymin'];
    rawXmin = o['xmin'];
    rawYmax = o['ymax'];
    rawXmax = o['xmax'];
  } else {
    return {
      cropBox: null,
      warning: '切り抜き範囲（cropBox）の形式が不正なため、写真なしで取り込みます。',
    };
  }

  // 1. 各座標の型と有限性チェック (typeof === 'number' && Number.isFinite)
  if (
    !isFiniteNumber(rawYmin) ||
    !isFiniteNumber(rawXmin) ||
    !isFiniteNumber(rawYmax) ||
    !isFiniteNumber(rawXmax)
  ) {
    return {
      cropBox: null,
      warning: '切り抜き範囲（cropBox）の座標値が有限な数値でなかったため、写真なしで取り込みます。',
    };
  }

  let ymin = rawYmin;
  let xmin = rawXmin;
  let ymax = rawYmax;
  let xmax = rawXmax;

  // 2. 0.0〜1.0 の比率表現の検出と 0..1000 への正規化
  // 4値すべてが 2.0 以下（かつ少なくとも1つが 0 超）であれば比率表現と判定
  if (
    ymin <= 2.0 &&
    xmin <= 2.0 &&
    ymax <= 2.0 &&
    xmax <= 2.0 &&
    (ymax > 0 || xmax > 0)
  ) {
    ymin = ymin * 1000;
    xmin = xmin * 1000;
    ymax = ymax * 1000;
    xmax = xmax * 1000;
  }

  // 3. 範囲外チェック: わずかなはみ出し（丸め誤差: ±CROP_BOX_TOLERANCE）のみクランプで吸収
  const minBound = -CROP_BOX_TOLERANCE;
  const maxBound = 1000 + CROP_BOX_TOLERANCE;

  if (
    ymin < minBound || ymin > maxBound ||
    xmin < minBound || xmin > maxBound ||
    ymax < minBound || ymax > maxBound ||
    xmax < minBound || xmax > maxBound
  ) {
    return {
      cropBox: null,
      warning: '切り抜き範囲（cropBox）の座標値が有効範囲（0〜1000）外だったため、写真なしで取り込みます。',
    };
  }

  // 4. クランプ (0..1000) と整数化
  ymin = Math.round(Math.max(0, Math.min(1000, ymin)));
  xmin = Math.round(Math.max(0, Math.min(1000, xmin)));
  ymax = Math.round(Math.max(0, Math.min(1000, ymax)));
  xmax = Math.round(Math.max(0, Math.min(1000, xmax)));

  // 5. 整合性チェック: xmin < xmax かつ ymin < ymax
  if (xmin >= xmax || ymin >= ymax) {
    return {
      cropBox: null,
      warning: '切り抜き範囲（cropBox）の開始座標と終了座標が逆転していたため、写真なしで取り込みます。',
    };
  }

  // 6. 最小サイズチェック（元画像の3%以上: MIN_CROP_DIMENSION）
  if (xmax - xmin < MIN_CROP_DIMENSION || ymax - ymin < MIN_CROP_DIMENSION) {
    return {
      cropBox: null,
      warning: '切り抜き範囲（cropBox）が極小（3%未満）だったため、写真なしで取り込みます。',
    };
  }

  return {
    cropBox: { ymin, xmin, ymax, xmax },
  };
}

const MAX_JSON_CANDIDATE_ATTEMPTS = 64;
const ABV_STRING_PATTERN = /^(\d+(?:\.\d+)?)\s*(?:%|％|度)?$/;
const VOLUME_ML_STRING_PATTERN = /^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:ml|ｍｌ)?$/i;
const PRICE_YEN_STRING_PATTERN = /^(?:[¥￥]\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:円)?$/;

function isPlainJsonObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isPrimaryJsonValue(val: unknown): boolean {
  if (isPlainJsonObject(val)) {
    return true;
  }
  return Array.isArray(val) && (val.length === 0 || val.some(isPlainJsonObject));
}

function findBalancedJsonEnd(text: string, start: number): number {
  const stack: Array<'}' | ']'> = [];
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      const expected = stack.pop();
      if (expected !== ch) {
        return -1;
      }
      if (stack.length === 0) {
        return i;
      }
    }
  }

  return -1;
}

/**
 * Markdown コードブロックや前後テキストから JSON 文字列を抽出する
 */
export function extractJsonFromText(rawText: string): string {
  const trimmed = rawText.trim();

  // 1. Markdown フェンスブロックの優先探索（```json 優先 → その他フェンス）
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*([\s\S]*?)\s*```/g;
  const blocks: Array<{ isJsonLang: boolean; body: string }> = [];
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(trimmed)) !== null) {
    const body = (fenceMatch[2] ?? '').trim();
    if (body.length > 0) {
      blocks.push({
        isJsonLang: (fenceMatch[1] ?? '').toLowerCase() === 'json',
        body,
      });
    }
  }

  if (blocks.length > 0) {
    for (const block of blocks) {
      if (!block.isJsonLang) continue;
      try {
        JSON.parse(block.body);
        return block.body;
      } catch {
        // 次の候補へ
      }
    }
    for (const block of blocks) {
      try {
        JSON.parse(block.body);
        return block.body;
      } catch {
        // 次の候補へ
      }
    }
    const firstJsonBlock = blocks.find((b) => b.isJsonLang);
    return (firstJsonBlock ?? blocks[0]!).body;
  }

  // 2. フェンスなし応答からの括弧バランス探索（本文中の [1] 等の脚注に引きずられない）
  let attempts = 0;
  let fallbackCandidate: string | null = null;

  for (let i = 0; i < trimmed.length && attempts < MAX_JSON_CANDIDATE_ATTEMPTS; i++) {
    const ch = trimmed[i];
    if (ch !== '{' && ch !== '[') continue;

    const end = findBalancedJsonEnd(trimmed, i);
    if (end === -1) continue;

    attempts += 1;
    const candidate = trimmed.slice(i, end + 1).trim();
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isPrimaryJsonValue(parsed)) {
        return candidate;
      }
      if (fallbackCandidate === null) {
        fallbackCandidate = candidate;
      }
      i = end;
    } catch {
      // 構文不正な装飾的括弧はスキップして走査継続
    }
  }

  if (fallbackCandidate !== null) {
    return fallbackCandidate;
  }

  // 3. 従来スライスへのフォールバック（途中切れ等の JSON.parse エラーを適切に返す）
  const firstBracket = trimmed.indexOf('[');
  const firstBrace = trimmed.indexOf('{');

  if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
    const lastBracket = trimmed.lastIndexOf(']');
    if (lastBracket > firstBracket) {
      return trimmed.slice(firstBracket, lastBracket + 1).trim();
    }
  }

  if (firstBrace !== -1) {
    const lastBrace = trimmed.lastIndexOf('}');
    if (lastBrace > firstBrace) {
      return trimmed.slice(firstBrace, lastBrace + 1).trim();
    }
  }

  return trimmed;
}

/**
 * 相場目安の estimatedPriceYen を予備検証・整数丸めする共通ヘルパー
 */
export function parseEstimatedPriceYen(
  rawValue: unknown,
  options: { allowStringNormalization?: boolean } = {}
): { valid: true; value: number | null; warning?: string } | { valid: false; error: string } {
  if (rawValue === undefined || rawValue === null) {
    return { valid: true, value: null };
  }
  if (typeof rawValue === 'number' && Number.isFinite(rawValue) && rawValue >= 0) {
    return { valid: true, value: Math.round(rawValue) };
  }
  if (options.allowStringNormalization && typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    const match = trimmed.match(PRICE_YEN_STRING_PATTERN);
    if (match && match[1]) {
      const parsed = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed >= 0) {
        return {
          valid: true,
          value: Math.round(parsed),
          warning: '相場目安（estimatedPriceYen）が文字列形式だったため数値へ正規化しました。',
        };
      }
    }
  }
  return {
    valid: false,
    error: '相場目安（estimatedPriceYen）は 0 以上の数値または null である必要があります。',
  };
}

/**
 * 相場目安オブジェクトの各フィールド（fetchedDate / estimationBasis / note）を
 * 正規化・警告生成する共通ヘルパー
 */
export function normalizeReferencePriceFields(
  r: Record<string, unknown>,
  estPrice: number | null,
  today: string,
  options: { warnOnMissingFetchedDate?: boolean } = {}
): { referencePrice: ReferencePriceInfo | null; warnings: string[] } {
  const warnings: string[] = [];
  const warnOnMissingFetchedDate = options.warnOnMissingFetchedDate ?? true;

  let fetchedDate: string | null = null;
  const rawFetchedDate = r['fetchedDate'];
  if (typeof rawFetchedDate === 'string' && isValidCalendarDate(rawFetchedDate.trim())) {
    fetchedDate = rawFetchedDate.trim();
  } else if (estPrice !== null) {
    fetchedDate = today;
    const isOmittedOrNull = rawFetchedDate === undefined || rawFetchedDate === null;
    if (!isOmittedOrNull || warnOnMissingFetchedDate) {
      warnings.push(`相場目安の取得日を本日の日付（${today}）で補完しました。`);
    }
  }

  const note = typeof r['note'] === 'string' && r['note'].trim().length > 0
    ? r['note'].trim()
    : undefined;

  let estimationBasis: ReferencePriceBasis | undefined;
  const rawBasis = r['estimationBasis'];
  const isEmptyBasis =
    rawBasis === undefined ||
    rawBasis === null ||
    (typeof rawBasis === 'string' && rawBasis.trim().length === 0);

  if (!isEmptyBasis) {
    if (estPrice === null) {
      warnings.push('相場目安の金額が null のため根拠区分（estimationBasis）を除外しました。');
    } else if (typeof rawBasis === 'string') {
      const normalizedBasis = rawBasis.trim().toLowerCase();
      if ((REFERENCE_PRICE_BASES as readonly string[]).includes(normalizedBasis)) {
        estimationBasis = normalizedBasis as ReferencePriceBasis;
      } else {
        warnings.push(
          `相場目安の根拠区分（estimationBasis）「${rawBasis.trim()}」が未対応の値だったため未指定として取り込みました。`
        );
      }
    } else {
      warnings.push(
        `相場目安の根拠区分（estimationBasis）「${String(rawBasis)}」が未対応の値だったため未指定として取り込みました。`
      );
    }
  }

  if (estPrice !== null && estimationBasis === 'inferred' && note === undefined) {
    warnings.push('相場目安が根拠ベースの推測（inferred）ですが、推測根拠のメモ（note）が空欄です。');
  }

  if (estPrice === null && fetchedDate === null && note === undefined) {
    return { referencePrice: null, warnings };
  }

  return {
    referencePrice: {
      estimatedPriceYen: estPrice,
      fetchedDate,
      ...(estimationBasis !== undefined ? { estimationBasis } : {}),
      ...(note ? { note } : {}),
    },
    warnings,
  };
}

/**
 * 単一の JSON オブジェクトを二段階検証する純粋関数
 */
export function validateSingleGeminiItem(
  obj: Record<string, unknown>,
  options: { todayDate?: string } = {}
): GeminiValidationResult {
  const today = options.todayDate ?? getTodayDateString();
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. 必須項目: name (非空文字列)
  if (typeof obj['name'] !== 'string' || obj['name'].trim().length === 0) {
    errors.push('必須項目「名前（銘柄名）」が含まれていないか空欄です。');
  }
  const name = typeof obj['name'] === 'string' ? obj['name'].trim() : '';

  // 2. 必須項目: category (固定12種)
  if (!isSakeCategory(obj['category'])) {
    const catStr = String(obj['category'] ?? '');
    errors.push(
      `種類「${catStr}」は未対応です（対応種類: ${SAKE_CATEGORIES.join(', ')}）。`
    );
  }
  const category = (isSakeCategory(obj['category']) ? obj['category'] : 'その他') as SakeCategory;

  // 3. 数値項目: abv (度数) - 数値型・null、または単位付きの単一数値文字列を警告付き正規化
  let abv: number | null = null;
  if (obj['abv'] === undefined || obj['abv'] === null) {
    abv = null;
  } else if (typeof obj['abv'] === 'number' && !isNaN(obj['abv']) && obj['abv'] >= 0 && obj['abv'] <= 100) {
    abv = obj['abv'];
  } else if (typeof obj['abv'] === 'string') {
    const abvMatch = obj['abv'].trim().match(ABV_STRING_PATTERN);
    const parsedAbv = abvMatch && abvMatch[1] ? Number(abvMatch[1]) : NaN;
    if (Number.isFinite(parsedAbv) && parsedAbv >= 0 && parsedAbv <= 100) {
      abv = parsedAbv;
      warnings.push('度数（abv）が文字列形式だったため数値へ正規化しました。');
    } else {
      errors.push('度数（abv）は 0〜100 の数値または null である必要があります。');
    }
  } else {
    errors.push('度数（abv）は 0〜100 の数値または null である必要があります。');
  }

  // 4. 数値項目: volumeMl (容量) - 正の数値型・null、または ml/カンマ付きの単一数値文字列を警告付き正規化
  let volumeMl: number | null = null;
  if (obj['volumeMl'] === undefined || obj['volumeMl'] === null) {
    volumeMl = null;
  } else if (typeof obj['volumeMl'] === 'number' && !isNaN(obj['volumeMl']) && obj['volumeMl'] > 0) {
    const rounded = Math.round(obj['volumeMl']);
    if (rounded < 1) {
      errors.push('容量（volumeMl）は正の数値または null である必要があります。');
    } else {
      volumeMl = rounded;
    }
  } else if (typeof obj['volumeMl'] === 'string') {
    const volMatch = obj['volumeMl'].trim().match(VOLUME_ML_STRING_PATTERN);
    const parsedVol = volMatch && volMatch[1] ? Number(volMatch[1].replace(/,/g, '')) : NaN;
    const rounded = Number.isFinite(parsedVol) && parsedVol > 0 ? Math.round(parsedVol) : 0;
    if (rounded >= 1) {
      volumeMl = rounded;
      warnings.push('容量（volumeMl）が文字列形式だったため数値へ正規化しました。');
    } else {
      errors.push('容量（volumeMl）は正の数値または null である必要があります。');
    }
  } else {
    errors.push('容量（volumeMl）は正の数値または null である必要があります。');
  }

  // 5. 相場目安の予備チェック（基本数値型エラーを即座に検出するため）
  let estPrice: number | null = null;
  if (typeof obj['referencePrice'] === 'object' && obj['referencePrice'] !== null && !Array.isArray(obj['referencePrice'])) {
    const r = obj['referencePrice'] as Record<string, unknown>;
    const priceRes = parseEstimatedPriceYen(r['estimatedPriceYen'], {
      allowStringNormalization: true,
    });
    if (priceRes.valid) {
      estPrice = priceRes.value;
      if (priceRes.warning) {
        warnings.push(priceRes.warning);
      }
    } else {
      errors.push(priceRes.error);
    }
  }

  // エラーがあれば即座に返却
  if (errors.length > 0) {
    return { success: false, errors };
  }

  // 6. 種類別追加属性: categoryAttributes
  const categoryAttributes: Record<string, string | number | null> = {};

  if (typeof obj['categoryAttributes'] === 'object' && obj['categoryAttributes'] !== null && !Array.isArray(obj['categoryAttributes'])) {
    const rawAttrs = obj['categoryAttributes'] as Record<string, unknown>;
    for (const [key, val] of Object.entries(rawAttrs)) {
      if (isAllowedCategoryAttributeKey(category, key)) {
        if (val === null || val === undefined || val === '' || val === '不明') {
          categoryAttributes[key] = null;
        } else if (key === 'vintageYear') {
          const numYear = Number(val);
          if (!isNaN(numYear) && numYear >= 1800 && numYear <= 2100) {
            categoryAttributes[key] = numYear;
          } else {
            categoryAttributes[key] = null;
            warnings.push(`${category}の年号（ヴィンテージ）「${String(val)}」が不正だったため空欄にしました。`);
          }
        } else {
          categoryAttributes[key] = String(val).trim();
        }
      } else {
        warnings.push(`${category}に未定義の属性キー「${key}」を無視しました。`);
      }
    }
  }

  // 7. 解説: description (4部構成)
  let description: SakeDescription | null = null;
  if (typeof obj['description'] === 'object' && obj['description'] !== null && !Array.isArray(obj['description'])) {
    const desc = obj['description'] as Record<string, unknown>;
    const summary = typeof desc['summary'] === 'string' ? desc['summary'].trim() : '';
    const tasteProfile = typeof desc['tasteProfile'] === 'string' ? desc['tasteProfile'].trim() : '';
    const background = typeof desc['background'] === 'string' ? desc['background'].trim() : '';
    const servingSuggestion = typeof desc['servingSuggestion'] === 'string' ? desc['servingSuggestion'].trim() : '';

    if (!summary && !tasteProfile && !background && !servingSuggestion) {
      warnings.push('解説の全項目が空でした。');
    } else {
      if (!summary || !tasteProfile || !background || !servingSuggestion) {
        warnings.push('解説の4部のうち一部が空欄です。');
      }
      description = {
        summary,
        tasteProfile,
        background,
        servingSuggestion,
      };
    }
  } else if (obj['description'] !== null && obj['description'] !== undefined) {
    warnings.push('解説データがオブジェクト形式でなかったため無視しました。');
  }

  // 8. 出典: sources (URLリスト)
  const sources: DescriptionSource[] = [];
  if (Array.isArray(obj['sources'])) {
    for (const src of obj['sources']) {
      if (typeof src === 'object' && src !== null) {
        const s = src as Record<string, unknown>;
        const url = typeof s['url'] === 'string' ? s['url'].trim() : '';
        const title = typeof s['title'] === 'string' ? s['title'].trim() : undefined;

        if (isValidHttpUrl(url)) {
          sources.push({
            url,
            ...(title ? { title } : {}),
          });
        } else if (url.length > 0) {
          warnings.push(`不正な形式の出典URL「${url}」を除外しました。`);
        }
      }
    }
  }

  // 9. 相場目安: referencePrice (購入価格とは完全分離)
  let referencePrice: ReferencePriceInfo | null = null;
  if (typeof obj['referencePrice'] === 'object' && obj['referencePrice'] !== null && !Array.isArray(obj['referencePrice'])) {
    const normalized = normalizeReferencePriceFields(
      obj['referencePrice'] as Record<string, unknown>,
      estPrice,
      today,
      { warnOnMissingFetchedDate: false }
    );
    referencePrice = normalized.referencePrice;
    warnings.push(...normalized.warnings);
  }

  // 10. 切り抜き座標: cropBox
  let cropBox: NormalizedCropBox | null = null;
  if ('cropBox' in obj) {
    const cropResult = validateAndNormalizeCropBox(obj['cropBox']);
    cropBox = cropResult.cropBox;
    if (cropResult.warning) {
      warnings.push(cropResult.warning);
    }
  }

  return {
    success: true,
    data: {
      name,
      category,
      abv,
      volumeMl,
      categoryAttributes,
      description,
      sources,
      referencePrice,
      cropBox,
    },
    warnings,
  };
}

/**
 * Gemini 単一オブジェクト取り込み JSON を構文解析・2段階検証する純粋関数
 *
 * エラー（弾く）：構文エラー、オブジェクトでない、配列である、name 欠落/空、未知の種類、不正な数値型
 * 警告（通す）：未知属性キーの除外、不正 URL の除外、相場目安取得日補完、解説の一部の欠落、cropBox 不正
 */
export function parseAndValidateGeminiJson(
  rawInput: unknown,
  options: { todayDate?: string } = {}
): GeminiValidationResult {
  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    const jsonStr = extractJsonFromText(rawInput);
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      return {
        success: false,
        errors: ['JSONの形式が正しくありません。Geminiの出力が途中で切れていないか確認してください。'],
      };
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      success: false,
      errors: ['取り込みデータの形式が不正です（JSONオブジェクトである必要があります）。'],
    };
  }

  return validateSingleGeminiItem(parsed as Record<string, unknown>, options);
}

/**
 * Gemini バッチ取り込みの個別要素検証結果型
 */
export type GeminiBatchItemValidationResult =
  | {
      index: number;
      success: true;
      data: GeminiImportPayload;
      errors: string[];
      warnings: string[];
    }
  | {
      index: number;
      success: false;
      data?: never;
      errors: string[];
      warnings: string[];
    };

/**
 * Gemini バッチ取り込みの全体検証結果型
 */
export interface GeminiBatchValidationResult {
  totalCount: number;
  validCount: number;
  items: GeminiBatchItemValidationResult[];
  globalErrors: string[];
  globalWarnings: string[];
}

/**
 * Gemini 配列取り込み JSON を構文解析・各要素を個別に2段階検証する純粋関数
 */
export function parseAndValidateGeminiBatchJson(
  rawInput: unknown,
  options: { todayDate?: string } = {}
): GeminiBatchValidationResult {
  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    const jsonStr = extractJsonFromText(rawInput);
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      return {
        totalCount: 0,
        validCount: 0,
        items: [],
        globalErrors: ['JSONの形式が正しくありません。Geminiの出力が途中で切れていないか確認してください。'],
        globalWarnings: [],
      };
    }
  }

  if (!Array.isArray(parsed)) {
    return {
      totalCount: 0,
      validCount: 0,
      items: [],
      globalErrors: ['取り込みデータの形式が不正です（JSON配列である必要があります）。'],
      globalWarnings: [],
    };
  }

  if (parsed.length === 0) {
    return {
      totalCount: 0,
      validCount: 0,
      items: [],
      globalErrors: ['取り込みデータが空の配列です。'],
      globalWarnings: [],
    };
  }

  const globalWarnings: string[] = [];
  const targetElements =
    parsed.length > MAX_GEMINI_BATCH_SIZE
      ? parsed.slice(0, MAX_GEMINI_BATCH_SIZE)
      : parsed;

  if (parsed.length > MAX_GEMINI_BATCH_SIZE) {
    globalWarnings.push(
      `一度に取り込める上限（${MAX_GEMINI_BATCH_SIZE}本）を超えたため（検出件数: ${parsed.length}本）、先頭${MAX_GEMINI_BATCH_SIZE}本のみを取り込み対象としました。残りのボトルは別途取り込んでください。`
    );
  }

  const items: GeminiBatchItemValidationResult[] = [];
  let validCount = 0;

  for (let i = 0; i < targetElements.length; i++) {
    const element = targetElements[i];
    if (typeof element !== 'object' || element === null || Array.isArray(element)) {
      items.push({
        index: i,
        success: false,
        errors: [`${i + 1}本目: JSONオブジェクト形式ではありません。`],
        warnings: [],
      });
      continue;
    }

    const itemResult = validateSingleGeminiItem(element as Record<string, unknown>, options);
    if (itemResult.success) {
      validCount++;
      items.push({
        index: i,
        success: true,
        data: itemResult.data,
        errors: [],
        warnings: itemResult.warnings,
      });
    } else {
      items.push({
        index: i,
        success: false,
        errors: itemResult.errors.map((err) => `${i + 1}本目: ${err}`),
        warnings: [],
      });
    }
  }

  return {
    totalCount: targetElements.length,
    validCount,
    items,
    globalErrors: [],
    globalWarnings,
  };
}

/**
 * Gemini 取り込みの判別共用体型
 */
export type GeminiImportResult =
  | { kind: 'single'; result: GeminiValidationResult }
  | { kind: 'batch'; result: GeminiBatchValidationResult };

/**
 * Gemini 入力が単一オブジェクトか配列かを自動判別して検証する純粋関数
 */
export function parseAndValidateGeminiInput(
  rawInput: unknown,
  options: { todayDate?: string } = {}
): GeminiImportResult {
  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    const jsonStr = extractJsonFromText(rawInput);
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      return {
        kind: 'single',
        result: {
          success: false,
          errors: ['JSONの形式が正しくありません。Geminiの出力が途中で切れていないか確認してください。'],
        },
      };
    }
  }

  if (Array.isArray(parsed)) {
    return {
      kind: 'batch',
      result: parseAndValidateGeminiBatchJson(parsed, options),
    };
  }

  return {
    kind: 'single',
    result: parseAndValidateGeminiJson(parsed, options),
  };
}

export interface MergeResult<T> {
  merged: T;
  skippedFields: string[];
}

/**
 * ユーザーの手編集項目（userEditedFields）を上書きから保護しつつ、
 * Gemini 取り込み結果を現在の入力データにマージする純粋関数
 */
export function mergeGeminiPayloadIntoBottle<T extends CreateBottleInput | BottleRecord>(
  current: T,
  payload: GeminiImportPayload,
  userEditedFields: string[] = []
): MergeResult<T> {
  const editedSet = new Set(userEditedFields);
  const skippedFields: string[] = [];

  const shouldOverwrite = (fieldKey: string): boolean => {
    if (editedSet.has(fieldKey)) {
      // ユーザーが手動編集した項目は、現在値の有無（空欄・null）にかかわらず保護する
      skippedFields.push(fieldKey);
      return false;
    }
    return true;
  };

  // 1. name
  const name = shouldOverwrite('name')
    ? payload.name
    : current.name;

  // 2. category
  const category = shouldOverwrite('category')
    ? payload.category
    : current.category;

  // 3. abv
  const abv = shouldOverwrite('abv')
    ? payload.abv
    : current.abv;

  // 4. volumeMl
  const volumeMl = shouldOverwrite('volumeMl')
    ? payload.volumeMl
    : current.volumeMl;

  // 5. categoryAttributes（種類変更時は旧属性を引き継がず、旧属性の編集保護フラグも無効化）
  const isCategoryChanged = category !== current.category;
  const currentAttrs = (current.categoryAttributes ?? {}) as Record<string, unknown>;
  const mergedAttrs: Record<string, unknown> = isCategoryChanged ? {} : { ...currentAttrs };

  if (category === payload.category) {
    for (const [key, val] of Object.entries(payload.categoryAttributes)) {
      if (isCategoryChanged) {
        if (val !== null) {
          mergedAttrs[key] = val;
        }
      } else {
        const fieldKey = `categoryAttributes.${key}`;
        if (shouldOverwrite(fieldKey)) {
          if (val !== null) {
            mergedAttrs[key] = val;
          } else {
            delete mergedAttrs[key];
          }
        }
      }
    }
  }

  // 6. description
  let mergedDescription: SakeDescription | null = null;
  const currentDesc = current.description ?? {
    summary: '',
    tasteProfile: '',
    background: '',
    servingSuggestion: '',
  };
  const payloadDesc = payload.description ?? {
    summary: '',
    tasteProfile: '',
    background: '',
    servingSuggestion: '',
  };

  const summary = shouldOverwrite('description.summary')
    ? payloadDesc.summary
    : currentDesc.summary;

  const tasteProfile = shouldOverwrite('description.tasteProfile')
    ? payloadDesc.tasteProfile
    : currentDesc.tasteProfile;

  const background = shouldOverwrite('description.background')
    ? payloadDesc.background
    : currentDesc.background;

  const servingSuggestion = shouldOverwrite('description.servingSuggestion')
    ? payloadDesc.servingSuggestion
    : currentDesc.servingSuggestion;

  if (summary || tasteProfile || background || servingSuggestion) {
    mergedDescription = {
      summary,
      tasteProfile,
      background,
      servingSuggestion,
    };
  }

  // 7. sources
  let mergedSources: DescriptionSource[] = [];
  if (shouldOverwrite('sources')) {
    mergedSources = payload.sources ? [...payload.sources] : [];
  } else {
    mergedSources = current.sources ? [...current.sources] : [];
  }

  // 8. referencePrice（購入価格 purchasePriceYen とは完全に別フィールド）
  let mergedReferencePrice: ReferencePriceInfo | null = null;
  if (shouldOverwrite('referencePrice')) {
    mergedReferencePrice = payload.referencePrice ? { ...payload.referencePrice } : null;
  } else {
    mergedReferencePrice = current.referencePrice ? { ...current.referencePrice } : null;
  }

  const merged = {
    ...current,
    name,
    category,
    abv,
    volumeMl,
    categoryAttributes: mergedAttrs as CategoryAttributes,
    description: mergedDescription,
    sources: mergedSources,
    referencePrice: mergedReferencePrice,
  };

  return {
    merged: merged as T,
    skippedFields,
  };
}

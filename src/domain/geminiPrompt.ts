import { SakeCategory, SAKE_CATEGORIES } from '../types/sake';
import { getCategoryAttributeDefs } from './categories';
import { MAX_GEMINI_BATCH_SIZE } from './geminiParser';

/**
 * 種類別の解説の軸定義（正本: docs/archive/step2-design.md §2）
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
- 優先2（"inferred"）: 国内販売情報が見つからない場合は、根拠(a)〜(d)を順に確認し、成り立つ根拠があれば推測値を入れる（note に容量と根拠を20〜40字で明記）: (a)同商品・同容量のメーカー希望小売価格（税込換算） (b)同一銘柄の別容量換算 (c)同生産者同格品や同格同容量類似銘柄の国内相場 (d)海外公式・現地価格の税込換算。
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
    ? `単体は { ... }、複数本写る集合写真は左/上から最大${MAX_GEMINI_BATCH_SIZE}本までのJSON配列 [ {...}, ... ]（7本以上は主要な${MAX_GEMINI_BATCH_SIZE}本のみ）とし、複数本時は各要素に全体写真（左上(0,0)〜右下(1000,1000)整数）でボトル全体（キャップから底まで）が収まる矩形の切り抜き座標 "cropBox": [ymin, xmin, ymax, xmax] を付与（インデント省略JSON可）。`
    : '必ず単一JSONオブジェクト { ... } のみ（配列不可）を出力。';

  return `添付写真（ラベル等）とWeb検索の裏付けから、挨拶・補足・コメント（/* */・//）なしの純粋なJSONコードブロック1つのみを出力してください。${formatInstruction}

【厳守する原則】
1. ラベルと信頼できるWeb情報（公式・蔵元/蒸留所・正規輸入元・酒販店等）で裏付けが取れた事実のみを淡々と記述（宣伝文句・誇張禁止）。
2. 不確かな情報は推測せず属性値は null、解説文中は「不明」と明記。
3. description は判定した category 固有の観点で4部構成（①ひとことで ②味わい ③背景・産地・製法 ④飲み方・適温・料理）とし、他種類の観点・用語を混ぜず、4部合計300〜500字目安（不明が多い場合は正確さ優先で短縮可）。複数本時は1本ごとに判定種類の観点で記述。
4. referencePrice のみ下述ルールで推測可（推測価格や根拠は description に書かない）。数値項目（abv・volumeMl・estimatedPriceYen）は単位・カンマ・引用符なしの数値型または null。
5. category は先入観なく写真とWebから下記${SAKE_CATEGORIES.length}種類から1つ選択（発泡性ワイン→「スパークリングワイン」、梅酒・果実リキュール→「梅酒・果実酒」、テキーラ・ラム・紹興酒等→「その他」）。

${REFERENCE_PRICE_PROMPT_RULES}
- 公式・蔵元情報に価格がない場合も、銘柄名・容量で酒販店・ECを別途Web検索して確認。
- 容量不明（volumeMl: null）でも標準流通容量が1つに定まる場合はその容量で算出し note に明記（複数流通等で特定不可なら estimatedPriceYen: null）。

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

export {
  MAX_GEMINI_BATCH_SIZE,
  CROP_BOX_TOLERANCE,
  MIN_CROP_DIMENSION,
  validateAndNormalizeCropBox,
  extractJsonFromText,
  parseEstimatedPriceYen,
  normalizeReferencePriceFields,
  parseAndValidateGeminiJson,
  parseAndValidateGeminiBatchJson,
  parseAndValidateGeminiInput,
  mergeGeminiPayloadIntoBottle,
} from './geminiParser';
export type {
  GeminiImportPayload,
  GeminiValidationResult,
  GeminiBatchItemValidationResult,
  GeminiBatchValidationResult,
  GeminiImportResult,
  MergeResult,
} from './geminiParser';

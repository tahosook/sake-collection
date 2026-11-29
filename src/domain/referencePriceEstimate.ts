import {
  BottleRecord,
  CategoryAttributes,
  ReferencePriceInfo,
  SakeCategory,
} from '../types/sake';
import { getTodayDateString } from './bottleUtils';
import { CATEGORY_ATTRIBUTE_LABELS } from './categories';
import {
  REFERENCE_PRICE_PROMPT_RULES,
  extractJsonFromText,
  normalizeReferencePriceFields,
  parseEstimatedPriceYen,
} from './geminiPrompt';

export const REFERENCE_PRICE_ESTIMATE_ERROR_CODES = [
  'INSUFFICIENT_INFO',
  'ESTIMATION_FAILED',
] as const;

export type ReferencePriceEstimateErrorCode =
  (typeof REFERENCE_PRICE_ESTIMATE_ERROR_CODES)[number];

/** 相場目安の再推定に必要な対象ボトル情報（購入情報・感想メモは一切含めない） */
export interface ReferencePriceEstimateTarget {
  name: string;
  category: SakeCategory;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: CategoryAttributes;
  /** 比較表示用の現在値（プロンプト本文にはアンカリング防止のため含めない） */
  currentReferencePrice: ReferencePriceInfo | null;
}

export interface ReferencePriceEstimateProposal {
  referencePrice: ReferencePriceInfo;
  warnings: string[];
}

export type ReferencePriceEstimateFailureKind =
  | 'gemini_reported'
  | 'unestimable_null'
  | 'invalid_json'
  | 'invalid_schema';

export interface ReferencePriceEstimateFailure {
  kind: ReferencePriceEstimateFailureKind;
  errorCode?: ReferencePriceEstimateErrorCode;
  title: string;
  reasons: string[];
  hint: string;
}

export type ReferencePriceEstimateValidationResult =
  | { success: true; proposal: ReferencePriceEstimateProposal }
  | { success: false; failure: ReferencePriceEstimateFailure };

export type ReferencePriceEstimateStep = 'prompt' | 'paste_json' | 'compare';

/**
 * 相場目安再推定モーダルの 3 ステップ進行・検証状態
 */
export interface ReferencePriceEstimateFlowState {
  step: ReferencePriceEstimateStep;
  generatedPrompt: string;
  jsonText: string;
  parseFailure: ReferencePriceEstimateFailure | null;
  proposal: ReferencePriceEstimateProposal | null;
}

const ERROR_CODE_METADATA: Record<
  ReferencePriceEstimateErrorCode,
  { title: string; defaultReason: string; hint: string }
> = {
  INSUFFICIENT_INFO: {
    title: '銘柄・根拠が特定できず相場目安を推定できませんでした',
    defaultReason:
      '銘柄・格付けや基準となる定価・類似銘柄相場が特定できなかったため推定できませんでした。',
    hint: '現在の相場目安は変更されません。詳細情報（容量・蔵元・ヴィンテージ等）を補足するか、編集画面から手入力してください。',
  },
  ESTIMATION_FAILED: {
    title: '相場目安の推定に失敗しました',
    defaultReason: '指定された情報から相場目安を算出できませんでした。',
    hint: '現在の相場目安は変更されません。もう一度 Gemini で実行するか、編集画面から手入力してください。',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * BottleRecord から相場目安再推定に必要な公開情報のみを切り出す純粋関数
 * 購入情報（購入価格・購入日・購入場所）や感想メモは一切含めない
 */
export function toReferencePriceEstimateTarget(
  bottle: BottleRecord
): ReferencePriceEstimateTarget {
  return {
    name: bottle.name,
    category: bottle.category,
    abv: bottle.abv,
    volumeMl: bottle.volumeMl,
    categoryAttributes: { ...bottle.categoryAttributes } as CategoryAttributes,
    currentReferencePrice: bottle.referencePrice ? { ...bottle.referencePrice } : null,
  };
}

/**
 * 既登録ボトルの公開情報をもとに相場目安を再推定する Gemini 相談用プロンプトを構築する純粋関数
 * （写真不要・購入情報/感想メモ/既存推定金額はアンカリングおよびプライバシー保護のため含めない）
 */
export function buildReferencePriceEstimatePrompt(
  target: ReferencePriceEstimateTarget,
  options: { todayDate?: string } = {}
): string {
  const today = options.todayDate ?? getTodayDateString();
  const attrLabels = CATEGORY_ATTRIBUTE_LABELS[target.category] ?? {};
  const attrEntries = Object.entries(target.categoryAttributes ?? {})
    .filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '')
    .map(([key, val]) => `${attrLabels[key] ?? key}: ${String(val)}`);

  const bottleInfoLines: string[] = [
    `- 銘柄名: ${target.name}`,
    `- 種類: ${target.category}`,
  ];
  if (target.volumeMl !== null) {
    bottleInfoLines.push(
      `- 容量: ${target.volumeMl}ml（※この容量の価格のみを対象としてください）`
    );
  } else {
    bottleInfoLines.push(
      '- 容量: 未登録（この銘柄の標準的な流通容量を前提とする場合は note に容量を明記してください。対象容量が特定できない場合は無理に推定せず estimatedPriceYen を null にしてください）'
    );
  }
  if (target.abv !== null) {
    bottleInfoLines.push(`- 度数: ${target.abv}%`);
  }
  if (attrEntries.length > 0) {
    bottleInfoLines.push(`- 種類別属性: ${attrEntries.join(' / ')}`);
  }

  return `登録済みのお酒について、Web検索で裏付けを取った上で日本国内の相場目安（referencePrice）のみを推定・推測してください。
挨拶や補足文は一切含めず、下記のJSON形式のコードブロック1つだけを出力してください。

【対象のお酒】
${bottleInfoLines.join('\n')}

${REFERENCE_PRICE_PROMPT_RULES}
※出力する JSON 内には /* */ や // などのコメントを一切含めないでください（純粋な JSON のみを出力してください）。

【成功時JSONフォーマット（価格を推定・推測できた場合）】
\`\`\`json
{
  "status": "ok",
  "referencePrice": {
    "estimatedPriceYen": 3500,
    "fetchedDate": "${today}",
    "estimationBasis": "market",
    "note": "720ml 国内酒販店の税込実売目安"
  }
}
\`\`\`

【推定不可時JSONフォーマット（根拠が何も成り立たない場合）】
\`\`\`json
{
  "status": "error",
  "errorCode": "INSUFFICIENT_INFO",
  "reason": "銘柄・格付けや基準となる定価・類似銘柄相場が特定できなかったため推定できませんでした"
}
\`\`\`
※errorCode は次から選択: "INSUFFICIENT_INFO"（根拠不足で推定不可）, "ESTIMATION_FAILED"（その他の推定失敗）`;
}

function normalizeErrorCode(rawCode: unknown): ReferencePriceEstimateErrorCode {
  if (typeof rawCode === 'string') {
    const upper = rawCode.trim().toUpperCase();
    if (
      (REFERENCE_PRICE_ESTIMATE_ERROR_CODES as readonly string[]).includes(upper)
    ) {
      return upper as ReferencePriceEstimateErrorCode;
    }
  }
  return 'ESTIMATION_FAILED';
}

function buildGeminiReportedFailure(
  obj: Record<string, unknown>
): ReferencePriceEstimateFailure {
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
 * Gemini から返された相場目安再推定結果 JSON を厳密に検証・正規化する純粋関数
 * 失敗や根拠不足 null の場合は現在値を変更せず、失敗種別・理由・ヒントを返す
 */
export function parseAndValidateReferencePriceEstimateJson(
  rawInput: unknown,
  options: { todayDate?: string } = {}
): ReferencePriceEstimateValidationResult {
  const today = options.todayDate ?? getTodayDateString();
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
            'JSON 形式が正しくないか、Gemini の出力が途中で切れている可能性があります。',
          ],
          hint: 'Gemini の回答全文（```json ... ```）をそのまま貼り付けて再度お試しください。',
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

  // 1. 明示的失敗 JSON の判定（fail-closed: referencePrice が同居してもエラー優先）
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
        hint: '成功時は status: "ok"、推定不可時は status: "error" の JSON を出力させてください。',
      },
    };
  }

  // 2. referencePrice オブジェクトの存在チェック（他フィールドは無視）
  const rawRefPrice = parsed['referencePrice'];
  if (!isRecord(rawRefPrice)) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '相場目安データ（referencePrice）が含まれていません',
        reasons: ['相場目安（referencePrice）がオブジェクト形式で出力されませんでした。'],
        hint: 'プロンプトで指定した JSON フォーマットの出力を貼り付けてください。',
      },
    };
  }

  // 3. estimatedPriceYen キーの存在チェックおよび数値/null判定
  // （parseEstimatedPriceYen は登録取り込み互換のため undefined を null 扱いするため、ここでは先にキー存在を必須とする）
  if (
    !Object.hasOwn(rawRefPrice, 'estimatedPriceYen') ||
    rawRefPrice['estimatedPriceYen'] === undefined
  ) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '相場目安の金額（estimatedPriceYen）が含まれていません',
        reasons: ['referencePrice オブジェクトに estimatedPriceYen が指定されていません。'],
        hint: 'estimatedPriceYen は 0 以上の数値または明示的な null として出力させてください。',
      },
    };
  }

  const priceRes = parseEstimatedPriceYen(rawRefPrice['estimatedPriceYen']);
  if (!priceRes.valid) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '相場目安の金額が不正です',
        reasons: [priceRes.error],
        hint: 'estimatedPriceYen は 0 以上の数値または null として出力させてください。',
      },
    };
  }

  if (priceRes.value === null) {
    const rawNote =
      typeof rawRefPrice['note'] === 'string' && rawRefPrice['note'].trim().length > 0
        ? rawRefPrice['note'].trim()
        : null;
    return {
      success: false,
      failure: {
        kind: 'unestimable_null',
        title: '根拠が見つからず相場目安を推定できませんでした',
        reasons: [
          rawNote ?? '国内販売情報や定価・類似銘柄など、筋の通る根拠が見つかりませんでした。',
        ],
        hint: '現在の相場目安は変更されません。手入力で設定する場合は編集画面から入力できます。',
      },
    };
  }

  // 4. fetchedDate / estimationBasis / note の正規化（登録時と単一ロジック共有）
  const normalized = normalizeReferencePriceFields(rawRefPrice, priceRes.value, today);
  if (!normalized.referencePrice) {
    return {
      success: false,
      failure: {
        kind: 'invalid_schema',
        title: '相場目安データの正規化に失敗しました',
        reasons: ['有効な相場目安を構築できませんでした。'],
        hint: 'もう一度 Gemini で実行するか、編集画面から手入力してください。',
      },
    };
  }

  return {
    success: true,
    proposal: {
      referencePrice: normalized.referencePrice,
      warnings: normalized.warnings,
    },
  };
}

/**
 * 確定した相場目安提案を既存 BottleRecord へイミュータブルに適用する純粋関数
 * referencePrice, userEditedFields（'referencePrice' 追加）, updatedAt のみを更新する
 */
export function applyReferencePriceEstimate<C extends SakeCategory>(
  bottle: BottleRecord<C>,
  proposal: Pick<ReferencePriceEstimateProposal, 'referencePrice'>,
  options: { nowIso?: string } = {}
): BottleRecord<C> {
  const editedSet = new Set(bottle.userEditedFields);
  editedSet.add('referencePrice');

  return {
    ...bottle,
    referencePrice: { ...proposal.referencePrice },
    userEditedFields: Array.from(editedSet),
    updatedAt: options.nowIso ?? new Date().toISOString(),
  };
}

/**
 * 相場目安再推定フローの初期状態を返す純粋関数
 */
export function createInitialReferencePriceEstimateFlowState(
  generatedPrompt: string = ''
): ReferencePriceEstimateFlowState {
  return {
    step: 'prompt',
    generatedPrompt,
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * Step 1（プロンプト確認・コピー）から Step 2（JSON 貼り付け）へ進む純粋関数
 */
export function advanceToPasteJsonStep(
  state: ReferencePriceEstimateFlowState,
  generatedPrompt?: string
): ReferencePriceEstimateFlowState {
  return {
    step: 'paste_json',
    generatedPrompt: generatedPrompt ?? state.generatedPrompt,
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * JSON 貼り付けテキスト更新時の状態遷移純粋関数
 */
export function updateReferencePriceJsonText(
  state: ReferencePriceEstimateFlowState,
  jsonText: string
): ReferencePriceEstimateFlowState {
  return {
    ...state,
    jsonText,
    parseFailure: null,
  };
}

/**
 * 貼り付け済み JSON の検証結果をフロー状態へ反映する純粋関数
 */
export function applyJsonParseResultToFlowState(
  state: ReferencePriceEstimateFlowState,
  options: { todayDate?: string } = {}
): ReferencePriceEstimateFlowState {
  const result = parseAndValidateReferencePriceEstimateJson(state.jsonText, options);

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
 * Step 1（プロンプト確認）へ戻る状態遷移純粋関数（古い JSON・エラー・提案をクリア）
 */
export function returnToPromptStep(
  state: ReferencePriceEstimateFlowState
): ReferencePriceEstimateFlowState {
  return {
    ...state,
    step: 'prompt',
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * Step 3（比較）から Step 2（JSON 貼り付け）へ戻る状態遷移純粋関数
 */
export function returnToPasteJsonStep(
  state: ReferencePriceEstimateFlowState
): ReferencePriceEstimateFlowState {
  return {
    ...state,
    step: 'paste_json',
    parseFailure: null,
  };
}

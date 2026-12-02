import { extractJsonFromText } from './geminiPrompt';

/**
 * 値が非配列のプレーンレコード（JSON オブジェクト）か判定する型ガード
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface GeminiErrorCodeMetadata {
  title: string;
  defaultReason: string;
  hint: string;
}

export interface GeminiEnvelopeFailure<TCode extends string> {
  kind: 'gemini_reported' | 'invalid_json' | 'invalid_schema';
  errorCode?: TCode;
  title: string;
  reasons: string[];
  hint: string;
}

export interface GeminiEnvelopeConfig<TCode extends string> {
  allowedErrorCodes: readonly TCode[];
  fallbackErrorCode: TCode;
  errorMetadata: Record<TCode, GeminiErrorCodeMetadata>;
  parseErrorReasons?: string[];
  parseErrorHint?: string;
  invalidStatusHint?: string;
}

export type GeminiEnvelopeParseResult<TCode extends string> =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; failure: GeminiEnvelopeFailure<TCode> };

const DEFAULT_PARSE_ERROR_REASONS = [
  'JSON 形式が正しくないか、Gemini の出力が途中で切れている可能性があります。',
];
const DEFAULT_PARSE_ERROR_HINT =
  'Gemini の回答全文（```json ... ```）をそのまま貼り付けて再度お試しください。';
const DEFAULT_INVALID_STATUS_HINT =
  '成功時は status: "ok"、取得不可時は status: "error" の JSON を出力させてください。';

/**
 * Gemini 相談モーダル共通の JSON エンベロープ解析（fail-closed）
 * - 空入力チェック → コードブロック抽出 → JSON.parse → 非オブジェクト拒否
 * - status: "error" / errorCode / error 存在時は成功ペイロードが併存しても明示エラー優先
 * - 未対応 status（undefined / "ok" 以外）を拒否
 */
export function parseGeminiResponseEnvelope<TCode extends string>(
  rawInput: unknown,
  config: GeminiEnvelopeConfig<TCode>
): GeminiEnvelopeParseResult<TCode> {
  let parsed: unknown = rawInput;

  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return {
        ok: false,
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
        ok: false,
        failure: {
          kind: 'invalid_json',
          title: 'JSON として読み取れませんでした',
          reasons: config.parseErrorReasons ?? DEFAULT_PARSE_ERROR_REASONS,
          hint: config.parseErrorHint ?? DEFAULT_PARSE_ERROR_HINT,
        },
      };
    }
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      failure: {
        kind: 'invalid_schema',
        title: '取り込みデータの形式が不正です',
        reasons: ['回答は JSON オブジェクト（{ ... }）形式である必要があります。'],
        hint: 'プロンプトで指定した JSON フォーマットの出力を貼り付けてください。',
      },
    };
  }

  // 明示的失敗 JSON の判定（fail-closed: 成功ペイロードが併存してもエラー優先）
  const hasErrorStatus = parsed['status'] === 'error';
  const hasNonEmptyErrorCode =
    typeof parsed['errorCode'] === 'string' && parsed['errorCode'].trim().length > 0;
  const hasNonEmptyError =
    typeof parsed['error'] === 'string' && parsed['error'].trim().length > 0;

  if (hasErrorStatus || hasNonEmptyErrorCode || hasNonEmptyError) {
    const rawCode = parsed['errorCode'];
    let errorCode: TCode = config.fallbackErrorCode;
    if (typeof rawCode === 'string') {
      const upper = rawCode.trim().toUpperCase();
      if ((config.allowedErrorCodes as readonly string[]).includes(upper)) {
        errorCode = upper as TCode;
      }
    }

    const meta = config.errorMetadata[errorCode];
    const reasonCandidates = [parsed['reason'], parsed['message'], parsed['error']]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim());
    const reasons =
      reasonCandidates.length > 0 ? [reasonCandidates[0]!] : [meta.defaultReason];

    return {
      ok: false,
      failure: {
        kind: 'gemini_reported',
        errorCode,
        title: meta.title,
        reasons,
        hint: meta.hint,
      },
    };
  }

  if (
    'status' in parsed &&
    parsed['status'] !== undefined &&
    parsed['status'] !== 'ok'
  ) {
    return {
      ok: false,
      failure: {
        kind: 'invalid_schema',
        title: '回答データのステータスが不正です',
        reasons: [`未対応の status 値です: ${String(parsed['status'])}`],
        hint: config.invalidStatusHint ?? DEFAULT_INVALID_STATUS_HINT,
      },
    };
  }

  return {
    ok: true,
    data: parsed,
  };
}

/**
 * Gemini 3 ステップ相談フロー状態の共通ベース型
 */
export interface GeminiStepFlowBase<TStep1 extends string, TFailure, TProposal> {
  step: TStep1 | 'paste_json' | 'compare';
  generatedPrompt: string;
  jsonText: string;
  parseFailure: TFailure | null;
  proposal: TProposal | null;
}

/**
 * Step 1 → Step 2（JSON 貼り付け）への遷移
 * 古い jsonText・parseFailure・proposal を必ずクリアする
 */
export function advanceStepFlowToPasteJson<
  TStep1 extends string,
  TFailure,
  TProposal,
  TState extends GeminiStepFlowBase<TStep1, TFailure, TProposal>,
>(state: TState, generatedPrompt?: string): TState {
  return {
    ...state,
    step: 'paste_json',
    generatedPrompt: generatedPrompt ?? state.generatedPrompt,
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * Step 2 → Step 1 への戻り遷移
 * 古い jsonText・parseFailure・proposal を必ずクリアする
 */
export function returnStepFlowToFirstStep<
  TStep1 extends string,
  TFailure,
  TProposal,
  TState extends GeminiStepFlowBase<TStep1, TFailure, TProposal>,
>(state: TState, firstStep: TStep1): TState {
  return {
    ...state,
    step: firstStep,
    jsonText: '',
    parseFailure: null,
    proposal: null,
  };
}

/**
 * JSON 入力欄編集時の状態遷移（parseFailure をクリア）
 */
export function updateStepFlowJsonText<
  TStep1 extends string,
  TFailure,
  TProposal,
  TState extends GeminiStepFlowBase<TStep1, TFailure, TProposal>,
>(state: TState, jsonText: string): TState {
  return {
    ...state,
    jsonText,
    parseFailure: null,
  };
}

/**
 * 検証結果をフロー状態へ反映する状態遷移
 * 成功時のみ Step 3（compare）へ進み、失敗時は Step 2 に留める
 */
export function applyStepFlowValidationResult<
  TStep1 extends string,
  TFailure,
  TProposal,
  TState extends GeminiStepFlowBase<TStep1, TFailure, TProposal>,
>(
  state: TState,
  result:
    | { success: true; proposal: TProposal }
    | { success: false; failure: TFailure }
): TState {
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
 * Step 3（比較）→ Step 2（JSON 貼り付け）への戻り遷移（jsonText を保持）
 */
export function returnStepFlowToPasteJson<
  TStep1 extends string,
  TFailure,
  TProposal,
  TState extends GeminiStepFlowBase<TStep1, TFailure, TProposal>,
>(state: TState, options: { clearParseFailure?: boolean } = {}): TState {
  return {
    ...state,
    step: 'paste_json',
    ...(options.clearParseFailure ? { parseFailure: null } : {}),
  };
}

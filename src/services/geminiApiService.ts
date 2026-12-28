/**
 * Gemini REST API クライアント（「食事に合うお酒を相談」専用）
 *
 * 設計方針（DEC-022）:
 * - 本ファイルはリポジトリ内で唯一 generativelanguage.googleapis.com への参照を許可されたモジュール。
 * - API キーは URL クエリ（?key=...）に付与せず、HTTP ヘッダー x-goog-api-key で送信する。
 * - 自動リトライは行わない（無料枠消費の抑止）。
 * - 外部 LLM SDK は使用せず、標準 fetch のみで構成する。
 * - エラーメッセージ出力前に API キー文字列およびキー相当パターンをマスクする。
 */

import {
  GEMINI_MODEL_ID,
  isValidGeminiApiKeyFormat,
  normalizeGeminiApiKey,
} from '../storage/geminiSettingsStorage';

export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
export const GEMINI_API_TIMEOUT_MS = 30_000;
export const GEMINI_CONNECTION_TEST_TIMEOUT_MS = 15_000;
export const MAX_SANITIZED_ERROR_LENGTH = 240;

const GOOGLE_API_KEY_PATTERN = new RegExp(['AI', 'za', '[0-9A-Za-z_-]{10,}'].join(''), 'g');
const QUERY_KEY_PATTERN = /([?&]key=)[^&\s"']+/gi;

export const GEMINI_API_ERROR_CODES = [
  'quota_exceeded',
  'invalid_api_key',
  'model_not_found',
  'timeout',
  'network_error',
  'server_error',
  'request_error',
  'blocked_or_empty',
  'invalid_input',
  'aborted',
] as const;

export type GeminiApiErrorCode = (typeof GEMINI_API_ERROR_CODES)[number];

export interface GeminiApiError {
  code: GeminiApiErrorCode;
  message: string;
  httpStatus?: number;
  retryable: boolean;
  shouldSuggestFallback: boolean;
}

export interface GeminiGenerateParams {
  apiKey: string;
  prompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type GeminiGenerateResult =
  | {
      ok: true;
      text: string;
      modelId: typeof GEMINI_MODEL_ID;
      finishReason?: string;
      truncated: boolean;
    }
  | {
      ok: false;
      error: GeminiApiError;
    };

export interface GeminiConnectionTestParams {
  apiKey: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type GeminiConnectionTestResult =
  | {
      ok: true;
      modelId: typeof GEMINI_MODEL_ID;
      displayName?: string;
    }
  | {
      ok: false;
      error: GeminiApiError;
    };

interface GeminiErrorEnvelope {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      reason?: string;
      [key: string]: unknown;
    }>;
  };
}

interface GeminiGenerateResponseBody {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: unknown;
        thought?: unknown;
      }>;
    };
    finishReason?: unknown;
  }>;
  promptFeedback?: {
    blockReason?: unknown;
  };
}

interface GeminiModelMetadataResponseBody {
  name?: unknown;
  displayName?: unknown;
  supportedGenerationMethods?: unknown;
}

/**
 * 外部エラー文面から API キー文字列・キー相当パターン・改行を無害化する
 */
export function sanitizeGeminiErrorMessage(rawMessage: string, apiKey?: string): string {
  let sanitized = rawMessage;
  if (apiKey && apiKey.length > 0) {
    sanitized = sanitized.split(apiKey).join('[REDACTED]');
  }
  sanitized = sanitized.replace(GOOGLE_API_KEY_PATTERN, '[REDACTED]');
  sanitized = sanitized.replace(QUERY_KEY_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();

  const chars = Array.from(sanitized);
  if (chars.length > MAX_SANITIZED_ERROR_LENGTH) {
    return `${chars.slice(0, MAX_SANITIZED_ERROR_LENGTH - 1).join('')}…`;
  }
  return sanitized;
}

function buildGeminiError(
  code: GeminiApiErrorCode,
  message: string,
  options: { httpStatus?: number; retryable?: boolean; shouldSuggestFallback?: boolean } = {}
): GeminiApiError {
  return {
    code,
    message,
    ...(options.httpStatus !== undefined ? { httpStatus: options.httpStatus } : {}),
    retryable: options.retryable ?? false,
    shouldSuggestFallback: options.shouldSuggestFallback ?? true,
  };
}

function extractErrorEnvelopeDetails(errorBody: unknown): {
  status: string;
  reasons: string[];
  message: string;
} {
  if (typeof errorBody !== 'object' || errorBody === null || Array.isArray(errorBody)) {
    return { status: '', reasons: [], message: '' };
  }
  const envelope = errorBody as GeminiErrorEnvelope;
  const errObj = envelope.error;
  if (!errObj || typeof errObj !== 'object') {
    return { status: '', reasons: [], message: '' };
  }

  const status = typeof errObj.status === 'string' ? errObj.status.toUpperCase() : '';
  const message = typeof errObj.message === 'string' ? errObj.message : '';
  const reasons = Array.isArray(errObj.details)
    ? errObj.details
        .map((d) => (d && typeof d.reason === 'string' ? d.reason.toUpperCase() : ''))
        .filter((r) => r.length > 0)
    : [];

  return { status, reasons, message };
}

/**
 * Gemini REST API の HTTP ステータス・エラー本文を内部エラーコードへ分類する
 */
export function classifyGeminiHttpError(
  httpStatus: number,
  errorBody: unknown,
  apiKey?: string
): GeminiApiError {
  const { status, reasons, message } = extractErrorEnvelopeDetails(errorBody);
  const safeDetail = message ? sanitizeGeminiErrorMessage(message, apiKey) : '';
  const detailSuffix = safeDetail ? `（詳細: ${safeDetail}）` : '';

  if (httpStatus === 429 || status === 'RESOURCE_EXHAUSTED') {
    return buildGeminiError(
      'quota_exceeded',
      'Gemini API の無料枠またはリクエスト上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。',
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }

  const hasInvalidKeyReason =
    reasons.includes('API_KEY_INVALID') ||
    reasons.includes('API_KEY_EXPIRED') ||
    reasons.includes('API_KEY_SERVICE_BLOCKED') ||
    /api key not valid|invalid api key|api key expired/i.test(safeDetail);

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    status === 'PERMISSION_DENIED' ||
    status === 'UNAUTHENTICATED' ||
    (httpStatus === 400 && hasInvalidKeyReason)
  ) {
    return buildGeminiError(
      'invalid_api_key',
      `API キーが無効、期限切れ、または権限が不足しています。設定からキーを確認してください。${detailSuffix}`,
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }

  if (httpStatus === 404 || status === 'NOT_FOUND') {
    return buildGeminiError(
      'model_not_found',
      `モデル（${GEMINI_MODEL_ID}）が見つからないか、現在の API キーでは利用できません。API キーと利用権限を確認するか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }

  if (httpStatus >= 500) {
    return buildGeminiError(
      'server_error',
      `Gemini API 側で一時的な障害が発生しました。しばらく待って再試行するか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
      { httpStatus, retryable: true, shouldSuggestFallback: true }
    );
  }

  return buildGeminiError(
    'request_error',
    `Gemini API リクエストが失敗しました（HTTP ${httpStatus}）。${detailSuffix}`,
    { httpStatus, retryable: false, shouldSuggestFallback: true }
  );
}

function createAbortCoordinator(externalSignal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  wasExternallyAborted: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = false;

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      externallyAborted = true;
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timerId =
    timeoutMs > 0 && !controller.signal.aborted
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    wasExternallyAborted: () => externallyAborted,
    cleanup: () => {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function mapFetchExceptionToError(
  err: unknown,
  coordinator: ReturnType<typeof createAbortCoordinator>,
  apiKey: string
): GeminiApiError {
  if (coordinator.wasExternallyAborted()) {
    return buildGeminiError('aborted', '相談をキャンセルしました。', {
      retryable: false,
      shouldSuggestFallback: false,
    });
  }
  if (coordinator.didTimeout()) {
    return buildGeminiError(
      'timeout',
      'Gemini API の応答がタイムアウトしました。再試行するか、プロンプトコピー方式へ切り替えてください。',
      { retryable: true, shouldSuggestFallback: true }
    );
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeDetail = sanitizeGeminiErrorMessage(rawMessage, apiKey);
  const detailSuffix = safeDetail ? `（詳細: ${safeDetail}）` : '';
  return buildGeminiError(
    'network_error',
    `Gemini API に接続できませんでした。通信環境やオフライン状態を確認してください。${detailSuffix}`,
    { retryable: true, shouldSuggestFallback: true }
  );
}

async function safeParseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function resolveDefaultFetch(): typeof fetch | null {
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

function buildGenerateContentUrl(): string {
  return `${GEMINI_API_BASE_URL}/${encodeURIComponent(GEMINI_MODEL_ID)}:generateContent`;
}

function buildModelMetadataUrl(): string {
  return `${GEMINI_API_BASE_URL}/${encodeURIComponent(GEMINI_MODEL_ID)}`;
}

/**
 * Gemini REST API（generateContent / gemini-helium 固定）で食事ペアリング相談を実行する
 * プロンプト文字列は加工せずそのまま送信する。
 */
export async function generateFoodPairingWithGemini(
  params: GeminiGenerateParams
): Promise<GeminiGenerateResult> {
  const apiKey = normalizeGeminiApiKey(params.apiKey);
  const prompt = params.prompt;

  if (!isValidGeminiApiKeyFormat(apiKey)) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        '有効な Gemini API キーが設定されていません。設定画面から入力してください。',
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }
  if (prompt.trim().length === 0) {
    return {
      ok: false,
      error: buildGeminiError('invalid_input', '送信するプロンプトが空です。', {
        retryable: false,
        shouldSuggestFallback: false,
      }),
    };
  }

  const fetchImpl = params.fetchImpl ?? resolveDefaultFetch();
  if (!fetchImpl) {
    return {
      ok: false,
      error: buildGeminiError(
        'network_error',
        'この環境では通信機能（fetch）を利用できません。',
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }

  const coordinator = createAbortCoordinator(
    params.signal,
    params.timeoutMs ?? GEMINI_API_TIMEOUT_MS
  );

  try {
    const response = await fetchImpl(buildGenerateContentUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
      }),
      signal: coordinator.signal,
    });

    if (!response.ok) {
      const errorBody = await safeParseJson(response);
      return {
        ok: false,
        error: classifyGeminiHttpError(response.status, errorBody, apiKey),
      };
    }

    const data = (await safeParseJson(response)) as GeminiGenerateResponseBody | null;
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        error: buildGeminiError(
          'blocked_or_empty',
          'Gemini API の応答形式を読み取れませんでした。プロンプトコピー方式をお試しください。',
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    const blockReason = data.promptFeedback?.blockReason;
    if (typeof blockReason === 'string' && blockReason.length > 0) {
      return {
        ok: false,
        error: buildGeminiError(
          'blocked_or_empty',
          '安全フィルタ等により応答を生成できませんでした。表現を変えるかプロンプトコピー方式をお試しください。',
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    const firstCandidate = Array.isArray(data.candidates) ? data.candidates[0] : undefined;
    const parts = firstCandidate?.content?.parts;
    const textChunks: string[] = [];

    if (Array.isArray(parts)) {
      for (const part of parts) {
        if (part && part.thought === true) {
          continue;
        }
        if (part && typeof part.text === 'string' && part.text.length > 0) {
          textChunks.push(part.text);
        }
      }
    }

    const combinedText = textChunks.join('').trim();
    if (combinedText.length === 0) {
      return {
        ok: false,
        error: buildGeminiError(
          'blocked_or_empty',
          'Gemini API から有効な応答テキストが得られませんでした。プロンプトコピー方式をお試しください。',
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    const finishReason =
      typeof firstCandidate?.finishReason === 'string' ? firstCandidate.finishReason : undefined;

    return {
      ok: true,
      text: combinedText,
      modelId: GEMINI_MODEL_ID,
      ...(finishReason !== undefined ? { finishReason } : {}),
      truncated: finishReason === 'MAX_TOKENS',
    };
  } catch (err) {
    return {
      ok: false,
      error: mapFetchExceptionToError(err, coordinator, apiKey),
    };
  } finally {
    coordinator.cleanup();
  }
}

/**
 * トークンを消費しない軽量接続確認（GET /v1beta/models/gemini-helium）
 */
export async function testGeminiApiConnection(
  params: GeminiConnectionTestParams
): Promise<GeminiConnectionTestResult> {
  const apiKey = normalizeGeminiApiKey(params.apiKey);

  if (!isValidGeminiApiKeyFormat(apiKey)) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        '有効な Gemini API キーを入力してください。',
        { retryable: false, shouldSuggestFallback: false }
      ),
    };
  }

  const fetchImpl = params.fetchImpl ?? resolveDefaultFetch();
  if (!fetchImpl) {
    return {
      ok: false,
      error: buildGeminiError(
        'network_error',
        'この環境では通信機能（fetch）を利用できません。',
        { retryable: false, shouldSuggestFallback: false }
      ),
    };
  }

  const coordinator = createAbortCoordinator(
    params.signal,
    params.timeoutMs ?? GEMINI_CONNECTION_TEST_TIMEOUT_MS
  );

  try {
    const response = await fetchImpl(buildModelMetadataUrl(), {
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
      },
      signal: coordinator.signal,
    });

    if (!response.ok) {
      const errorBody = await safeParseJson(response);
      return {
        ok: false,
        error: classifyGeminiHttpError(response.status, errorBody, apiKey),
      };
    }

    const data = (await safeParseJson(response)) as GeminiModelMetadataResponseBody | null;
    if (!data || typeof data !== 'object' || !Array.isArray(data.supportedGenerationMethods)) {
      return {
        ok: false,
        error: buildGeminiError(
          'model_not_found',
          `モデル（${GEMINI_MODEL_ID}）の対応機能を確認できませんでした（generateContent 対応を確認できません）。プロンプトコピー方式をご利用ください。`,
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    const supportsGenerateContent = data.supportedGenerationMethods.some(
      (method) => method === 'generateContent'
    );
    if (!supportsGenerateContent) {
      return {
        ok: false,
        error: buildGeminiError(
          'model_not_found',
          `モデル（${GEMINI_MODEL_ID}）はテキスト生成（generateContent）に対応していません。プロンプトコピー方式をご利用ください。`,
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    const displayName =
      typeof data.displayName === 'string' && data.displayName.trim().length > 0
        ? data.displayName.trim()
        : undefined;

    return {
      ok: true,
      modelId: GEMINI_MODEL_ID,
      ...(displayName !== undefined ? { displayName } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: mapFetchExceptionToError(err, coordinator, apiKey),
    };
  } finally {
    coordinator.cleanup();
  }
}

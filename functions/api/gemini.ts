/**
 * Cloudflare Pages Function: GET / POST /api/gemini
 *
 * 設計: docs/gemini-proxy-design.md §2 / §4 / §7
 * - Cloudflare Access JWT（RS256）検証を通過した認証済みリクエストのみ処理（fail-closed）
 * - API キー（SAKE_GEMINI_API_KEY）は Production Secret のみに保持し、Preview 等未設定時は 503 fail-closed
 * - モデルは gemini-helium 固定、tools / generationConfig のクライアント指定は一切受け付けない
 * - 案 B では有効アクションを ['food_pairing'] に限定し、他アクションは 403 action_disabled で拒否
 * - 上流 Gemini REST API への通信は x-goog-api-key ヘッダーのみ・自動リトライなし・キー/入力ログ非出力
 */

import {
  AccessAuthEnv,
  PagesFunction,
  authenticateAccessRequest,
  jsonNoStoreResponse,
} from '../_lib/accessJwt';

export interface GeminiProxyEnv extends AccessAuthEnv {
  SAKE_GEMINI_API_KEY?: string;
  /** 将来 Tier 1（案 C）移行時用の予約環境変数（案 B では未解釈・food_pairing のみ許可） */
  SAKE_GEMINI_ENABLE_GROUNDING?: string;
}

export type GeminiProxyAction =
  | 'food_pairing'
  | 'reference_price'
  | 'bottle_registration';

const ALL_GEMINI_PROXY_ACTIONS: readonly GeminiProxyAction[] = [
  'food_pairing',
  'reference_price',
  'bottle_registration',
];

/** 案 B 時点の許可アクション（将来案 C 移行 PR で明示開放） */
const PLAN_B_ENABLED_ACTIONS: readonly GeminiProxyAction[] = ['food_pairing'];

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_MODEL_ID = 'gemini-helium' as const;
const MAX_FOOD_PAIRING_PROMPT_CHARS = 40_000;
const MAX_TEXT_REQUEST_BODY_BYTES = 256 * 1024;
const FOOD_PAIRING_TIMEOUT_MS = 30_000;
const MAX_SANITIZED_ERROR_LENGTH = 240;

const GOOGLE_API_KEY_PATTERN = new RegExp(['AI', 'za', '[0-9A-Za-z_-]{10,}'].join(''), 'g');
const QUERY_KEY_PATTERN = /([?&]key=)[^&\s"']+/gi;
const DATA_IMAGE_URL_PATTERN = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;

interface GeminiErrorPayload {
  code: string;
  message: string;
  httpStatus?: number;
  retryable: boolean;
  shouldSuggestFallback: boolean;
}

interface GeminiUpstreamErrorEnvelope {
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

interface GeminiUpstreamGenerateResponse {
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

function sanitizeProxyErrorMessage(rawMessage: string, apiKey?: string): string {
  let sanitized = rawMessage;
  if (apiKey && apiKey.length > 0) {
    sanitized = sanitized.split(apiKey).join('[REDACTED]');
  }
  sanitized = sanitized.replace(GOOGLE_API_KEY_PATTERN, '[REDACTED]');
  sanitized = sanitized.replace(QUERY_KEY_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(DATA_IMAGE_URL_PATTERN, '[REDACTED_IMAGE]');
  sanitized = sanitized.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();

  const chars = Array.from(sanitized);
  if (chars.length > MAX_SANITIZED_ERROR_LENGTH) {
    return `${chars.slice(0, MAX_SANITIZED_ERROR_LENGTH - 1).join('')}…`;
  }
  return sanitized;
}

function errorResponse(status: number, payload: GeminiErrorPayload): Response {
  return jsonNoStoreResponse({ ok: false, error: payload }, status);
}

function methodNotAllowedResponse(): Response {
  return jsonNoStoreResponse(
    { ok: false, error: 'Method Not Allowed' },
    405,
    { Allow: 'GET, POST' }
  );
}

function getConfiguredApiKey(env: GeminiProxyEnv): string {
  return env.SAKE_GEMINI_API_KEY ? env.SAKE_GEMINI_API_KEY.trim() : '';
}

function isGeminiProxyAction(value: unknown): value is GeminiProxyAction {
  return (
    typeof value === 'string' &&
    (ALL_GEMINI_PROXY_ACTIONS as readonly string[]).includes(value)
  );
}

function extractUpstreamErrorDetails(errorBody: unknown): {
  status: string;
  reasons: string[];
  message: string;
} {
  if (typeof errorBody !== 'object' || errorBody === null || Array.isArray(errorBody)) {
    return { status: '', reasons: [], message: '' };
  }
  const errObj = (errorBody as GeminiUpstreamErrorEnvelope).error;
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

function classifyUpstreamHttpError(
  httpStatus: number,
  errorBody: unknown,
  apiKey: string
): { responseStatus: number; error: GeminiErrorPayload } {
  const { status, reasons, message } = extractUpstreamErrorDetails(errorBody);
  const safeDetail = message ? sanitizeProxyErrorMessage(message, apiKey) : '';
  const detailSuffix = safeDetail ? `（詳細: ${safeDetail}）` : '';

  if (httpStatus === 429 || status === 'RESOURCE_EXHAUSTED') {
    return {
      responseStatus: 429,
      error: {
        code: 'quota_exceeded',
        message:
          'Gemini API の無料枠またはリクエスト上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。',
        httpStatus,
        retryable: false,
        shouldSuggestFallback: true,
      },
    };
  }

  if (httpStatus === 413 || status === 'PAYLOAD_TOO_LARGE') {
    return {
      responseStatus: 413,
      error: {
        code: 'payload_too_large',
        message: `送信データのサイズが上限を超えました。条件を絞るか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
        httpStatus,
        retryable: false,
        shouldSuggestFallback: true,
      },
    };
  }

  const hasInvalidKeyReason =
    reasons.includes('API_KEY_INVALID') ||
    reasons.includes('API_KEY_EXPIRED') ||
    reasons.includes('API_KEY_SERVICE_BLOCKED') ||
    /api key not valid|invalid api key|api key expired/i.test(safeDetail);

  if (
    hasInvalidKeyReason ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    status === 'PERMISSION_DENIED' ||
    status === 'UNAUTHENTICATED'
  ) {
    return {
      responseStatus: 502,
      error: {
        code: 'invalid_api_key',
        message: `サーバー側の Gemini API キーが無効、期限切れ、または権限不足です。管理設定を確認するか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
        httpStatus,
        retryable: false,
        shouldSuggestFallback: true,
      },
    };
  }

  if (httpStatus === 404 || status === 'NOT_FOUND') {
    return {
      responseStatus: 502,
      error: {
        code: 'model_not_found',
        message: `モデル（${GEMINI_MODEL_ID}）が見つからないか、現在の設定では利用できません。プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
        httpStatus,
        retryable: false,
        shouldSuggestFallback: true,
      },
    };
  }

  if (httpStatus >= 500) {
    return {
      responseStatus: 502,
      error: {
        code: 'server_error',
        message: `Gemini API 側で一時的な障害が発生しました。しばらく待って再試行するか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
        httpStatus,
        retryable: true,
        shouldSuggestFallback: true,
      },
    };
  }

  return {
    responseStatus: 502,
    error: {
      code: 'request_error',
      message: `Gemini API リクエストが失敗しました（HTTP ${httpStatus}）。${detailSuffix}`,
      httpStatus,
      retryable: false,
      shouldSuggestFallback: true,
    },
  };
}

function isSameOriginIfPresent(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) {
    return true;
  }
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

async function safeParseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

type ReadBodyResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'too_large' | 'read_error' };

/**
 * chunked / Content-Length 偽装時でも上限バイト数超過時点で読み込みを中断する
 */
async function readRequestBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<ReadBodyResult> {
  if (!request.body) {
    return { ok: true, text: '' };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // cancel 失敗時はそのまま 413 へ落とす
        }
        return { ok: false, reason: 'too_large' };
      }

      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'read_error' };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: true, text: '' };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder().decode(merged) };
}

/**
 * GET /api/gemini: トークンを消費しないプロキシ稼働確認
 */
export const onRequestGet: PagesFunction<GeminiProxyEnv> = async (context) => {
  const { request, env } = context;

  const auth = await authenticateAccessRequest(request, env, '[gemini-proxy]');
  if (!auth.ok) {
    return auth.response;
  }

  const apiKey = getConfiguredApiKey(env);
  if (!apiKey) {
    return jsonNoStoreResponse(
      {
        ok: false,
        available: false,
        code: 'proxy_unconfigured',
        error: 'Gemini API proxy is not configured on this environment',
      },
      503
    );
  }

  return jsonNoStoreResponse(
    {
      ok: true,
      available: true,
      modelId: GEMINI_MODEL_ID,
      enabledActions: [...PLAN_B_ENABLED_ACTIONS],
    },
    200
  );
};

/**
 * POST /api/gemini: 認証済み Gemini generateContent プロキシ（案 B: food_pairing のみ）
 */
export const onRequestPost: PagesFunction<GeminiProxyEnv> = async (context) => {
  const { request, env } = context;

  // 1. Access JWT fail-closed 認証
  const auth = await authenticateAccessRequest(request, env, '[gemini-proxy]');
  if (!auth.ok) {
    return auth.response;
  }

  // 2. API キー未設定時は 503 fail-closed（Preview 分離保証）
  const apiKey = getConfiguredApiKey(env);
  if (!apiKey) {
    return errorResponse(503, {
      code: 'proxy_unconfigured',
      message:
        'この環境では Gemini API プロキシが未設定です。プロンプトコピー方式をご利用ください。',
      retryable: false,
      shouldSuggestFallback: true,
    });
  }

  // 3. CSRF 緩和: Origin ヘッダー存在時は同一オリジンを強制
  if (!isSameOriginIfPresent(request)) {
    return errorResponse(403, {
      code: 'unauthorized',
      message: '許可されていないオリジンからのリクエストです。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }

  // 4. Content-Type 検証
  const contentType = (request.headers.get('Content-Type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return errorResponse(400, {
      code: 'invalid_input',
      message: 'リクエスト形式は application/json である必要があります。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }

  // 5. リクエストボディサイズ検証（Content-Length + 実バイト長）
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_TEXT_REQUEST_BODY_BYTES) {
      return errorResponse(413, {
        code: 'payload_too_large',
        message: '送信データのサイズが上限を超えました。条件を絞ってお試しください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
  }

  const bodyRead = await readRequestBodyWithLimit(request, MAX_TEXT_REQUEST_BODY_BYTES);
  if (!bodyRead.ok) {
    if (bodyRead.reason === 'too_large') {
      return errorResponse(413, {
        code: 'payload_too_large',
        message: '送信データのサイズが上限を超えました。条件を絞ってお試しください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    return errorResponse(400, {
      code: 'invalid_input',
      message: 'リクエスト本文を読み取れませんでした。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }
  const rawBodyText = bodyRead.text;

  // 6. JSON パース・アクション検証
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBodyText);
  } catch {
    return errorResponse(400, {
      code: 'invalid_input',
      message: 'リクエスト JSON の形式が不正です。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }

  if (typeof parsedBody !== 'object' || parsedBody === null || Array.isArray(parsedBody)) {
    return errorResponse(400, {
      code: 'invalid_input',
      message: 'リクエストは JSON オブジェクト形式である必要があります。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }

  const bodyRecord = parsedBody as Record<string, unknown>;
  const action = bodyRecord['action'];
  if (!isGeminiProxyAction(action)) {
    return errorResponse(400, {
      code: 'invalid_input',
      message: '未対応のアクションが指定されました。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }

  if (!PLAN_B_ENABLED_ACTIONS.includes(action)) {
    return errorResponse(403, {
      code: 'action_disabled',
      message:
        'この機能は現在サーバー側 API プロキシでは無効です。プロンプトコピー方式をご利用ください。',
      retryable: false,
      shouldSuggestFallback: true,
    });
  }

  const prompt = bodyRecord['prompt'];
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    return errorResponse(400, {
      code: 'invalid_input',
      message: '送信するプロンプトが空です。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }
  if (prompt.length > MAX_FOOD_PAIRING_PROMPT_CHARS) {
    return errorResponse(400, {
      code: 'invalid_input',
      message: `送信するプロンプトが長すぎます（上限 ${MAX_FOOD_PAIRING_PROMPT_CHARS.toLocaleString()} 文字）。`,
      retryable: false,
      shouldSuggestFallback: true,
    });
  }

  // 7. 上流 Gemini API 呼び出し（モデル固定・tools 非付与・自動リトライなし）
  const controller = new AbortController();
  let timedOut = false;
  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, FOOD_PAIRING_TIMEOUT_MS);

  try {
    const endpoint = `${GEMINI_API_BASE_URL}/${encodeURIComponent(GEMINI_MODEL_ID)}:generateContent`;
    const upstreamRes = await fetch(endpoint, {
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
      signal: controller.signal,
    });

    if (!upstreamRes.ok) {
      const errorBody = await safeParseJson(upstreamRes);
      const mapped = classifyUpstreamHttpError(upstreamRes.status, errorBody, apiKey);
      return errorResponse(mapped.responseStatus, mapped.error);
    }

    const data = (await safeParseJson(upstreamRes)) as GeminiUpstreamGenerateResponse | null;
    if (!data || typeof data !== 'object') {
      return errorResponse(502, {
        code: 'blocked_or_empty',
        message: 'Gemini API の応答形式を読み取れませんでした。プロンプトコピー方式をお試しください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }

    const blockReason = data.promptFeedback?.blockReason;
    if (typeof blockReason === 'string' && blockReason.length > 0) {
      return errorResponse(502, {
        code: 'blocked_or_empty',
        message:
          '安全フィルタ等により応答を生成できませんでした。表現を変えるかプロンプトコピー方式をお試しください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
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
      return errorResponse(502, {
        code: 'blocked_or_empty',
        message:
          'Gemini API から有効な応答テキストが得られませんでした。プロンプトコピー方式をお試しください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }

    const finishReason =
      typeof firstCandidate?.finishReason === 'string' ? firstCandidate.finishReason : undefined;

    return jsonNoStoreResponse(
      {
        ok: true,
        text: combinedText,
        modelId: GEMINI_MODEL_ID,
        ...(finishReason !== undefined ? { finishReason } : {}),
        truncated: finishReason === 'MAX_TOKENS',
      },
      200
    );
  } catch (err) {
    if (timedOut) {
      return errorResponse(504, {
        code: 'timeout',
        message:
          'Gemini API の応答がタイムアウトしました。再試行するか、プロンプトコピー方式へ切り替えてください。',
        retryable: true,
        shouldSuggestFallback: true,
      });
    }
    const rawMessage = err instanceof Error ? err.message : String(err);
    const safeDetail = sanitizeProxyErrorMessage(rawMessage, apiKey);
    const detailSuffix = safeDetail ? `（詳細: ${safeDetail}）` : '';
    return errorResponse(502, {
      code: 'network_error',
      message: `Gemini API に接続できませんでした。しばらく待って再試行するか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
      retryable: true,
      shouldSuggestFallback: true,
    });
  } finally {
    clearTimeout(timerId);
  }
};

export const onRequestPut: PagesFunction<GeminiProxyEnv> = () => methodNotAllowedResponse();
export const onRequestDelete: PagesFunction<GeminiProxyEnv> = () => methodNotAllowedResponse();
export const onRequestPatch: PagesFunction<GeminiProxyEnv> = () => methodNotAllowedResponse();
export const onRequestHead: PagesFunction<GeminiProxyEnv> = () => methodNotAllowedResponse();
export const onRequestOptions: PagesFunction<GeminiProxyEnv> = () => methodNotAllowedResponse();

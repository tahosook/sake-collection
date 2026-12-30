/**
 * Cloudflare Pages Function: GET / POST /api/gemini
 *
 * 設計: docs/gemini-proxy-design.md / docs/gemini-paid-grounded-api-design.md
 * - Cloudflare Access JWT（RS256）検証を通過した認証済みリクエストのみ処理（fail-closed）
 * - 2 キー物理分離:
 *   - food_pairing: 無料枠キー（SAKE_GEMINI_API_KEY）専用。tools なし・現行動作維持
 *   - reference_price / bottle_registration: 有料 Tier 1 キー（SAKE_GEMINI_PAID_API_KEY）専用。
 *     SAKE_GEMINI_ENABLE_GROUNDING === 'true' かつ無料キーと異なる場合のみ有効、tools: [{ googleSearch: {} }] 固定
 * - 相互フォールバック禁止・Preview 環境は全 Secret 未設定で 503 fail-closed
 * - モデルは gemini-helium 固定、model / tools / generationConfig のクライアント指定は一切受け付けない
 * - 上流 Gemini REST API への通信は x-goog-api-key ヘッダーのみ・自動リトライなし・検索なし黙殺再送禁止
 */

import {
  AccessAuthEnv,
  PagesFunction,
  authenticateAccessRequest,
  jsonNoStoreResponse,
} from '../_lib/accessJwt';

export interface GeminiProxyEnv extends AccessAuthEnv {
  /** 無料枠プロジェクトの API キー（food_pairing 専用） */
  SAKE_GEMINI_API_KEY?: string;
  /** 有料 Tier 1 プロジェクトの API キー（reference_price / bottle_registration 専用） */
  SAKE_GEMINI_PAID_API_KEY?: string;
  /** 有料グラウンディング機能の即時キルスイッチ（"true" のときのみ有効） */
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

const PAID_GROUNDED_ACTIONS: readonly GeminiProxyAction[] = [
  'reference_price',
  'bottle_registration',
];

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_MODEL_ID = 'gemini-helium' as const;
const ACTION_HEADER_NAME = 'X-Sake-Gemini-Action';

const MAX_FOOD_PAIRING_PROMPT_CHARS = 40_000;
const MAX_REFERENCE_PRICE_PROMPT_CHARS = 8_000;
const MAX_BOTTLE_REGISTRATION_PROMPT_CHARS = 12_000;

const MAX_TEXT_REQUEST_BODY_BYTES = 256 * 1024;
const MAX_IMAGE_REQUEST_BODY_BYTES = 10 * 1024 * 1024;

const MAX_SINGLE_REGISTRATION_IMAGES = 3;
const MAX_BATCH_REGISTRATION_IMAGES = 1;
const MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES = 8 * 1024 * 1024;

const FOOD_PAIRING_TIMEOUT_MS = 30_000;
const GROUNDED_TIMEOUT_MS = 60_000;
const BATCH_REGISTRATION_TIMEOUT_MS = 90_000;

const REFERENCE_PRICE_MAX_OUTPUT_TOKENS = 4_096;
const BOTTLE_REGISTRATION_MAX_OUTPUT_TOKENS = 8_192;

const MAX_GROUNDING_SEARCH_QUERIES = 12;
const MAX_GROUNDING_SOURCES = 12;
const MAX_SEARCH_ENTRY_POINT_HTML_LENGTH = 65_536;

const PAID_BURST_WINDOW_MS = 60_000;
const PAID_BURST_MAX_REQUESTS = 6;
const MAX_SANITIZED_ERROR_LENGTH = 240;

const GOOGLE_API_KEY_PATTERN = new RegExp(['AI', 'za', '[0-9A-Za-z_-]{10,}'].join(''), 'g');
const QUERY_KEY_PATTERN = /([?&]key=)[^&\s"']+/gi;
const DATA_IMAGE_URL_PATTERN = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/=]+$/;
const GROUNDING_ERROR_PATTERN =
  /(?:google[\s_-]?search|grounding|search[\s_-]?tool|search[\s_-]?retrieval)/i;

/** 同一 Isolate 内での有料アクション瞬間連打を抑止する補助スライディングウィンドウ */
let paidActionTimestamps: number[] = [];

type AllowedInlineImageMimeType = 'image/jpeg' | 'image/webp';

interface InlineImagePayload {
  mimeType: AllowedInlineImageMimeType;
  data: string;
}

type UpstreamContentPart =
  | { text: string }
  | {
      inlineData: {
        mimeType: AllowedInlineImageMimeType;
        data: string;
      };
    };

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

interface GeminiRawGroundingMetadata {
  webSearchQueries?: unknown;
  groundingChunks?: unknown;
  searchEntryPoint?: {
    renderedContent?: unknown;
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
    groundingMetadata?: unknown;
  }>;
  promptFeedback?: {
    blockReason?: unknown;
  };
}

interface NormalizedGroundingMetadata {
  hasSearchQueries: boolean;
  webSearchQueries: string[];
  sources: Array<{ title: string; uri: string }>;
  hasSearchEntryPoint: boolean;
  searchEntryPointRenderedContent?: string;
}

interface PaidGroundingState {
  flagEnabled: boolean;
  hasPaidKey: boolean;
  sameAsFreeKey: boolean;
  enabled: boolean;
  paidApiKey: string;
}

function sanitizeProxyErrorMessage(
  rawMessage: string,
  secretValues: readonly string[] = []
): string {
  let sanitized = rawMessage;
  for (const secret of secretValues) {
    if (secret && secret.length > 0) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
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

function getConfiguredFreeApiKey(env: GeminiProxyEnv): string {
  return env.SAKE_GEMINI_API_KEY ? env.SAKE_GEMINI_API_KEY.trim() : '';
}

function getConfiguredPaidApiKey(env: GeminiProxyEnv): string {
  return env.SAKE_GEMINI_PAID_API_KEY ? env.SAKE_GEMINI_PAID_API_KEY.trim() : '';
}

function isGroundingFlagEnabled(env: GeminiProxyEnv): boolean {
  return env.SAKE_GEMINI_ENABLE_GROUNDING?.trim() === 'true';
}

function resolvePaidGroundingState(
  env: GeminiProxyEnv,
  freeApiKey: string
): PaidGroundingState {
  const flagEnabled = isGroundingFlagEnabled(env);
  const paidApiKey = getConfiguredPaidApiKey(env);
  const hasPaidKey = paidApiKey.length > 0;
  const sameAsFreeKey =
    hasPaidKey && freeApiKey.length > 0 && paidApiKey === freeApiKey;

  return {
    flagEnabled,
    hasPaidKey,
    sameAsFreeKey,
    enabled: flagEnabled && hasPaidKey && !sameAsFreeKey,
    paidApiKey,
  };
}

function isGeminiProxyAction(value: unknown): value is GeminiProxyAction {
  return (
    typeof value === 'string' &&
    (ALL_GEMINI_PROXY_ACTIONS as readonly string[]).includes(value)
  );
}

function isPaidGroundedAction(action: GeminiProxyAction): boolean {
  return (PAID_GROUNDED_ACTIONS as readonly string[]).includes(action);
}

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isAllowedInlineImageMimeType(value: unknown): value is AllowedInlineImageMimeType {
  return value === 'image/jpeg' || value === 'image/webp';
}

function validateInlineImages(
  rawImages: unknown,
  options: { maxCount: number }
): { ok: true; images: InlineImagePayload[] } | { ok: false; error: GeminiErrorPayload } {
  if (!Array.isArray(rawImages) || rawImages.length === 0) {
    return {
      ok: false,
      error: {
        code: 'invalid_input',
        message: '送信する写真が指定されていません。写真を選択してください。',
        retryable: false,
        shouldSuggestFallback: false,
      },
    };
  }

  if (rawImages.length > options.maxCount) {
    return {
      ok: false,
      error: {
        code: 'invalid_input',
        message: `送信できる写真は最大 ${options.maxCount} 枚までです。`,
        retryable: false,
        shouldSuggestFallback: false,
      },
    };
  }

  const images: InlineImagePayload[] = [];
  let totalBase64Bytes = 0;

  for (const item of rawImages) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return {
        ok: false,
        error: {
          code: 'invalid_input',
          message: '写真データの形式が不正です。',
          retryable: false,
          shouldSuggestFallback: true,
        },
      };
    }
    const record = item as Record<string, unknown>;
    const mimeType = record['mimeType'];
    const data = record['data'];

    if (!isAllowedInlineImageMimeType(mimeType)) {
      return {
        ok: false,
        error: {
          code: 'invalid_input',
          message: '送信できる写真は JPEG または WebP 形式のみです。',
          retryable: false,
          shouldSuggestFallback: true,
        },
      };
    }

    if (
      typeof data !== 'string' ||
      data.length === 0 ||
      data.length % 4 === 1 ||
      !BASE64_PAYLOAD_PATTERN.test(data)
    ) {
      return {
        ok: false,
        error: {
          code: 'invalid_input',
          message: '写真データの Base64 形式が不正です。',
          retryable: false,
          shouldSuggestFallback: true,
        },
      };
    }

    totalBase64Bytes += data.length;
    images.push({ mimeType, data });
  }

  if (totalBase64Bytes > MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES) {
    return {
      ok: false,
      error: {
        code: 'payload_too_large',
        message:
          '送信する写真の合計サイズが上限を超えました。選択枚数を減らすか、プロンプトコピー方式をご利用ください。',
        retryable: false,
        shouldSuggestFallback: true,
      },
    };
  }

  return { ok: true, images };
}

function extractUpstreamGroundingMetadata(rawMetadata: unknown): NormalizedGroundingMetadata {
  const empty: NormalizedGroundingMetadata = {
    hasSearchQueries: false,
    webSearchQueries: [],
    sources: [],
    hasSearchEntryPoint: false,
  };

  if (typeof rawMetadata !== 'object' || rawMetadata === null || Array.isArray(rawMetadata)) {
    return empty;
  }

  const raw = rawMetadata as GeminiRawGroundingMetadata;

  const querySet = new Set<string>();
  const webSearchQueries: string[] = [];
  if (Array.isArray(raw.webSearchQueries)) {
    for (const q of raw.webSearchQueries) {
      if (typeof q !== 'string') continue;
      const trimmed = q.trim();
      if (trimmed.length === 0 || querySet.has(trimmed)) continue;
      querySet.add(trimmed);
      webSearchQueries.push(trimmed);
      if (webSearchQueries.length >= MAX_GROUNDING_SEARCH_QUERIES) break;
    }
  }

  const sourceUriSet = new Set<string>();
  const sources: Array<{ title: string; uri: string }> = [];
  if (Array.isArray(raw.groundingChunks)) {
    for (const chunk of raw.groundingChunks) {
      if (typeof chunk !== 'object' || chunk === null || Array.isArray(chunk)) continue;
      const web = (chunk as { web?: unknown }).web;
      if (typeof web !== 'object' || web === null || Array.isArray(web)) continue;

      const rawUri = (web as { uri?: unknown }).uri;
      if (typeof rawUri !== 'string') continue;
      const uri = rawUri.trim();
      if (!isValidHttpUrl(uri) || sourceUriSet.has(uri)) continue;

      const rawTitle = (web as { title?: unknown }).title;
      let title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
      if (title.length === 0) {
        try {
          title = new URL(uri).hostname;
        } catch {
          title = uri;
        }
      }

      sourceUriSet.add(uri);
      sources.push({ title, uri });
      if (sources.length >= MAX_GROUNDING_SOURCES) break;
    }
  }

  const rawRenderedContent =
    typeof raw.searchEntryPoint === 'object' &&
    raw.searchEntryPoint !== null &&
    !Array.isArray(raw.searchEntryPoint)
      ? raw.searchEntryPoint.renderedContent
      : undefined;

  const hasSearchEntryPoint =
    typeof rawRenderedContent === 'string' && rawRenderedContent.trim().length > 0;
  const searchEntryPointRenderedContent =
    hasSearchEntryPoint && rawRenderedContent.length <= MAX_SEARCH_ENTRY_POINT_HTML_LENGTH
      ? rawRenderedContent
      : undefined;

  return {
    hasSearchQueries: webSearchQueries.length > 0,
    webSearchQueries,
    sources,
    hasSearchEntryPoint,
    ...(searchEntryPointRenderedContent !== undefined
      ? { searchEntryPointRenderedContent }
      : {}),
  };
}

function checkAndRecordPaidBurstLimit(nowMs: number): boolean {
  const cutoff = nowMs - PAID_BURST_WINDOW_MS;
  paidActionTimestamps = paidActionTimestamps.filter((ts) => ts > cutoff);
  if (paidActionTimestamps.length >= PAID_BURST_MAX_REQUESTS) {
    return false;
  }
  paidActionTimestamps.push(nowMs);
  return true;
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
  secrets: readonly string[],
  options: { expectGrounding: boolean }
): { responseStatus: number; error: GeminiErrorPayload } {
  const { status, reasons, message } = extractUpstreamErrorDetails(errorBody);
  const safeDetail = message ? sanitizeProxyErrorMessage(message, secrets) : '';
  const detailSuffix = safeDetail ? `（詳細: ${safeDetail}）` : '';

  if (httpStatus === 429 || status === 'RESOURCE_EXHAUSTED') {
    return {
      responseStatus: 429,
      error: {
        code: 'quota_exceeded',
        message:
          'Gemini API の利用上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。',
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

  if (hasInvalidKeyReason) {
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

  const isGroundingUnavailableStatus =
    httpStatus === 400 ||
    httpStatus === 403 ||
    status === 'PERMISSION_DENIED' ||
    status === 'FAILED_PRECONDITION' ||
    status === 'INVALID_ARGUMENT';
  const mentionsGrounding =
    GROUNDING_ERROR_PATTERN.test(safeDetail) ||
    reasons.some((r) => GROUNDING_ERROR_PATTERN.test(r));

  if (options.expectGrounding && isGroundingUnavailableStatus && mentionsGrounding) {
    return {
      responseStatus: 502,
      error: {
        code: 'grounding_unavailable',
        message: `現在この API 設定では Web 検索グラウンディングを利用できません（検索なしでの自動再送は行いません）。プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
        httpStatus,
        retryable: false,
        shouldSuggestFallback: true,
      },
    };
  }

  if (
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
  | { ok: true; text: string; byteLength: number }
  | { ok: false; reason: 'too_large' | 'read_error' };

/**
 * chunked / Content-Length 偽装時でも上限バイト数超過時点で読み込みを中断する
 */
async function readRequestBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<ReadBodyResult> {
  if (!request.body) {
    return { ok: true, text: '', byteLength: 0 };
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
    return { ok: true, text: '', byteLength: 0 };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder().decode(merged), byteLength: totalBytes };
}

/**
 * GET /api/gemini: トークンを消費しないプロキシ稼働確認（2 系統の状態を返却）
 */
export const onRequestGet: PagesFunction<GeminiProxyEnv> = async (context) => {
  const { request, env } = context;

  const auth = await authenticateAccessRequest(request, env, '[gemini-proxy]');
  if (!auth.ok) {
    return auth.response;
  }

  const freeApiKey = getConfiguredFreeApiKey(env);
  const paid = resolvePaidGroundingState(env, freeApiKey);
  const enabledActions: GeminiProxyAction[] = [];
  if (freeApiKey.length > 0) {
    enabledActions.push('food_pairing');
  }
  if (paid.enabled) {
    enabledActions.push('reference_price', 'bottle_registration');
  }

  if (enabledActions.length === 0) {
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
      enabledActions,
      tiers: {
        freeConfigured: freeApiKey.length > 0,
        paidGroundedEnabled: paid.enabled,
      },
    },
    200
  );
};

/**
 * POST /api/gemini: 認証済み Gemini generateContent プロキシ（無料・有料 2 キー物理分離）
 */
export const onRequestPost: PagesFunction<GeminiProxyEnv> = async (context) => {
  const { request, env } = context;

  // 1. Access JWT fail-closed 認証
  const auth = await authenticateAccessRequest(request, env, '[gemini-proxy]');
  if (!auth.ok) {
    return auth.response;
  }

  const freeApiKey = getConfiguredFreeApiKey(env);
  const paid = resolvePaidGroundingState(env, freeApiKey);
  const configuredSecrets = [freeApiKey, paid.paidApiKey].filter((k) => k.length > 0);

  // 2. 全キー未設定かつ有料フラグも無効時（Preview 等）は本文読込前に 503 fail-closed
  if (freeApiKey.length === 0 && !paid.flagEnabled && !paid.hasPaidKey) {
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

  // 5. アクション別ストリーム読込上限
  // 有料グラウンディング有効かつ X-Sake-Gemini-Action: bottle_registration のときのみ 10 MiB を許可し、
  // テキスト系・未有効時は厳格に 256 KiB で中断する
  const actionHeader = request.headers.get(ACTION_HEADER_NAME)?.trim() ?? '';
  const readLimitBytes =
    paid.enabled && actionHeader === 'bottle_registration'
      ? MAX_IMAGE_REQUEST_BODY_BYTES
      : MAX_TEXT_REQUEST_BODY_BYTES;

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > readLimitBytes) {
      return errorResponse(413, {
        code: 'payload_too_large',
        message: '送信データのサイズが上限を超えました。条件を絞ってお試しください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
  }

  const bodyRead = await readRequestBodyWithLimit(request, readLimitBytes);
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

  // 6. JSON パース・アクション検証
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyRead.text);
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

  // ヘッダー偽装対策: bottle_registration 以外は 256 KiB を超えていたら即 413
  if (action !== 'bottle_registration' && bodyRead.byteLength > MAX_TEXT_REQUEST_BODY_BYTES) {
    return errorResponse(413, {
      code: 'payload_too_large',
      message: '送信データのサイズが上限を超えました。条件を絞ってお試しください。',
      retryable: false,
      shouldSuggestFallback: true,
    });
  }

  // 7. 2 キー分離ルーティング（相互フォールバック絶対禁止）
  const isPaidAction = isPaidGroundedAction(action);
  let activeApiKey: string;

  if (!isPaidAction) {
    if (freeApiKey.length === 0) {
      return errorResponse(503, {
        code: 'proxy_unconfigured',
        message:
          'この環境では食事相談用の無料枠 Gemini API キーが未設定です。プロンプトコピー方式をご利用ください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    activeApiKey = freeApiKey;
  } else {
    if (!paid.flagEnabled) {
      return errorResponse(403, {
        code: 'action_disabled',
        message:
          'Web 検索グラウンディング付きの有料 API 機能は現在無効です。プロンプトコピー方式をご利用ください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    if (!paid.hasPaidKey) {
      return errorResponse(503, {
        code: 'paid_proxy_unconfigured',
        message:
          '有料枠の Gemini API キーが未設定のため利用できません。プロンプトコピー方式をご利用ください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    if (paid.sameAsFreeKey) {
      return errorResponse(503, {
        code: 'paid_proxy_unconfigured',
        message:
          '有料枠キーと無料枠キーに同一のキーが設定されているため安全停止しました。別プロジェクトのキーを設定してください。',
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    activeApiKey = paid.paidApiKey;
  }

  // 8. アクション別入力・画像・タイムアウト・出力トークン検証
  const prompt = bodyRecord['prompt'];
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    return errorResponse(400, {
      code: 'invalid_input',
      message: '送信するプロンプトが空です。',
      retryable: false,
      shouldSuggestFallback: false,
    });
  }

  let upstreamParts: UpstreamContentPart[] = [{ text: prompt }];
  let timeoutMs = FOOD_PAIRING_TIMEOUT_MS;
  let maxOutputTokens: number | undefined;

  if (action === 'food_pairing') {
    if (prompt.length > MAX_FOOD_PAIRING_PROMPT_CHARS) {
      return errorResponse(400, {
        code: 'invalid_input',
        message: `送信するプロンプトが長すぎます（上限 ${MAX_FOOD_PAIRING_PROMPT_CHARS.toLocaleString()} 文字）。`,
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
  } else if (action === 'reference_price') {
    if (prompt.length > MAX_REFERENCE_PRICE_PROMPT_CHARS) {
      return errorResponse(400, {
        code: 'invalid_input',
        message: `送信するプロンプトが長すぎます（上限 ${MAX_REFERENCE_PRICE_PROMPT_CHARS.toLocaleString()} 文字）。`,
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    if (bodyRecord['images'] !== undefined) {
      return errorResponse(400, {
        code: 'invalid_input',
        message: '相場目安再推定では写真を送信できません。',
        retryable: false,
        shouldSuggestFallback: false,
      });
    }
    timeoutMs = GROUNDED_TIMEOUT_MS;
    maxOutputTokens = REFERENCE_PRICE_MAX_OUTPUT_TOKENS;
  } else {
    if (prompt.length > MAX_BOTTLE_REGISTRATION_PROMPT_CHARS) {
      return errorResponse(400, {
        code: 'invalid_input',
        message: `送信するプロンプトが長すぎます（上限 ${MAX_BOTTLE_REGISTRATION_PROMPT_CHARS.toLocaleString()} 文字）。`,
        retryable: false,
        shouldSuggestFallback: true,
      });
    }
    const rawAllowBatch = bodyRecord['allowBatch'];
    if (rawAllowBatch !== undefined && typeof rawAllowBatch !== 'boolean') {
      return errorResponse(400, {
        code: 'invalid_input',
        message: 'allowBatch の形式が不正です。',
        retryable: false,
        shouldSuggestFallback: false,
      });
    }
    const allowBatch = rawAllowBatch === true;
    const maxCount = allowBatch ? MAX_BATCH_REGISTRATION_IMAGES : MAX_SINGLE_REGISTRATION_IMAGES;
    const imageCheck = validateInlineImages(bodyRecord['images'], { maxCount });
    if (!imageCheck.ok) {
      return errorResponse(
        imageCheck.error.code === 'payload_too_large' ? 413 : 400,
        imageCheck.error
      );
    }
    upstreamParts = [
      { text: prompt },
      ...imageCheck.images.map((image) => ({
        inlineData: {
          mimeType: image.mimeType,
          data: image.data,
        },
      })),
    ];
    timeoutMs = allowBatch ? BATCH_REGISTRATION_TIMEOUT_MS : GROUNDED_TIMEOUT_MS;
    maxOutputTokens = BOTTLE_REGISTRATION_MAX_OUTPUT_TOKENS;
  }

  // 9. 有料アクションのみ Isolate 内バースト抑止（補助ガード）
  if (isPaidAction && !checkAndRecordPaidBurstLimit(Date.now())) {
    return errorResponse(429, {
      code: 'quota_exceeded',
      message:
        '短時間に有料 API リクエストが集中したため一時的に制限しました。少し待つか、プロンプトコピー方式をご利用ください。',
      retryable: false,
      shouldSuggestFallback: true,
    });
  }

  // 10. 上流 Gemini API 呼び出し（モデル固定・tools/maxOutputTokens 強制・自動リトライなし）
  const controller = new AbortController();
  let timedOut = false;
  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const upstreamBody: {
    contents: Array<{ role: 'user'; parts: UpstreamContentPart[] }>;
    tools?: Array<{ googleSearch: Record<string, never> }>;
    generationConfig?: { maxOutputTokens: number };
  } = {
    contents: [
      {
        role: 'user',
        parts: upstreamParts,
      },
    ],
  };

  if (isPaidAction) {
    // Search Grounding 有効時は responseMimeType: "application/json" を併用しない
    upstreamBody.tools = [{ googleSearch: {} }];
    if (maxOutputTokens !== undefined) {
      upstreamBody.generationConfig = { maxOutputTokens };
    }
  }

  try {
    const endpoint = `${GEMINI_API_BASE_URL}/${encodeURIComponent(GEMINI_MODEL_ID)}:generateContent`;
    const upstreamRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': activeApiKey,
      },
      body: JSON.stringify(upstreamBody),
      signal: controller.signal,
    });

    if (!upstreamRes.ok) {
      const errorBody = await safeParseJson(upstreamRes);
      const mapped = classifyUpstreamHttpError(
        upstreamRes.status,
        errorBody,
        configuredSecrets,
        { expectGrounding: isPaidAction }
      );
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

    if (isPaidAction) {
      return jsonNoStoreResponse(
        {
          ok: true,
          text: combinedText,
          modelId: GEMINI_MODEL_ID,
          ...(finishReason !== undefined ? { finishReason } : {}),
          truncated: finishReason === 'MAX_TOKENS',
          groundingMetadata: extractUpstreamGroundingMetadata(firstCandidate?.groundingMetadata),
        },
        200
      );
    }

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
    const safeDetail = sanitizeProxyErrorMessage(rawMessage, configuredSecrets);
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

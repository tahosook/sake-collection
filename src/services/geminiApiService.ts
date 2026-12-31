/**
 * Gemini API クライアント（同一オリジン Pages Functions プロキシ `/api/gemini` 経由専用）
 *
 * 設計方針（DEC-024 / docs/gemini-proxy-design.md）:
 * - ブラウザから外部 LLM API へは一切直接通信せず、認証済みプロキシ `/api/gemini` のみを呼び出す。
 * - API キーはクライアントに一切保持・送信しない（Cloudflare Pages Production Secrets のみで管理）。
 * - 案 B 時点のサーバー側有効アクションは `food_pairing` のみ。
 *   登録・相場再推定用の呼び出し関数・inlineData・groundingMetadata 型は将来 Tier 1（案 C）向けに保持する。
 * - 自動リトライは行わない（無料枠消費の抑止）。
 * - エラー文面からキー相当パターン・?key=・画像 Data URL をマスクする。
 */

import { PhotoRecord } from '../types/sake';
import { isValidHttpUrl } from '../domain/validation';
import { GEMINI_MODEL_ID } from '../storage/geminiSettingsStorage';

export const GEMINI_PROXY_PATH = '/api/gemini' as const;
export const GEMINI_ACTION_HEADER_NAME = 'X-Sake-Gemini-Action' as const;
export const GEMINI_API_TIMEOUT_MS = 30_000;
export const GEMINI_GROUNDED_TIMEOUT_MS = 60_000;
export const GEMINI_BATCH_REGISTRATION_TIMEOUT_MS = 90_000;
export const GEMINI_STATUS_TIMEOUT_MS = 10_000;
export const MAX_SANITIZED_ERROR_LENGTH = 240;
export const MAX_PROXY_ERROR_MESSAGE_LENGTH = 720;

export const GEMINI_ALLOWED_INLINE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/webp'] as const;
export type GeminiInlineImageMimeType = (typeof GEMINI_ALLOWED_INLINE_IMAGE_MIME_TYPES)[number];

export const GEMINI_MAX_SINGLE_REGISTRATION_IMAGES = 3;
export const GEMINI_MAX_BATCH_REGISTRATION_IMAGES = 1;
export const GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES = 8 * 1024 * 1024;
export const MAX_GROUNDING_SEARCH_QUERIES = 12;
export const MAX_GROUNDING_SOURCES = 12;
const MAX_SEARCH_ENTRY_POINT_HTML_LENGTH = 65_536;

const GOOGLE_API_KEY_PATTERN = new RegExp(['AI', 'za', '[0-9A-Za-z_-]{10,}'].join(''), 'g');
const QUERY_KEY_PATTERN = /([?&](?:api_)?key=)[^&\s"'<>]+/gi;
const AUTH_HEADER_PATTERN =
  /((?:authorization|x-goog-api-key)\s*[:=]\s*)(?:bearer\s+)?[^\s,;'"<>]+/gi;
const BEARER_TOKEN_PATTERN = /(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT_TOKEN_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const DATA_IMAGE_URL_PATTERN = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PROJECT_NUMBER_PATTERN = /(\bproject_number\s*[:=]\s*)\d+/gi;
const GCP_PROJECT_PATH_PATTERN = /(\bprojects\/)[A-Za-z0-9._-]+/gi;
const GCP_PROJECT_ID_PATTERN = /(\bproject(?:_id|Id)?\s*[:=]\s*["']?)[A-Za-z0-9._-]+/gi;
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/=]+$/;

export const GEMINI_PROXY_ACTIONS = [
  'food_pairing',
  'reference_price',
  'bottle_registration',
] as const;

export type GeminiProxyAction = (typeof GEMINI_PROXY_ACTIONS)[number];

export const GEMINI_API_ERROR_CODES = [
  'quota_exceeded',
  'grounding_unavailable',
  'invalid_api_key',
  'model_not_found',
  'payload_too_large',
  'timeout',
  'network_error',
  'server_error',
  'request_error',
  'blocked_or_empty',
  'invalid_input',
  'proxy_unconfigured',
  'paid_proxy_unconfigured',
  'action_disabled',
  'unauthorized',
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

export interface GeminiInlineImage {
  mimeType: GeminiInlineImageMimeType;
  data: string;
}

export type PhotoToGeminiInlineImageResult =
  | {
      ok: true;
      image: GeminiInlineImage;
      base64Length: number;
    }
  | {
      ok: false;
      error: GeminiApiError;
    };

export interface GeminiGroundingSource {
  title: string;
  uri: string;
}

export interface GeminiGroundingMetadata {
  hasSearchQueries: boolean;
  webSearchQueries: string[];
  sources: GeminiGroundingSource[];
  hasSearchEntryPoint: boolean;
  searchEntryPointRenderedContent?: string;
}

export interface GeminiGenerateParams {
  prompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GeminiReferencePriceParams {
  prompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GeminiBottleRegistrationParams {
  prompt: string;
  images: readonly GeminiInlineImage[];
  allowBatch?: boolean;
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

export type GeminiGroundedGenerateResult =
  | {
      ok: true;
      text: string;
      modelId: typeof GEMINI_MODEL_ID;
      finishReason?: string;
      truncated: boolean;
      groundingMetadata: GeminiGroundingMetadata;
    }
  | {
      ok: false;
      error: GeminiApiError;
    };

export interface GeminiProxyStatusParams {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GeminiProxyTiers {
  freeConfigured: boolean;
  paidGroundedEnabled: boolean;
}

export type GeminiProxyStatusResult =
  | {
      ok: true;
      available: true;
      modelId: typeof GEMINI_MODEL_ID;
      enabledActions: GeminiProxyAction[];
      tiers?: GeminiProxyTiers;
    }
  | {
      ok: false;
      available: false;
      reason: 'unconfigured' | 'unauthorized' | 'not_found' | 'offline' | 'timeout' | 'error';
      httpStatus?: number;
      message: string;
    };

interface ProxyErrorResponseBody {
  ok?: false;
  error?: {
    code?: unknown;
    message?: unknown;
    httpStatus?: unknown;
    retryable?: unknown;
    shouldSuggestFallback?: unknown;
  };
}

interface ProxySuccessResponseBody {
  ok?: true;
  text?: unknown;
  modelId?: unknown;
  finishReason?: unknown;
  truncated?: unknown;
  groundingMetadata?: unknown;
}

interface ProxyStatusResponseBody {
  ok?: unknown;
  available?: unknown;
  modelId?: unknown;
  enabledActions?: unknown;
  tiers?: {
    freeConfigured?: unknown;
    paidGroundedEnabled?: unknown;
  };
  code?: unknown;
  error?: unknown;
}

interface GeminiRawGroundingMetadata {
  webSearchQueries?: unknown;
  groundingChunks?: unknown;
  sources?: unknown;
  searchEntryPoint?: {
    renderedContent?: unknown;
  };
  searchEntryPointRenderedContent?: unknown;
}

/**
 * 外部エラー文面からキー相当パターン・?key=・画像 Data URL・改行を無害化する
 */
export function sanitizeGeminiErrorMessage(
  rawMessage: string,
  maxLength: number = MAX_SANITIZED_ERROR_LENGTH
): string {
  let sanitized = rawMessage;
  sanitized = sanitized.replace(GOOGLE_API_KEY_PATTERN, '[REDACTED]');
  sanitized = sanitized.replace(QUERY_KEY_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(AUTH_HEADER_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(BEARER_TOKEN_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(JWT_TOKEN_PATTERN, '[REDACTED_JWT]');
  sanitized = sanitized.replace(DATA_IMAGE_URL_PATTERN, '[REDACTED_IMAGE]');
  sanitized = sanitized.replace(EMAIL_PATTERN, '[REDACTED_EMAIL]');
  sanitized = sanitized.replace(PROJECT_NUMBER_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(GCP_PROJECT_PATH_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(GCP_PROJECT_ID_PATTERN, '$1[REDACTED]');
  sanitized = sanitized.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();

  const chars = Array.from(sanitized);
  if (chars.length > maxLength) {
    return `${chars.slice(0, maxLength - 1).join('')}…`;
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

function isGeminiApiErrorCode(value: unknown): value is GeminiApiErrorCode {
  return (
    typeof value === 'string' &&
    (GEMINI_API_ERROR_CODES as readonly string[]).includes(value)
  );
}

function isGeminiProxyAction(value: unknown): value is GeminiProxyAction {
  return (
    typeof value === 'string' &&
    (GEMINI_PROXY_ACTIONS as readonly string[]).includes(value)
  );
}

function isAllowedInlineImageMimeType(value: unknown): value is GeminiInlineImageMimeType {
  return value === 'image/jpeg' || value === 'image/webp';
}

/**
 * PhotoRecord（EXIF 除去済み JPEG / WebP）を Gemini inlineData 送信形式へ変換する純粋関数
 * エラーメッセージに Data URL / Base64 本体は一切含めない。
 */
export function photoRecordToGeminiInlineImage(
  photo: Pick<PhotoRecord, 'mimeType' | 'dataUrl'>
): PhotoToGeminiInlineImageResult {
  if (!isAllowedInlineImageMimeType(photo.mimeType)) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        '送信できる写真は JPEG または WebP 形式のみです。',
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }

  const expectedPrefix = `data:${photo.mimeType};base64,`;
  if (typeof photo.dataUrl !== 'string' || !photo.dataUrl.startsWith(expectedPrefix)) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        '写真データの形式が不正なため送信できませんでした。写真を選び直すか、プロンプトコピー方式をご利用ください。',
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }

  const base64Data = photo.dataUrl.slice(expectedPrefix.length);
  if (
    base64Data.length === 0 ||
    base64Data.length % 4 === 1 ||
    !BASE64_PAYLOAD_PATTERN.test(base64Data)
  ) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        '写真データの Base64 形式が不正なため送信できませんでした。',
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }

  return {
    ok: true,
    image: {
      mimeType: photo.mimeType,
      data: base64Data,
    },
    base64Length: base64Data.length,
  };
}

/**
 * inlineData 送信前の画像配列（枚数・MIME・Base64・合計サイズ）を検証する
 */
export function validateAndPrepareInlineImages(
  images: readonly GeminiInlineImage[],
  options: { maxCount: number; maxTotalBase64Bytes?: number }
):
  | { ok: true; images: GeminiInlineImage[]; totalBase64Bytes: number }
  | { ok: false; error: GeminiApiError } {
  const maxTotalBytes = options.maxTotalBase64Bytes ?? GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES;

  if (!Array.isArray(images) || images.length === 0) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        '送信する写真が選択されていません。写真を追加・選択してください。',
        { retryable: false, shouldSuggestFallback: false }
      ),
    };
  }

  if (images.length > options.maxCount) {
    return {
      ok: false,
      error: buildGeminiError(
        'invalid_input',
        `送信できる写真は最大 ${options.maxCount} 枚までです。枚数を減らして再度お試しください。`,
        { retryable: false, shouldSuggestFallback: false }
      ),
    };
  }

  let totalBase64Bytes = 0;
  const prepared: GeminiInlineImage[] = [];

  for (const img of images) {
    if (!img || !isAllowedInlineImageMimeType(img.mimeType)) {
      return {
        ok: false,
        error: buildGeminiError(
          'invalid_input',
          '送信できる写真は JPEG または WebP 形式のみです。',
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    if (
      typeof img.data !== 'string' ||
      img.data.length === 0 ||
      img.data.length % 4 === 1 ||
      !BASE64_PAYLOAD_PATTERN.test(img.data)
    ) {
      return {
        ok: false,
        error: buildGeminiError(
          'invalid_input',
          '送信する写真データの形式が不正です。写真を選び直すか、プロンプトコピー方式をご利用ください。',
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    totalBase64Bytes += img.data.length;
    prepared.push({ mimeType: img.mimeType, data: img.data });
  }

  if (totalBase64Bytes > maxTotalBytes) {
    return {
      ok: false,
      error: buildGeminiError(
        'payload_too_large',
        '送信する写真の合計サイズが上限を超えました。選択枚数を減らす（正面ラベル 1 枚のみ等）か、プロンプトコピー方式へ切り替えてください。',
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }

  return { ok: true, images: prepared, totalBase64Bytes };
}

/**
 * 応答 groundingMetadata から検証済みの表示用メタデータを抽出する
 * - 永続保存せず画面メモリ上の一時表示専用として扱う。
 * - URL は isValidHttpUrl で http/https のみに限定し、重複を除去する。
 */
export function extractGeminiGroundingMetadata(rawMetadata: unknown): GeminiGroundingMetadata {
  const empty: GeminiGroundingMetadata = {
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
  const sources: GeminiGroundingSource[] = [];
  const pushSource = (rawUri: unknown, rawTitle: unknown) => {
    if (sources.length >= MAX_GROUNDING_SOURCES) return;
    if (typeof rawUri !== 'string') return;
    const uri = rawUri.trim();
    if (!isValidHttpUrl(uri) || sourceUriSet.has(uri)) return;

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
  };

  if (Array.isArray(raw.sources)) {
    for (const src of raw.sources) {
      if (typeof src !== 'object' || src === null || Array.isArray(src)) continue;
      const record = src as { uri?: unknown; title?: unknown };
      pushSource(record.uri, record.title);
      if (sources.length >= MAX_GROUNDING_SOURCES) break;
    }
  }

  if (Array.isArray(raw.groundingChunks)) {
    for (const chunk of raw.groundingChunks) {
      if (sources.length >= MAX_GROUNDING_SOURCES) break;
      if (typeof chunk !== 'object' || chunk === null || Array.isArray(chunk)) continue;
      const web = (chunk as { web?: unknown }).web;
      if (typeof web !== 'object' || web === null || Array.isArray(web)) continue;
      const record = web as { uri?: unknown; title?: unknown };
      pushSource(record.uri, record.title);
    }
  }

  const rawRenderedContent =
    typeof raw.searchEntryPointRenderedContent === 'string'
      ? raw.searchEntryPointRenderedContent
      : typeof raw.searchEntryPoint === 'object' &&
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

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function mapProxyHttpError(httpStatus: number, body: unknown): GeminiApiError {
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    const errObj = (body as ProxyErrorResponseBody).error;
    if (errObj && typeof errObj === 'object' && isGeminiApiErrorCode(errObj.code)) {
      const message =
        typeof errObj.message === 'string' && errObj.message.trim().length > 0
          ? sanitizeGeminiErrorMessage(errObj.message, MAX_PROXY_ERROR_MESSAGE_LENGTH)
          : `Gemini API プロキシでエラーが発生しました（HTTP ${httpStatus}）。`;
      return buildGeminiError(errObj.code, message, {
        httpStatus:
          typeof errObj.httpStatus === 'number' && Number.isFinite(errObj.httpStatus)
            ? errObj.httpStatus
            : httpStatus,
        retryable: typeof errObj.retryable === 'boolean' ? errObj.retryable : false,
        shouldSuggestFallback:
          typeof errObj.shouldSuggestFallback === 'boolean' ? errObj.shouldSuggestFallback : true,
      });
    }
  }

  if (httpStatus === 429) {
    return buildGeminiError(
      'quota_exceeded',
      'Gemini API の無料枠またはリクエスト上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。',
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }
  if (httpStatus === 413) {
    return buildGeminiError(
      'payload_too_large',
      '送信データのサイズが上限を超えました。条件を絞るか、プロンプトコピー方式へ切り替えてください。',
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }
  if (httpStatus === 503 || httpStatus === 404) {
    return buildGeminiError(
      'proxy_unconfigured',
      'この環境では Gemini API プロキシを利用できません。プロンプトコピー方式をご利用ください。',
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return buildGeminiError(
      'unauthorized',
      '認証を確認できないため Gemini API プロキシを利用できません。ページを再読み込みするか、プロンプトコピー方式をご利用ください。',
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }
  if (httpStatus === 504) {
    return buildGeminiError(
      'timeout',
      'Gemini API の応答がタイムアウトしました。再試行するか、プロンプトコピー方式へ切り替えてください。',
      { httpStatus, retryable: true, shouldSuggestFallback: true }
    );
  }
  if (httpStatus >= 500) {
    return buildGeminiError(
      'server_error',
      'Gemini API サーバー側で一時的な障害が発生しました。しばらく待って再試行するか、プロンプトコピー方式へ切り替えてください。',
      { httpStatus, retryable: true, shouldSuggestFallback: true }
    );
  }
  return buildGeminiError(
    'request_error',
    `Gemini API プロキシへのリクエストが失敗しました（HTTP ${httpStatus}）。`,
    { httpStatus, retryable: false, shouldSuggestFallback: true }
  );
}

function mapFetchExceptionToError(
  err: unknown,
  coordinator: ReturnType<typeof createAbortCoordinator>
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
  const safeDetail = sanitizeGeminiErrorMessage(rawMessage);
  const detailSuffix = safeDetail ? `（詳細: ${safeDetail}）` : '';
  return buildGeminiError(
    'network_error',
    `Gemini API プロキシに接続できませんでした。通信環境やオフライン状態を確認してください。${detailSuffix}`,
    { retryable: true, shouldSuggestFallback: true }
  );
}

/**
 * トークンを消費しない軽量プロキシ稼働確認（GET /api/gemini）
 */
export async function fetchGeminiProxyStatus(
  params: GeminiProxyStatusParams = {}
): Promise<GeminiProxyStatusResult> {
  if (!params.fetchImpl && isBrowserOffline()) {
    return {
      ok: false,
      available: false,
      reason: 'offline',
      message: 'オフラインのためアプリ内相談は利用できません。プロンプトコピー方式をご利用ください。',
    };
  }

  const fetchImpl = params.fetchImpl ?? resolveDefaultFetch();
  if (!fetchImpl) {
    return {
      ok: false,
      available: false,
      reason: 'error',
      message: 'この環境では通信機能（fetch）を利用できません。',
    };
  }

  const coordinator = createAbortCoordinator(
    params.signal,
    params.timeoutMs ?? GEMINI_STATUS_TIMEOUT_MS
  );

  try {
    const response = await fetchImpl(GEMINI_PROXY_PATH, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      signal: coordinator.signal,
    });

    if (response.status === 503) {
      return {
        ok: false,
        available: false,
        reason: 'unconfigured',
        httpStatus: 503,
        message:
          'この環境では Gemini API プロキシが未設定です（Preview 環境等）。プロンプトコピー方式をご利用ください。',
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        available: false,
        reason: 'unauthorized',
        httpStatus: response.status,
        message:
          '認証状態を確認できないためアプリ内相談を利用できません。プロンプトコピー方式をご利用ください。',
      };
    }

    if (response.status === 404) {
      return {
        ok: false,
        available: false,
        reason: 'not_found',
        httpStatus: 404,
        message:
          'この環境では /api/gemini プロキシが利用できません（ローカル開発等）。プロンプトコピー方式をご利用ください。',
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        available: false,
        reason: 'error',
        httpStatus: response.status,
        message: `プロキシ状態の取得に失敗しました（HTTP ${response.status}）。`,
      };
    }

    const data = (await safeParseJson(response)) as ProxyStatusResponseBody | null;
    if (!data || typeof data !== 'object' || data.ok !== true || data.available !== true) {
      // SPA フォールバック（HTML を 200 で返す環境等）を安全に not_found として扱う
      return {
        ok: false,
        available: false,
        reason: 'not_found',
        httpStatus: response.status,
        message:
          'この環境では /api/gemini プロキシが利用できません。プロンプトコピー方式をご利用ください。',
      };
    }

    const enabledActions = Array.isArray(data.enabledActions)
      ? data.enabledActions.filter(isGeminiProxyAction)
      : [];
    const tiers =
      data.tiers &&
      typeof data.tiers === 'object' &&
      typeof data.tiers.freeConfigured === 'boolean' &&
      typeof data.tiers.paidGroundedEnabled === 'boolean'
        ? {
            freeConfigured: data.tiers.freeConfigured,
            paidGroundedEnabled: data.tiers.paidGroundedEnabled,
          }
        : undefined;

    return {
      ok: true,
      available: true,
      modelId: GEMINI_MODEL_ID,
      enabledActions,
      ...(tiers !== undefined ? { tiers } : {}),
    };
  } catch (err) {
    if (coordinator.wasExternallyAborted()) {
      return {
        ok: false,
        available: false,
        reason: 'error',
        message: '状態確認をキャンセルしました。',
      };
    }
    if (coordinator.didTimeout()) {
      return {
        ok: false,
        available: false,
        reason: 'timeout',
        message: 'プロキシ状態の取得がタイムアウトしました。プロンプトコピー方式をご利用ください。',
      };
    }
    const detail = sanitizeGeminiErrorMessage(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      available: false,
      reason: 'error',
      message: detail
        ? `プロキシへ接続できませんでした（詳細: ${detail}）。`
        : 'プロキシへ接続できませんでした。',
    };
  } finally {
    coordinator.cleanup();
  }
}

interface InternalProxyPostParams {
  action: GeminiProxyAction;
  prompt: string;
  images?: GeminiInlineImage[];
  allowBatch?: boolean;
  signal?: AbortSignal;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

type InternalProxyPostResult =
  | {
      ok: true;
      text: string;
      modelId: typeof GEMINI_MODEL_ID;
      finishReason?: string;
      truncated: boolean;
      groundingMetadata: GeminiGroundingMetadata;
    }
  | {
      ok: false;
      error: GeminiApiError;
    };

async function executeGeminiProxyPost(
  params: InternalProxyPostParams
): Promise<InternalProxyPostResult> {
  if (!params.fetchImpl && isBrowserOffline()) {
    return {
      ok: false,
      error: buildGeminiError(
        'network_error',
        'オフラインのためアプリ内相談は利用できません。プロンプトコピー方式をご利用ください。',
        { retryable: true, shouldSuggestFallback: true }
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
        { retryable: false, shouldSuggestFallback: true }
      ),
    };
  }

  const coordinator = createAbortCoordinator(params.signal, params.timeoutMs);

  const payload: Record<string, unknown> = {
    action: params.action,
    prompt: params.prompt,
  };
  if (params.images !== undefined) {
    payload['images'] = params.images;
  }
  if (params.allowBatch !== undefined) {
    payload['allowBatch'] = params.allowBatch;
  }

  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (params.action === 'bottle_registration') {
    requestHeaders[GEMINI_ACTION_HEADER_NAME] = 'bottle_registration';
  }

  try {
    const response = await fetchImpl(GEMINI_PROXY_PATH, {
      method: 'POST',
      headers: requestHeaders,
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(payload),
      signal: coordinator.signal,
    });

    if (!response.ok) {
      const errorBody = await safeParseJson(response);
      return {
        ok: false,
        error: mapProxyHttpError(response.status, errorBody),
      };
    }

    const data = (await safeParseJson(response)) as ProxySuccessResponseBody | null;
    if (!data || typeof data !== 'object' || data.ok !== true || typeof data.text !== 'string') {
      return {
        ok: false,
        error: buildGeminiError(
          'blocked_or_empty',
          'Gemini API プロキシの応答形式を読み取れませんでした。プロンプトコピー方式をお試しください。',
          { retryable: false, shouldSuggestFallback: true }
        ),
      };
    }

    const combinedText = data.text.trim();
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
      typeof data.finishReason === 'string' ? data.finishReason : undefined;
    const groundingMetadata = extractGeminiGroundingMetadata(data.groundingMetadata);

    return {
      ok: true,
      text: combinedText,
      modelId: GEMINI_MODEL_ID,
      ...(finishReason !== undefined ? { finishReason } : {}),
      truncated: data.truncated === true || finishReason === 'MAX_TOKENS',
      groundingMetadata,
    };
  } catch (err) {
    return {
      ok: false,
      error: mapFetchExceptionToError(err, coordinator),
    };
  } finally {
    coordinator.cleanup();
  }
}

/**
 * `/api/gemini` プロキシ（gemini-helium 固定）で食事ペアリング相談を実行する
 * プロンプト文字列は加工せずそのまま送信する。
 */
export async function generateFoodPairingWithGemini(
  params: GeminiGenerateParams
): Promise<GeminiGenerateResult> {
  if (params.prompt.trim().length === 0) {
    return {
      ok: false,
      error: buildGeminiError('invalid_input', '送信するプロンプトが空です。', {
        retryable: false,
        shouldSuggestFallback: false,
      }),
    };
  }

  const res = await executeGeminiProxyPost({
    action: 'food_pairing',
    prompt: params.prompt,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? GEMINI_API_TIMEOUT_MS,
    fetchImpl: params.fetchImpl,
  });

  if (!res.ok) {
    return res;
  }

  return {
    ok: true,
    text: res.text,
    modelId: res.modelId,
    ...(res.finishReason !== undefined ? { finishReason: res.finishReason } : {}),
    truncated: res.truncated,
  };
}

/**
 * 将来 Tier 1（案 C）向け予約: `/api/gemini` 経由で相場目安再推定を実行する
 * 案 B ではサーバー側許可リストで 403 action_disabled が返り、UI からも未接続。
 */
export async function generateReferencePriceEstimateWithGemini(
  params: GeminiReferencePriceParams
): Promise<GeminiGroundedGenerateResult> {
  if (params.prompt.trim().length === 0) {
    return {
      ok: false,
      error: buildGeminiError('invalid_input', '送信するプロンプトが空です。', {
        retryable: false,
        shouldSuggestFallback: false,
      }),
    };
  }

  return executeGeminiProxyPost({
    action: 'reference_price',
    prompt: params.prompt,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? GEMINI_GROUNDED_TIMEOUT_MS,
    fetchImpl: params.fetchImpl,
  });
}

/**
 * 将来 Tier 1（案 C）向け予約: `/api/gemini` 経由でボトル登録（単体 / 複数本一括）解析を実行する
 * 案 B ではサーバー側許可リストで 403 action_disabled が返り、UI からも未接続。
 */
export async function generateBottleRegistrationWithGemini(
  params: GeminiBottleRegistrationParams
): Promise<GeminiGroundedGenerateResult> {
  if (params.prompt.trim().length === 0) {
    return {
      ok: false,
      error: buildGeminiError('invalid_input', '送信するプロンプトが空です。', {
        retryable: false,
        shouldSuggestFallback: false,
      }),
    };
  }

  const allowBatch = params.allowBatch ?? false;
  const maxCount = allowBatch
    ? GEMINI_MAX_BATCH_REGISTRATION_IMAGES
    : GEMINI_MAX_SINGLE_REGISTRATION_IMAGES;

  const imageCheck = validateAndPrepareInlineImages(params.images, { maxCount });
  if (!imageCheck.ok) {
    return imageCheck;
  }

  const defaultTimeout = allowBatch
    ? GEMINI_BATCH_REGISTRATION_TIMEOUT_MS
    : GEMINI_GROUNDED_TIMEOUT_MS;

  return executeGeminiProxyPost({
    action: 'bottle_registration',
    prompt: params.prompt,
    images: imageCheck.images,
    allowBatch,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? defaultTimeout,
    fetchImpl: params.fetchImpl,
  });
}

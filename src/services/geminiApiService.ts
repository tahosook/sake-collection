/**
 * Gemini REST API クライアント（限定許可機能専用）
 *
 * 設計方針（DEC-022 / DEC-023）:
 * - 本ファイルはリポジトリ内で唯一 generativelanguage.googleapis.com への参照を許可されたモジュール。
 * - 許可対象は「食事に合うお酒を相談」「ボトル登録・一括取り込み（写真付き・Web 検索）」「相場目安の再推定（Web 検索）」の 3 機能のみ。
 * - API キーは URL クエリ（?key=...）に付与せず、HTTP ヘッダー x-goog-api-key で送信する。
 * - 自動リトライは行わない（無料枠消費の抑止・検索なし黙殺フォールバック禁止）。
 * - 外部 LLM SDK は使用せず、標準 fetch のみで構成する。
 * - エラーメッセージ出力前に API キー文字列・キー相当パターン・画像 Data URL をマスクする。
 */

import { PhotoRecord } from '../types/sake';
import { isValidHttpUrl } from '../domain/validation';
import {
  GEMINI_MODEL_ID,
  isValidGeminiApiKeyFormat,
  normalizeGeminiApiKey,
} from '../storage/geminiSettingsStorage';

export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
export const GEMINI_API_TIMEOUT_MS = 30_000;
export const GEMINI_GROUNDED_TIMEOUT_MS = 60_000;
export const GEMINI_BATCH_REGISTRATION_TIMEOUT_MS = 90_000;
export const GEMINI_CONNECTION_TEST_TIMEOUT_MS = 15_000;
export const MAX_SANITIZED_ERROR_LENGTH = 240;

export const GEMINI_ALLOWED_INLINE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/webp'] as const;
export type GeminiInlineImageMimeType = (typeof GEMINI_ALLOWED_INLINE_IMAGE_MIME_TYPES)[number];

export const GEMINI_MAX_SINGLE_REGISTRATION_IMAGES = 3;
export const GEMINI_MAX_BATCH_REGISTRATION_IMAGES = 1;
export const GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES = 8 * 1024 * 1024;
export const MAX_GROUNDING_SEARCH_QUERIES = 12;
export const MAX_GROUNDING_SOURCES = 12;
const MAX_SEARCH_ENTRY_POINT_HTML_LENGTH = 65_536;

const GOOGLE_API_KEY_PATTERN = new RegExp(['AI', 'za', '[0-9A-Za-z_-]{10,}'].join(''), 'g');
const QUERY_KEY_PATTERN = /([?&]key=)[^&\s"']+/gi;
const DATA_IMAGE_URL_PATTERN = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/=]+$/;
const GROUNDING_ERROR_PATTERN =
  /(?:google[\s_-]?search|grounding|search[\s_-]?tool|search[\s_-]?retrieval)/i;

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
  apiKey: string;
  prompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GeminiReferencePriceParams {
  apiKey: string;
  prompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GeminiBottleRegistrationParams {
  apiKey: string;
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
    groundingMetadata?: unknown;
  }>;
  promptFeedback?: {
    blockReason?: unknown;
  };
}

type GeminiRequestPart =
  | { text: string }
  | {
      inlineData: {
        mimeType: GeminiInlineImageMimeType;
        data: string;
      };
    };

interface GeminiRawGroundingMetadata {
  webSearchQueries?: unknown;
  groundingChunks?: unknown;
  searchEntryPoint?: {
    renderedContent?: unknown;
  };
}

interface GeminiModelMetadataResponseBody {
  name?: unknown;
  displayName?: unknown;
  supportedGenerationMethods?: unknown;
}

/**
 * 外部エラー文面から API キー文字列・キー相当パターン・画像 Data URL・改行を無害化する
 */
export function sanitizeGeminiErrorMessage(rawMessage: string, apiKey?: string): string {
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
 * 応答 candidate.groundingMetadata から検証済みの表示用メタデータを抽出する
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

/**
 * Gemini REST API の HTTP ステータス・エラー本文を内部エラーコードへ分類する
 */
export function classifyGeminiHttpError(
  httpStatus: number,
  errorBody: unknown,
  apiKey?: string,
  options: { expectGrounding?: boolean } = {}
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

  if (httpStatus === 413 || status === 'PAYLOAD_TOO_LARGE') {
    return buildGeminiError(
      'payload_too_large',
      `送信データのサイズが上限を超えました。選択する写真の枚数を減らすか、プロンプトコピー方式へ切り替えてください。${detailSuffix}`,
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }

  const hasInvalidKeyReason =
    reasons.includes('API_KEY_INVALID') ||
    reasons.includes('API_KEY_EXPIRED') ||
    reasons.includes('API_KEY_SERVICE_BLOCKED') ||
    /api key not valid|invalid api key|api key expired/i.test(safeDetail);

  if (hasInvalidKeyReason) {
    return buildGeminiError(
      'invalid_api_key',
      `API キーが無効、期限切れ、または権限が不足しています。設定からキーを確認してください。${detailSuffix}`,
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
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
    return buildGeminiError(
      'grounding_unavailable',
      `この API キー・プランでは Web 検索グラウンディングを利用できません（検索なしでの自動再送は行いません）。外部 Gemini のプロンプトコピー方式へ切り替えてください。${detailSuffix}`,
      { httpStatus, retryable: false, shouldSuggestFallback: true }
    );
  }

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    status === 'PERMISSION_DENIED' ||
    status === 'UNAUTHENTICATED'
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

interface InternalGenerateContentParams {
  apiKey: string;
  parts: GeminiRequestPart[];
  enableGoogleSearch: boolean;
  signal?: AbortSignal;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

type InternalGenerateContentResult =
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

async function executeGeminiGenerateContent(
  params: InternalGenerateContentParams
): Promise<InternalGenerateContentResult> {
  const apiKey = normalizeGeminiApiKey(params.apiKey);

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

  const requestBody: {
    contents: Array<{ role: 'user'; parts: GeminiRequestPart[] }>;
    tools?: Array<{ googleSearch: Record<string, never> }>;
  } = {
    contents: [
      {
        role: 'user',
        parts: params.parts,
      },
    ],
  };

  // Search Grounding 有効時は responseMimeType: "application/json" を併用しない
  if (params.enableGoogleSearch) {
    requestBody.tools = [{ googleSearch: {} }];
  }

  try {
    const response = await fetchImpl(buildGenerateContentUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(requestBody),
      signal: coordinator.signal,
    });

    if (!response.ok) {
      const errorBody = await safeParseJson(response);
      return {
        ok: false,
        error: classifyGeminiHttpError(response.status, errorBody, apiKey, {
          expectGrounding: params.enableGoogleSearch,
        }),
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
    const groundingMetadata = extractGeminiGroundingMetadata(firstCandidate?.groundingMetadata);

    return {
      ok: true,
      text: combinedText,
      modelId: GEMINI_MODEL_ID,
      ...(finishReason !== undefined ? { finishReason } : {}),
      truncated: finishReason === 'MAX_TOKENS',
      groundingMetadata,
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
 * Gemini REST API（generateContent / gemini-helium 固定）で食事ペアリング相談を実行する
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

  const res = await executeGeminiGenerateContent({
    apiKey: params.apiKey,
    parts: [{ text: params.prompt }],
    enableGoogleSearch: false,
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
 * Gemini REST API（gemini-helium 固定 + Google Search Grounding）で相場目安再推定を実行する
 * プロンプト文字列は加工せずそのまま送信し、検索なしでの自動再送は行わない。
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

  return executeGeminiGenerateContent({
    apiKey: params.apiKey,
    parts: [{ text: params.prompt }],
    enableGoogleSearch: true,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? GEMINI_GROUNDED_TIMEOUT_MS,
    fetchImpl: params.fetchImpl,
  });
}

/**
 * Gemini REST API（gemini-helium 固定 + inlineData 写真 + Google Search Grounding）で
 * ボトル登録（単体 / 複数本一括）解析を実行する
 * - 単体モード: 1〜3 枚、既定タイムアウト 60 秒
 * - 複数本一括モード: cropBox 整合のため 1 枚固定、既定タイムアウト 90 秒
 * - プロンプト文字列は加工せずそのまま送信し、検索なしでの自動再送は行わない。
 */
export async function generateBottleRegistrationWithGemini(
  params: GeminiBottleRegistrationParams
): Promise<GeminiGroundedGenerateResult> {
  const apiKey = normalizeGeminiApiKey(params.apiKey);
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

  const parts: GeminiRequestPart[] = [
    { text: params.prompt },
    ...imageCheck.images.map((image) => ({
      inlineData: {
        mimeType: image.mimeType,
        data: image.data,
      },
    })),
  ];

  const defaultTimeout = allowBatch
    ? GEMINI_BATCH_REGISTRATION_TIMEOUT_MS
    : GEMINI_GROUNDED_TIMEOUT_MS;

  return executeGeminiGenerateContent({
    apiKey,
    parts,
    enableGoogleSearch: true,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? defaultTimeout,
    fetchImpl: params.fetchImpl,
  });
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

/**
 * Gemini API 設定の端末ローカル保存層（localStorage 専用）
 *
 * 設計方針（DEC-022）:
 * - IndexedDB（sake-collection-db）とは物理的に分離し、バックアップ（JSON）・
 *   クラウド同期・サンプルデータ投入・DB 初期化（clearDatabase）の対象外とする。
 * - ビルド時の環境変数埋め込みは行わず、端末ごとの入力値のみを保持する。
 * - 利用モデルは Helium（gemini-helium）固定とし、モデル選択・カスタム入力は持たない。
 */

export const GEMINI_API_SETTINGS_STORAGE_KEY = 'sake-collection:gemini-api-settings:v1';
export const GEMINI_API_SETTINGS_SCHEMA_VERSION = 1 as const;

export const GEMINI_MODEL_ID = 'gemini-helium' as const;
export const GEMINI_MODEL_LABEL = 'Gemini Helium' as const;

/**
 * 検索グラウンディング必須機能（登録・相場再推定）の API UI 有効化フラグ
 *
 * 実キー確認にて gemini-helium の無料枠では Google Search グラウンディングが利用不可のため、
 * 既定値は false（コピー方式固定・API ボタン非表示）とする。
 * API 基盤コードは保持しており、将来 Tier 1 キー等で利用可能になった際に true へ切り替えられる。
 */
export const ENABLE_GROUNDED_GEMINI_API_UI: boolean = false;

export const PAIRING_CONSULT_MODES = ['api', 'prompt_copy'] as const;
export type PairingConsultMode = (typeof PAIRING_CONSULT_MODES)[number];
export const GEMINI_CONSULT_MODES = PAIRING_CONSULT_MODES;
export type GeminiConsultMode = PairingConsultMode;

export const MAX_GEMINI_API_KEY_LENGTH = 256;

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface GeminiApiSettings {
  schemaVersion: typeof GEMINI_API_SETTINGS_SCHEMA_VERSION;
  apiKey: string;
  preferredMode: PairingConsultMode | null;
  updatedAt: string;
}

export interface GeminiApiSettingsInput {
  apiKey: string;
  preferredMode?: PairingConsultMode | null;
}

export type SaveGeminiApiSettingsResult =
  | { ok: true; settings: GeminiApiSettings }
  | {
      ok: false;
      reason: 'invalid_api_key' | 'storage_unavailable' | 'write_failed';
      error: string;
    };

function containsWhitespaceOrControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(value);
}

function getDefaultLocalStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isPairingConsultMode(value: unknown): value is PairingConsultMode {
  return value === 'api' || value === 'prompt_copy';
}

export function normalizeGeminiApiKey(raw: string): string {
  return raw.trim();
}

export function isValidGeminiApiKeyFormat(raw: string): boolean {
  const normalized = normalizeGeminiApiKey(raw);
  if (normalized.length === 0 || normalized.length > MAX_GEMINI_API_KEY_LENGTH) {
    return false;
  }
  return !containsWhitespaceOrControlChar(normalized);
}

export function hasConfiguredGeminiApiKey(settings: GeminiApiSettings | null): boolean {
  return settings !== null && isValidGeminiApiKeyFormat(settings.apiKey);
}

/**
 * 相談モーダル起動時の初期方式を決定する
 * - API キー未設定時は常に既存の 'prompt_copy'
 * - API キー設定時は保存済み preferredMode、未設定なら 'api'
 */
export function resolveInitialPairingConsultMode(
  settings: GeminiApiSettings | null
): PairingConsultMode {
  if (!hasConfiguredGeminiApiKey(settings)) {
    return 'prompt_copy';
  }
  return settings?.preferredMode ?? 'api';
}

export const resolveInitialGeminiConsultMode = resolveInitialPairingConsultMode;

function parseStoredGeminiApiSettings(raw: string | null): GeminiApiSettings | null {
  if (!raw) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  if (record['schemaVersion'] !== GEMINI_API_SETTINGS_SCHEMA_VERSION) {
    return null;
  }

  const rawApiKey = record['apiKey'];
  const rawPreferredMode = record['preferredMode'];
  const rawUpdatedAt = record['updatedAt'];

  if (typeof rawApiKey !== 'string' || !isValidGeminiApiKeyFormat(rawApiKey)) {
    return null;
  }

  const preferredMode: PairingConsultMode | null = isPairingConsultMode(rawPreferredMode)
    ? rawPreferredMode
    : null;
  const updatedAt =
    typeof rawUpdatedAt === 'string' && rawUpdatedAt.length > 0 ? rawUpdatedAt : '';

  return {
    schemaVersion: GEMINI_API_SETTINGS_SCHEMA_VERSION,
    apiKey: normalizeGeminiApiKey(rawApiKey),
    preferredMode,
    updatedAt,
  };
}

/**
 * localStorage から Gemini API 設定を読み込む（未設定・破損・利用不可時は null）
 */
export function loadGeminiApiSettings(
  storage: StorageLike | null = getDefaultLocalStorage()
): GeminiApiSettings | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(GEMINI_API_SETTINGS_STORAGE_KEY);
    return parseStoredGeminiApiSettings(raw);
  } catch {
    return null;
  }
}

/**
 * Gemini API 設定を検証して localStorage に保存する
 */
export function saveGeminiApiSettings(
  input: GeminiApiSettingsInput,
  options: { storage?: StorageLike | null; nowIso?: string } = {}
): SaveGeminiApiSettingsResult {
  const apiKey = normalizeGeminiApiKey(input.apiKey);
  if (!isValidGeminiApiKeyFormat(apiKey)) {
    return {
      ok: false,
      reason: 'invalid_api_key',
      error: '有効な Gemini API キーを入力してください（空白・改行は含められません）。',
    };
  }

  const storage = options.storage === undefined ? getDefaultLocalStorage() : options.storage;
  if (!storage) {
    return {
      ok: false,
      reason: 'storage_unavailable',
      error: 'この環境ではブラウザのローカル保存領域（localStorage）を利用できません。',
    };
  }

  const existing = loadGeminiApiSettings(storage);
  const preferredMode: PairingConsultMode | null =
    input.preferredMode !== undefined
      ? input.preferredMode
      : existing?.preferredMode ?? null;

  const settings: GeminiApiSettings = {
    schemaVersion: GEMINI_API_SETTINGS_SCHEMA_VERSION,
    apiKey,
    preferredMode,
    updatedAt: options.nowIso ?? new Date().toISOString(),
  };

  try {
    storage.setItem(GEMINI_API_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    return { ok: true, settings };
  } catch {
    return {
      ok: false,
      reason: 'write_failed',
      error: 'Gemini API 設定の保存に失敗しました（ブラウザの容量・保存設定をご確認ください）。',
    };
  }
}

/**
 * 既存設定が保存されている場合のみ、優先相談方式（api / prompt_copy）を更新する
 */
export function updateGeminiPreferredMode(
  mode: PairingConsultMode,
  options: { storage?: StorageLike | null; nowIso?: string } = {}
): GeminiApiSettings | null {
  const storage = options.storage === undefined ? getDefaultLocalStorage() : options.storage;
  if (!storage) {
    return null;
  }
  const existing = loadGeminiApiSettings(storage);
  if (!existing) {
    return null;
  }
  const updated: GeminiApiSettings = {
    ...existing,
    preferredMode: mode,
    updatedAt: options.nowIso ?? new Date().toISOString(),
  };
  try {
    storage.setItem(GEMINI_API_SETTINGS_STORAGE_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return null;
  }
}

/**
 * localStorage から Gemini API 設定を完全削除する
 */
export function clearGeminiApiSettings(
  storage: StorageLike | null = getDefaultLocalStorage()
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.removeItem(GEMINI_API_SETTINGS_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Gemini API 設定の端末ローカル保存層（localStorage 専用）
 *
 * 設計方針（DEC-022）:
 * - IndexedDB（sake-collection-db）とは物理的に分離し、バックアップ（JSON）・
 *   クラウド同期・サンプルデータ投入・DB 初期化（clearDatabase）の対象外とする。
 * - ビルド時の環境変数埋め込みは行わず、端末ごとの入力値のみを保持する。
 */

export const GEMINI_API_SETTINGS_STORAGE_KEY = 'sake-collection:gemini-api-settings:v1';
export const GEMINI_API_SETTINGS_SCHEMA_VERSION = 1 as const;

export const PAIRING_CONSULT_MODES = ['api', 'prompt_copy'] as const;
export type PairingConsultMode = (typeof PAIRING_CONSULT_MODES)[number];

export interface GeminiModelPreset {
  id: string;
  label: string;
  description: string;
  tier: 'recommended' | 'pro' | 'lite';
}

/**
 * モデル選択プリセット（既定は無料枠で使える上位バランスモデル）
 * 相談は頻度が低く回答品質が重要なため、上位モデル寄りを既定値とする。
 */
export const GEMINI_MODEL_PRESETS: readonly GeminiModelPreset[] = [
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash（既定・推奨）',
    description: '無料枠で利用できる現行の上位バランスモデル。相談品質と安定性を両立します。',
    tier: 'recommended',
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro Preview（最高品質・有料枠向け）',
    description: '高度な推論重視の上位モデル。無料枠では制限または利用不可の場合があります。',
    tier: 'pro',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite（軽量・節約向け）',
    description: '速度と無料枠消費の少なさを重視した軽量モデル。',
    tier: 'lite',
  },
] as const;

export const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.8-flash';
export const MAX_GEMINI_API_KEY_LENGTH = 256;
export const MAX_GEMINI_MODEL_ID_LENGTH = 128;

const GEMINI_MODEL_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/;
function containsWhitespaceOrControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(value);
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface GeminiApiSettings {
  schemaVersion: typeof GEMINI_API_SETTINGS_SCHEMA_VERSION;
  apiKey: string;
  modelId: string;
  preferredMode: PairingConsultMode | null;
  updatedAt: string;
}

export interface GeminiApiSettingsInput {
  apiKey: string;
  modelId: string;
  preferredMode?: PairingConsultMode | null;
}

export type SaveGeminiApiSettingsResult =
  | { ok: true; settings: GeminiApiSettings }
  | { ok: false; reason: 'invalid_api_key' | 'invalid_model_id' | 'storage_unavailable' | 'write_failed'; error: string };

function getDefaultLocalStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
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

export function normalizeGeminiModelId(raw: string): string {
  return raw.trim();
}

export function isPresetGeminiModelId(modelId: string): boolean {
  return GEMINI_MODEL_PRESETS.some((preset) => preset.id === modelId);
}

export function isValidGeminiApiKeyFormat(raw: string): boolean {
  const normalized = normalizeGeminiApiKey(raw);
  if (normalized.length === 0 || normalized.length > MAX_GEMINI_API_KEY_LENGTH) {
    return false;
  }
  return !containsWhitespaceOrControlChar(normalized);
}

export function isValidGeminiModelId(raw: string): boolean {
  const normalized = normalizeGeminiModelId(raw);
  if (normalized.length === 0 || normalized.length > MAX_GEMINI_MODEL_ID_LENGTH) {
    return false;
  }
  return GEMINI_MODEL_ID_REGEX.test(normalized);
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
  const rawModelId = record['modelId'];
  const rawPreferredMode = record['preferredMode'];
  const rawUpdatedAt = record['updatedAt'];

  if (typeof rawApiKey !== 'string' || !isValidGeminiApiKeyFormat(rawApiKey)) {
    return null;
  }
  if (typeof rawModelId !== 'string' || !isValidGeminiModelId(rawModelId)) {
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
    modelId: normalizeGeminiModelId(rawModelId),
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

  const modelId = normalizeGeminiModelId(input.modelId);
  if (!isValidGeminiModelId(modelId)) {
    return {
      ok: false,
      reason: 'invalid_model_id',
      error:
        'モデル ID の形式が正しくありません（英数字で始まり、英数字・ハイフン・ドット・アンダースコアのみ）。',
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
    modelId,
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

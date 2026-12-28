/**
 * Gemini API UI 設定の端末ローカル保存層（localStorage 専用・非秘匿設定のみ）
 *
 * 設計方針（DEC-024 / docs/gemini-proxy-design.md §5）:
 * - API キーのブラウザ保存（BYOK）は廃止済み。API キーは Cloudflare Pages Production Secrets のみで管理する。
 * - 旧キー（sake-collection:gemini-api-settings:v1）が端末に残留している場合は自動削除する。
 * - 本モジュールが保持するのは優先相談方式（preferredMode: 'api' | 'prompt_copy'）のみで、
 *   API キー等の秘匿情報は構造上保存できない。
 * - IndexedDB（sake-collection-db）とは物理分離し、バックアップ・クラウド同期・DB 初期化の対象外とする。
 */

export const LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY = 'sake-collection:gemini-api-settings:v1';
export const GEMINI_UI_PREFS_STORAGE_KEY = 'sake-collection:gemini-ui-prefs:v1';
export const GEMINI_UI_PREFS_SCHEMA_VERSION = 1 as const;

export const GEMINI_MODEL_ID = 'gemini-helium' as const;
export const GEMINI_MODEL_LABEL = 'Gemini Helium' as const;

/**
 * 検索グラウンディング必須機能（登録・相場再推定）の API UI 有効化フラグ
 *
 * 案 B 時点では false（コピー方式固定・サーバー側も food_pairing のみ許可）。
 * 将来 Tier 1（案 C）移行時にサーバー側 SAKE_GEMINI_ENABLE_GROUNDING と併せて切り替える。
 */
export const ENABLE_GROUNDED_GEMINI_API_UI: boolean = false;

export const PAIRING_CONSULT_MODES = ['api', 'prompt_copy'] as const;
export type PairingConsultMode = (typeof PAIRING_CONSULT_MODES)[number];
export const GEMINI_CONSULT_MODES = PAIRING_CONSULT_MODES;
export type GeminiConsultMode = PairingConsultMode;

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface GeminiUiPrefs {
  schemaVersion: typeof GEMINI_UI_PREFS_SCHEMA_VERSION;
  preferredMode: PairingConsultMode;
  updatedAt: string;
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

/**
 * 旧 BYOK 方式で localStorage に残留している API キー設定を削除するマイグレーション
 */
export function purgeLegacyGeminiApiKeyStorage(
  storage: StorageLike | null = getDefaultLocalStorage()
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.removeItem(LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * 相談モーダル起動時の初期方式を決定する
 * - プロキシ利用不可（Preview 未設定・未認証・ローカル・オフライン等）時は常に 'prompt_copy'
 * - プロキシ利用可能時は保存済み preferredMode、未設定なら 'api'
 */
export function resolveInitialPairingConsultMode(
  proxyAvailable: boolean,
  prefs: GeminiUiPrefs | null
): PairingConsultMode {
  if (!proxyAvailable) {
    return 'prompt_copy';
  }
  return prefs?.preferredMode ?? 'api';
}

export const resolveInitialGeminiConsultMode = resolveInitialPairingConsultMode;

function parseStoredGeminiUiPrefs(raw: string | null): GeminiUiPrefs | null {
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
  if (record['schemaVersion'] !== GEMINI_UI_PREFS_SCHEMA_VERSION) {
    return null;
  }

  const rawPreferredMode = record['preferredMode'];
  if (!isPairingConsultMode(rawPreferredMode)) {
    return null;
  }

  const rawUpdatedAt = record['updatedAt'];
  const updatedAt =
    typeof rawUpdatedAt === 'string' && rawUpdatedAt.length > 0 ? rawUpdatedAt : '';

  return {
    schemaVersion: GEMINI_UI_PREFS_SCHEMA_VERSION,
    preferredMode: rawPreferredMode,
    updatedAt,
  };
}

/**
 * localStorage から非秘匿 UI 設定を読み込む（読込時に旧 BYOK キーも自動削除）
 */
export function loadGeminiUiPrefs(
  storage: StorageLike | null = getDefaultLocalStorage()
): GeminiUiPrefs | null {
  if (!storage) {
    return null;
  }
  purgeLegacyGeminiApiKeyStorage(storage);
  try {
    const raw = storage.getItem(GEMINI_UI_PREFS_STORAGE_KEY);
    return parseStoredGeminiUiPrefs(raw);
  } catch {
    return null;
  }
}

/**
 * 優先相談方式（'api' | 'prompt_copy'）のみを localStorage に保存する
 */
export function saveGeminiPreferredMode(
  mode: PairingConsultMode,
  options: { storage?: StorageLike | null; nowIso?: string } = {}
): GeminiUiPrefs | null {
  const storage = options.storage === undefined ? getDefaultLocalStorage() : options.storage;
  if (!storage) {
    return null;
  }
  purgeLegacyGeminiApiKeyStorage(storage);

  const prefs: GeminiUiPrefs = {
    schemaVersion: GEMINI_UI_PREFS_SCHEMA_VERSION,
    preferredMode: mode,
    updatedAt: options.nowIso ?? new Date().toISOString(),
  };

  try {
    storage.setItem(GEMINI_UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    return prefs;
  } catch {
    return null;
  }
}

/**
 * localStorage から非秘匿 UI 設定を削除する
 */
export function clearGeminiUiPrefs(
  storage: StorageLike | null = getDefaultLocalStorage()
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.removeItem(GEMINI_UI_PREFS_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

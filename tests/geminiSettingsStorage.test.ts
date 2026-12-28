import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  GEMINI_CONSULT_MODES,
  GEMINI_MODEL_ID,
  GEMINI_MODEL_LABEL,
  GEMINI_UI_PREFS_STORAGE_KEY,
  LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY,
  StorageLike,
  clearGeminiUiPrefs,
  loadGeminiUiPrefs,
  purgeLegacyGeminiApiKeyStorage,
  resolveInitialGeminiConsultMode,
  resolveInitialPairingConsultMode,
  saveGeminiPreferredMode,
} from '../src/storage/geminiSettingsStorage';
import {
  clearDatabase,
  closeDb,
  exportBackupBlob,
  exportBackupData,
  saveBottle,
} from '../src/storage/db';
import { createNewBottle } from '../src/domain/bottleUtils';
import { getDb } from '../src/storage/dbConnection';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

const LEGACY_DUMMY_API_KEY = 'test-legacy-dummy-key-0001';

describe('geminiSettingsStorage（BYOK 廃止・旧キー自動消去・非秘匿 UI 設定）', () => {
  beforeEach(async () => {
    closeDb();
    await clearDatabase();
  });

  it('モデル定数が gemini-helium 固定であり、共通エイリアスが一致すること', () => {
    expect(GEMINI_MODEL_ID).toBe('gemini-helium');
    expect(GEMINI_MODEL_LABEL).toBe('Gemini Helium');
    expect(GEMINI_CONSULT_MODES).toEqual(['api', 'prompt_copy']);
    expect(resolveInitialGeminiConsultMode).toBe(resolveInitialPairingConsultMode);
  });

  it('旧 BYOK localStorage キーが purgeLegacyGeminiApiKeyStorage および読込時に自動削除されること', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        apiKey: LEGACY_DUMMY_API_KEY,
        preferredMode: 'api',
        updatedAt: '2026-12-28T09:00:00.000Z',
      })
    );

    expect(purgeLegacyGeminiApiKeyStorage(storage)).toBe(true);
    expect(storage.store.has(LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY)).toBe(false);

    // 再度残留していても loadGeminiUiPrefs 時に自動削除される
    storage.setItem(LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY, LEGACY_DUMMY_API_KEY);
    expect(loadGeminiUiPrefs(storage)).toBeNull();
    expect(storage.store.has(LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY)).toBe(false);
  });

  it('優先方式の保存・読込・削除と初期方式解決（proxyAvailable 依存）が機能すること', () => {
    const storage = createMemoryStorage();
    expect(resolveInitialPairingConsultMode(false, null)).toBe('prompt_copy');
    expect(resolveInitialPairingConsultMode(true, null)).toBe('api');

    const saved = saveGeminiPreferredMode('prompt_copy', {
      storage,
      nowIso: '2026-12-28T10:00:00.000Z',
    });
    expect(saved).toEqual({
      schemaVersion: 1,
      preferredMode: 'prompt_copy',
      updatedAt: '2026-12-28T10:00:00.000Z',
    });

    const loaded = loadGeminiUiPrefs(storage);
    expect(loaded).toEqual(saved);
    expect(resolveInitialPairingConsultMode(true, loaded)).toBe('prompt_copy');
    expect(resolveInitialPairingConsultMode(false, loaded)).toBe('prompt_copy');

    expect(clearGeminiUiPrefs(storage)).toBe(true);
    expect(loadGeminiUiPrefs(storage)).toBeNull();
  });

  it('apiKey 等の未知フィールドが混入していても返却オブジェクトへ一切引き継がないこと', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      GEMINI_UI_PREFS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        preferredMode: 'api',
        apiKey: LEGACY_DUMMY_API_KEY,
        updatedAt: '2026-12-28T10:00:00.000Z',
      })
    );

    const loaded = loadGeminiUiPrefs(storage);
    expect(loaded).toEqual({
      schemaVersion: 1,
      preferredMode: 'api',
      updatedAt: '2026-12-28T10:00:00.000Z',
    });
    expect(JSON.stringify(loaded)).not.toContain(LEGACY_DUMMY_API_KEY);
    expect(JSON.stringify(loaded)).not.toContain('apiKey');
  });

  it('破損 JSON・旧スキーマ・storage 例外に対して例外を投げず安全にフォールバックすること', () => {
    const storage = createMemoryStorage();
    storage.setItem(GEMINI_UI_PREFS_STORAGE_KEY, '{broken');
    expect(loadGeminiUiPrefs(storage)).toBeNull();

    storage.setItem(
      GEMINI_UI_PREFS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 2, preferredMode: 'api' })
    );
    expect(loadGeminiUiPrefs(storage)).toBeNull();

    storage.setItem(
      GEMINI_UI_PREFS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 1, preferredMode: 'invalid' })
    );
    expect(loadGeminiUiPrefs(storage)).toBeNull();

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(purgeLegacyGeminiApiKeyStorage(throwingStorage)).toBe(false);
    expect(loadGeminiUiPrefs(throwingStorage)).toBeNull();
    expect(saveGeminiPreferredMode('api', { storage: throwingStorage })).toBeNull();
    expect(clearGeminiUiPrefs(throwingStorage)).toBe(false);
    expect(saveGeminiPreferredMode('api', { storage: null })).toBeNull();
  });

  it('UI 設定を保存しても IndexedDB・バックアップ JSON・Blob に一切混入せず、DB 初期化とも独立すること', async () => {
    const storage = createMemoryStorage();
    saveGeminiPreferredMode('api', { storage });

    const bottle = createNewBottle(
      { name: '分離検証用銘酒', category: '日本酒', status: 'opened', openedDate: '2026-12-01' },
      { id: '11111111-1111-4111-8111-111111111111', nowIso: '2026-12-01T00:00:00.000Z' }
    );
    await saveBottle(bottle);

    const backup = await exportBackupData('2026-12-28T10:00:00.000Z');
    const backupJson = JSON.stringify(backup);
    expect(backupJson).not.toContain(GEMINI_UI_PREFS_STORAGE_KEY);
    expect(backupJson).not.toContain(LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY);

    const backupBlobRes = await exportBackupBlob('2026-12-28T10:00:00.000Z');
    const backupBlobText = await backupBlobRes.blob.text();
    expect(backupBlobText).not.toContain(GEMINI_UI_PREFS_STORAGE_KEY);
    expect(backupBlobText).not.toContain(LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY);

    const db = await getDb();
    const metaKeys = await db.getAllKeys('meta');
    expect(JSON.stringify(metaKeys)).not.toContain('gemini');

    await clearDatabase();
    expect(loadGeminiUiPrefs(storage)?.preferredMode).toBe('api');
  });
});

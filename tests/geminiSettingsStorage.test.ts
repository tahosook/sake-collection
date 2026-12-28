import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_GEMINI_MODEL_ID,
  GEMINI_API_SETTINGS_STORAGE_KEY,
  GEMINI_MODEL_PRESETS,
  StorageLike,
  clearGeminiApiSettings,
  hasConfiguredGeminiApiKey,
  isPresetGeminiModelId,
  isValidGeminiApiKeyFormat,
  isValidGeminiModelId,
  loadGeminiApiSettings,
  resolveInitialPairingConsultMode,
  saveGeminiApiSettings,
  updateGeminiPreferredMode,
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

const TEST_DUMMY_API_KEY = 'test-dummy-key-placeholder-0001';

describe('geminiSettingsStorage（localStorage 分離保管）', () => {
  beforeEach(async () => {
    closeDb();
    await clearDatabase();
  });

  it('プリセットが上位モデルのみで構成され、既定モデル・カスタム判定が正しく動くこと', () => {
    expect(DEFAULT_GEMINI_MODEL_ID).toBe('gemini-3.8-flash');
    expect(isPresetGeminiModelId(DEFAULT_GEMINI_MODEL_ID)).toBe(true);
    expect(GEMINI_MODEL_PRESETS.some((p) => p.tier === 'pro')).toBe(true);
    expect(GEMINI_MODEL_PRESETS.every((p) => p.tier === 'recommended' || p.tier === 'pro')).toBe(
      true
    );
    expect(GEMINI_MODEL_PRESETS.some((p) => p.id.includes('lite'))).toBe(false);
    expect(isPresetGeminiModelId('custom-gemini-model-v9')).toBe(false);
  });

  it('API キーとモデル ID のバリデーションが機能し、URL 混入や空白を拒否すること', () => {
    expect(isValidGeminiApiKeyFormat(TEST_DUMMY_API_KEY)).toBe(true);
    expect(isValidGeminiApiKeyFormat(`  ${TEST_DUMMY_API_KEY}  `)).toBe(true);
    expect(isValidGeminiApiKeyFormat('')).toBe(false);
    expect(isValidGeminiApiKeyFormat('has space')).toBe(false);
    expect(isValidGeminiApiKeyFormat('has\nnewline')).toBe(false);

    expect(isValidGeminiModelId('gemini-3.8-flash')).toBe(true);
    expect(isValidGeminiModelId('gemini-3.1-pro-preview')).toBe(true);
    expect(isValidGeminiModelId('custom_model.v1-rc1')).toBe(true);
    expect(isValidGeminiModelId('')).toBe(false);
    expect(isValidGeminiModelId('../other')).toBe(false);
    expect(isValidGeminiModelId('gemini-3.8-flash?key=abc')).toBe(false);
    expect(isValidGeminiModelId('model/sub')).toBe(false);
  });

  it('保存・読み込み・優先方式更新・削除が一貫して動作すること', () => {
    const storage = createMemoryStorage();
    expect(loadGeminiApiSettings(storage)).toBeNull();
    expect(hasConfiguredGeminiApiKey(null)).toBe(false);
    expect(resolveInitialPairingConsultMode(null)).toBe('prompt_copy');

    const saveRes = saveGeminiApiSettings(
      { apiKey: `  ${TEST_DUMMY_API_KEY}  `, modelId: ' gemini-3.1-pro-preview ' },
      { storage, nowIso: '2026-12-28T09:00:00.000Z' }
    );
    expect(saveRes.ok).toBe(true);
    if (!saveRes.ok) return;

    expect(saveRes.settings).toEqual({
      schemaVersion: 1,
      apiKey: TEST_DUMMY_API_KEY,
      modelId: 'gemini-3.1-pro-preview',
      preferredMode: null,
      updatedAt: '2026-12-28T09:00:00.000Z',
    });

    const loaded = loadGeminiApiSettings(storage);
    expect(loaded).toEqual(saveRes.settings);
    expect(hasConfiguredGeminiApiKey(loaded)).toBe(true);
    expect(resolveInitialPairingConsultMode(loaded)).toBe('api');

    const updated = updateGeminiPreferredMode('prompt_copy', {
      storage,
      nowIso: '2026-12-28T09:05:00.000Z',
    });
    expect(updated?.preferredMode).toBe('prompt_copy');
    expect(resolveInitialPairingConsultMode(updated)).toBe('prompt_copy');

    // モデル変更時に明示指定しなければ既存 preferredMode を維持する
    const reSaved = saveGeminiApiSettings(
      { apiKey: TEST_DUMMY_API_KEY, modelId: 'gemini-3.8-flash' },
      { storage, nowIso: '2026-12-28T09:10:00.000Z' }
    );
    expect(reSaved.ok).toBe(true);
    if (!reSaved.ok) return;
    expect(reSaved.settings.preferredMode).toBe('prompt_copy');

    expect(clearGeminiApiSettings(storage)).toBe(true);
    expect(loadGeminiApiSettings(storage)).toBeNull();
    expect(resolveInitialPairingConsultMode(null)).toBe('prompt_copy');
  });

  it('破損 JSON・旧スキーマ・storage 例外に対して例外を投げず安全にフォールバックすること', () => {
    const storage = createMemoryStorage();
    storage.setItem(GEMINI_API_SETTINGS_STORAGE_KEY, '{broken');
    expect(loadGeminiApiSettings(storage)).toBeNull();

    storage.setItem(
      GEMINI_API_SETTINGS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 2, apiKey: TEST_DUMMY_API_KEY, modelId: DEFAULT_GEMINI_MODEL_ID })
    );
    expect(loadGeminiApiSettings(storage)).toBeNull();

    storage.setItem(
      GEMINI_API_SETTINGS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 1, apiKey: TEST_DUMMY_API_KEY, modelId: '../bad' })
    );
    expect(loadGeminiApiSettings(storage)).toBeNull();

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
    expect(loadGeminiApiSettings(throwingStorage)).toBeNull();
    const failSave = saveGeminiApiSettings(
      { apiKey: TEST_DUMMY_API_KEY, modelId: DEFAULT_GEMINI_MODEL_ID },
      { storage: throwingStorage }
    );
    expect(failSave.ok).toBe(false);
    if (!failSave.ok) {
      expect(failSave.reason).toBe('write_failed');
    }
    expect(clearGeminiApiSettings(throwingStorage)).toBe(false);

    const noStorageRes = saveGeminiApiSettings(
      { apiKey: TEST_DUMMY_API_KEY, modelId: DEFAULT_GEMINI_MODEL_ID },
      { storage: null }
    );
    expect(noStorageRes.ok).toBe(false);
    if (!noStorageRes.ok) {
      expect(noStorageRes.reason).toBe('storage_unavailable');
    }
  });

  it('API キーを保存しても IndexedDB・バックアップ JSON・Blob に一切混入せず、DB 初期化とも独立すること', async () => {
    const storage = createMemoryStorage();
    const saveRes = saveGeminiApiSettings(
      { apiKey: TEST_DUMMY_API_KEY, modelId: DEFAULT_GEMINI_MODEL_ID },
      { storage }
    );
    expect(saveRes.ok).toBe(true);

    const bottle = createNewBottle(
      { name: '分離検証用銘酒', category: '日本酒', status: 'opened', openedDate: '2026-12-01' },
      { id: '11111111-1111-4111-8111-111111111111', nowIso: '2026-12-01T00:00:00.000Z' }
    );
    await saveBottle(bottle);

    const backup = await exportBackupData('2026-12-28T09:00:00.000Z');
    const backupJson = JSON.stringify(backup);
    expect(backupJson).not.toContain(TEST_DUMMY_API_KEY);
    expect(backupJson).not.toContain(GEMINI_API_SETTINGS_STORAGE_KEY);

    const backupBlobRes = await exportBackupBlob('2026-12-28T09:00:00.000Z');
    const backupBlobText = await backupBlobRes.blob.text();
    expect(backupBlobText).not.toContain(TEST_DUMMY_API_KEY);
    expect(backupBlobText).not.toContain(GEMINI_API_SETTINGS_STORAGE_KEY);

    const db = await getDb();
    const metaKeys = await db.getAllKeys('meta');
    const metaValues = await db.getAll('meta');
    expect(JSON.stringify(metaKeys)).not.toContain('gemini');
    expect(JSON.stringify(metaValues)).not.toContain(TEST_DUMMY_API_KEY);

    await clearDatabase();
    expect(loadGeminiApiSettings(storage)?.apiKey).toBe(TEST_DUMMY_API_KEY);
  });
});

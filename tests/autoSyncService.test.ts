import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  resetAutoSyncFailureCooldown,
  triggerAutoSync,
} from '../src/services/autoSyncService';
import {
  executeFullSync,
  subscribeSyncState,
  SyncResult,
  SyncRuntimeState,
} from '../src/services/syncService';
import {
  AUTO_SYNC_FAILURE_COOLDOWN_MS,
  AUTO_SYNC_INTERVAL_MS,
} from '../src/domain/autoSyncPolicy';
import {
  clearDatabase,
  closeDb,
  getLastSyncAt,
  hasUnsyncedLocalChanges,
  saveBottle,
  saveSyncConfig,
} from '../src/storage/db';
import { createNewBottle } from '../src/domain/bottleUtils';
import { SyncConnectionConfig } from '../src/types/sake';
import { createGasTestHarness } from './helpers/gasTestHarness';

describe('autoSyncService (自動同期オーケストレーター)', () => {
  const originalFetch = globalThis.fetch;

  const dummyConfig: SyncConnectionConfig = {
    gasUrl: 'https://mock-gas.local/sync',
    passphrase: 'test-auto-sync-passphrase-123456',
    source: 'manual',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  const baseNowMs = Date.parse('2026-12-02T12:00:00.000Z');

  beforeEach(async () => {
    closeDb();
    await clearDatabase();
    resetAutoSyncFailureCooldown();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    closeDb();
    await clearDatabase();
    resetAutoSyncFailureCooldown();
    globalThis.fetch = originalFetch;
  });

  it('startup / foreground / background トリガーに応じて executeFullSync を呼び出すこと（スキップ時は 0回）', async () => {
    const execMock = vi.fn<() => Promise<SyncResult>>().mockResolvedValue({
      success: true,
      syncedAt: '2026-12-02T12:00:00.000Z',
      uploadedCount: 0,
      downloadedCount: 0,
    });

    // background + clean -> skip (0回)
    const bgClean = await triggerAutoSync('background', {
      now: () => baseNowMs,
      isOnline: () => true,
      isSyncInProgress: () => false,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => false,
      getLastSyncAt: async () => null,
      executeFullSync: execMock,
    });
    expect(bgClean).toEqual({ status: 'skipped', trigger: 'background', reason: 'not_dirty' });
    expect(execMock).toHaveBeenCalledTimes(0);

    // startup + clean + lastSyncAt=null -> pull (1回)
    const startupPull = await triggerAutoSync('startup', {
      now: () => baseNowMs,
      isOnline: () => true,
      isSyncInProgress: () => false,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => false,
      getLastSyncAt: async () => null,
      executeFullSync: execMock,
    });
    expect(startupPull.status).toBe('synced');
    if (startupPull.status === 'synced') {
      expect(startupPull.mode).toBe('pull');
    }
    expect(execMock).toHaveBeenCalledTimes(1);

    // foreground + dirty + 1時間経過 -> push (累計2回)
    const fgPush = await triggerAutoSync('foreground', {
      now: () => baseNowMs,
      isOnline: () => true,
      isSyncInProgress: () => false,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => new Date(baseNowMs - AUTO_SYNC_INTERVAL_MS).toISOString(),
      executeFullSync: execMock,
    });
    expect(fgPush.status).toBe('synced');
    if (fgPush.status === 'synced') {
      expect(fgPush.mode).toBe('push');
    }
    expect(execMock).toHaveBeenCalledTimes(2);

    // background + dirty -> push (累計3回)
    const bgPush = await triggerAutoSync('background', {
      now: () => baseNowMs,
      isOnline: () => true,
      isSyncInProgress: () => false,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => new Date(baseNowMs - 1000).toISOString(),
      executeFullSync: execMock,
    });
    expect(bgPush.status).toBe('synced');
    if (bgPush.status === 'synced') {
      expect(bgPush.mode).toBe('push');
    }
    expect(execMock).toHaveBeenCalledTimes(3);
  });

  it('二重実行防止: isSyncInProgress() が true、または同時呼び出し時は in_flight でスキップすること', async () => {
    const execSpy = vi.fn<() => Promise<SyncResult>>();

    const skippedWhenBusy = await triggerAutoSync('startup', {
      isSyncInProgress: () => true,
      executeFullSync: execSpy,
    });
    expect(skippedWhenBusy).toEqual({
      status: 'skipped',
      trigger: 'startup',
      reason: 'in_flight',
    });
    expect(execSpy).not.toHaveBeenCalled();

    let resolveFirst!: (res: SyncResult) => void;
    const firstPromise = new Promise<SyncResult>((resolve) => {
      resolveFirst = resolve;
    });
    const concurrentExec = vi.fn<() => Promise<SyncResult>>().mockReturnValue(firstPromise);

    const sharedDeps = {
      now: () => baseNowMs,
      isOnline: () => true,
      isSyncInProgress: () => false,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => null,
      executeFullSync: concurrentExec,
    };

    const run1 = triggerAutoSync('background', sharedDeps);
    const run2 = triggerAutoSync('foreground', sharedDeps);

    const res2 = await run2;
    expect(res2).toEqual({ status: 'skipped', trigger: 'foreground', reason: 'in_flight' });

    resolveFirst({
      success: true,
      syncedAt: '2026-12-02T12:00:00.000Z',
      uploadedCount: 0,
      downloadedCount: 0,
    });
    const res1 = await run1;
    expect(res1.status).toBe('synced');
    expect(concurrentExec).toHaveBeenCalledTimes(1);
  });

  it('失敗時は reject せず status: failed を返し、クールダウン中はスキップ・経過後/リセット後に再開できること', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let currentTimeMs = baseNowMs;

    const failingExec = vi
      .fn<() => Promise<SyncResult>>()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValue({
        success: true,
        syncedAt: '2026-12-02T12:05:00.000Z',
        uploadedCount: 0,
        downloadedCount: 0,
      });

    const deps = {
      now: () => currentTimeMs,
      isOnline: () => true,
      isSyncInProgress: () => false,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => null,
      executeFullSync: failingExec,
    };

    const failedRes = await triggerAutoSync('background', deps);
    expect(failedRes).toEqual({
      status: 'failed',
      trigger: 'background',
      mode: 'push',
      error: 'network error',
    });

    // クールダウン期間中 (4分後) はスキップされる
    currentTimeMs += AUTO_SYNC_FAILURE_COOLDOWN_MS - 1;
    const cooledDownRes = await triggerAutoSync('background', deps);
    expect(cooledDownRes).toEqual({
      status: 'skipped',
      trigger: 'background',
      reason: 'failure_cooldown',
    });
    expect(failingExec).toHaveBeenCalledTimes(1);

    // 5分経過で再開
    currentTimeMs += 1;
    const retriedRes = await triggerAutoSync('background', deps);
    expect(retriedRes.status).toBe('synced');
    expect(failingExec).toHaveBeenCalledTimes(2);

    // 手動リセットでも即座にクールダウン解除される
    failingExec.mockRejectedValueOnce(new Error('temporary error'));
    const failedAgain = await triggerAutoSync('background', deps);
    expect(failedAgain.status).toBe('failed');

    resetAutoSyncFailureCooldown();
    failingExec.mockResolvedValueOnce({
      success: true,
      syncedAt: '2026-12-02T12:06:00.000Z',
      uploadedCount: 0,
      downloadedCount: 0,
    });
    const afterManualReset = await triggerAutoSync('background', deps);
    expect(afterManualReset.status).toBe('synced');
  });

  it('実 IndexedDB + GAS ハーネス結合: 失敗時 dirty 保持・background Push・1時間後 Pull・手動同期でのクールダウン解除が動作すること', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const harness = createGasTestHarness({
      passphrase: dummyConfig.passphrase,
      nowIso: '2026-12-02T10:00:00.000Z',
    });

    await saveSyncConfig(dummyConfig);

    const bottle = createNewBottle(
      { name: '自動同期テスト酒', category: '日本酒' },
      {
        id: '00000000-0000-4000-8000-000000009001',
        nowIso: '2026-12-02T09:50:00.000Z',
      }
    );
    await saveBottle(bottle);
    expect(await hasUnsyncedLocalChanges()).toBe(true);

    // 1. 一旦ネットワークエラーで失敗 → dirty が保持され lastSyncAt は null のまま
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const failedRun = await triggerAutoSync('background', {
      now: () => Date.parse('2026-12-02T10:00:00.000Z'),
    });
    expect(failedRun.status).toBe('failed');
    expect(await hasUnsyncedLocalChanges()).toBe(true);
    expect(await getLastSyncAt()).toBeNull();

    // 2. クールダウン中でも手動同期 (executeFullSync) が成功すれば subscribeSyncState 経由でクールダウンが解除される
    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      const payload = JSON.parse(init?.body as string) as unknown;
      const gasRes = harness.post(payload);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => gasRes,
      } as Response);
    });

    const events: SyncRuntimeState[] = [];
    const unsubscribe = subscribeSyncState((s) => events.push(s));
    const manualRes = await executeFullSync();
    unsubscribe();

    expect(manualRes.success).toBe(true);
    expect(events).toEqual([
      { inFlight: true },
      { inFlight: false, lastOutcome: 'succeeded' },
    ]);
    expect(await hasUnsyncedLocalChanges()).toBe(false);
    expect(await getLastSyncAt()).toBe('2026-12-02T10:00:00.000Z');

    // 3. クールダウン解除後: 追加編集 → background で自動 Push が走り、dirty がクリアされる
    await saveBottle({
      ...bottle,
      tastingNote: 'バックグラウンド同期メモ',
      updatedAt: '2026-12-02T10:10:00.000Z',
    });
    expect(await hasUnsyncedLocalChanges()).toBe(true);

    harness.setNowIso('2026-12-02T10:15:00.000Z');
    const bgPush = await triggerAutoSync('background', {
      now: () => Date.parse('2026-12-02T10:15:00.000Z'),
    });
    expect(bgPush.status).toBe('synced');
    if (bgPush.status === 'synced') {
      expect(bgPush.mode).toBe('push');
    }
    expect(await hasUnsyncedLocalChanges()).toBe(false);
    expect(await getLastSyncAt()).toBe('2026-12-02T10:15:00.000Z');

    // 4. 1時間未満の foreground はスキップ、1時間以上経過で pull 実行
    const fgTooEarly = await triggerAutoSync('foreground', {
      now: () => Date.parse('2026-12-02T11:14:59.000Z'),
    });
    expect(fgTooEarly).toEqual({
      status: 'skipped',
      trigger: 'foreground',
      reason: 'interval_not_elapsed',
    });

    harness.setNowIso('2026-12-02T11:15:00.000Z');
    const fgPull = await triggerAutoSync('foreground', {
      now: () => Date.parse('2026-12-02T11:15:00.000Z'),
    });
    expect(fgPull.status).toBe('synced');
    if (fgPull.status === 'synced') {
      expect(fgPull.mode).toBe('pull');
    }
    expect(await getLastSyncAt()).toBe('2026-12-02T11:15:00.000Z');
  });
});

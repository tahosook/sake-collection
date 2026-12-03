import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  resetAutoSyncFailureCooldown,
  triggerAutoSync,
} from '../src/services/autoSyncService';
import {
  DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE,
  executeFullSync,
  subscribeSyncState,
  tryAcquireDestructiveSyncLock,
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

  it('破壊的操作の共有ロック保持中は自動同期が in_flight としてスキップされ、解放後に再開できること（待機中のレース含む）', async () => {
    const execSpy = vi.fn<() => Promise<SyncResult>>().mockResolvedValue({
      success: true,
      syncedAt: '2026-12-03T00:00:00.000Z',
      uploadedCount: 0,
      downloadedCount: 0,
    });

    const release1 = tryAcquireDestructiveSyncLock();
    expect(release1).not.toBeNull();

    // 1. ロック保持中に開始された自動同期は即座にスキップされる
    const skippedDuringLock = await triggerAutoSync('background', {
      now: () => baseNowMs,
      isOnline: () => true,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => null,
      executeFullSync: execSpy,
    });
    expect(skippedDuringLock).toEqual({
      status: 'skipped',
      trigger: 'background',
      reason: 'in_flight',
    });
    expect(execSpy).not.toHaveBeenCalled();

    release1!();

    // 2. 事前チェック通過後〜executeFullSync 実行前に破壊的操作がロックを取得した場合もスキップされる
    let releaseRaceLock: (() => void) | null = null;
    const skippedOnRace = await triggerAutoSync('background', {
      now: () => baseNowMs,
      isOnline: () => true,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => {
        releaseRaceLock = tryAcquireDestructiveSyncLock();
        return true;
      },
      getLastSyncAt: async () => null,
      executeFullSync: execSpy,
    });
    expect(skippedOnRace).toEqual({
      status: 'skipped',
      trigger: 'background',
      reason: 'in_flight',
    });
    expect(execSpy).not.toHaveBeenCalled();

    releaseRaceLock!();

    // 3. executeFullSync 側からロックエラーが投げられた場合も failure cooldown にせず in_flight スキップ扱い
    const skippedOnThrow = await triggerAutoSync('background', {
      now: () => baseNowMs,
      isOnline: () => true,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => null,
      executeFullSync: async () => {
        throw new Error(DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE);
      },
    });
    expect(skippedOnThrow).toEqual({
      status: 'skipped',
      trigger: 'background',
      reason: 'in_flight',
    });

    // 4. 解放後（クールダウン汚染なし）に自動同期が正常実行できる
    const resumed = await triggerAutoSync('background', {
      now: () => baseNowMs,
      isOnline: () => true,
      getSyncConfig: async () => dummyConfig,
      isSampleDataLoaded: async () => false,
      hasUnsyncedLocalChanges: async () => true,
      getLastSyncAt: async () => null,
      executeFullSync: execSpy,
    });
    expect(resumed.status).toBe('synced');
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it('[R2-S1] 手動 executeFullSync の失敗（MASS_DELETE_BLOCKED 等）が自動同期クールダウンへ連携され、ロック拒否では記録されないこと', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(baseNowMs);
    try {
      await saveSyncConfig(dummyConfig);
      await saveBottle(
        createNewBottle(
          { name: '手動失敗クールダウンテスト酒', category: '日本酒' },
          {
            id: '00000000-0000-4000-8000-000000009101',
            nowIso: '2026-12-02T11:50:00.000Z',
          }
        )
      );

      // 1. 排他ロック保持中の手動同期拒否ではクールダウンが記録されないこと
      const releaseLock = tryAcquireDestructiveSyncLock();
      expect(releaseLock).not.toBeNull();
      await expect(executeFullSync()).rejects.toThrow(
        DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE
      );
      releaseLock!();

      const execSpy = vi.fn<() => Promise<SyncResult>>().mockResolvedValue({
        success: true,
        syncedAt: '2026-12-02T12:00:00.000Z',
        uploadedCount: 0,
        downloadedCount: 0,
      });
      const autoAfterLockReject = await triggerAutoSync('background', {
        now: () => baseNowMs,
        isOnline: () => true,
        executeFullSync: execSpy,
      });
      expect(autoAfterLockReject.status).toBe('synced');
      expect(execSpy).toHaveBeenCalledTimes(1);

      // 2. 手動同期が MASS_DELETE_BLOCKED で失敗すると 5分間 failure_cooldown に入ること
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          errorCode: 'MASS_DELETE_BLOCKED',
          message: '安全保護のため同期を中止しました',
        }),
      } as Response);
      globalThis.fetch = fetchSpy;

      await expect(executeFullSync()).rejects.toThrow('安全保護のため同期を中止しました');
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 4分59秒後（例: GAS エディタへタブ切替）は failure_cooldown でスキップされ fetch は増えない
      const duringCooldown = await triggerAutoSync('background', {
        now: () => baseNowMs + AUTO_SYNC_FAILURE_COOLDOWN_MS - 1,
        isOnline: () => true,
      });
      expect(duringCooldown).toEqual({
        status: 'skipped',
        trigger: 'background',
        reason: 'failure_cooldown',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 3. 5分経過後は自動同期が再開できること
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          bottles: [],
          photoMetas: [],
          photosToUpload: [],
          syncedAt: '2026-12-02T12:05:00.000Z',
        }),
      } as Response);
      const afterCooldown = await triggerAutoSync('background', {
        now: () => baseNowMs + AUTO_SYNC_FAILURE_COOLDOWN_MS,
        isOnline: () => true,
      });
      expect(afterCooldown.status).toBe('synced');
    } finally {
      vi.useRealTimers();
    }
  });

  it('自動同期の事前評価中（getSyncConfig 等の読み込み完了前）に手動同期が失敗した場合もクールダウンが記録され、直後に自動同期が再実行されないこと', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(baseNowMs);
    try {
      await saveSyncConfig(dummyConfig);
      await saveBottle(
        createNewBottle(
          { name: '評価中競合テスト酒', category: '日本酒' },
          {
            id: '00000000-0000-4000-8000-000000009102',
            nowIso: '2026-12-02T11:50:00.000Z',
          }
        )
      );

      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          errorCode: 'MASS_DELETE_BLOCKED',
          message: '安全保護のため同期を中止しました',
        }),
      } as Response);
      globalThis.fetch = fetchSpy;

      const autoExecSpy = vi.fn<() => Promise<SyncResult>>().mockResolvedValue({
        success: true,
        syncedAt: '2026-12-02T12:00:00.000Z',
        uploadedCount: 0,
        downloadedCount: 0,
      });

      // 自動同期の事前評価中に手動 executeFullSync() が開始して失敗する競合を模擬
      const autoRes = await triggerAutoSync('background', {
        now: () => baseNowMs,
        isOnline: () => true,
        getLastSyncAt: async () => {
          await expect(executeFullSync()).rejects.toThrow('安全保護のため同期を中止しました');
          return null;
        },
        executeFullSync: autoExecSpy,
      });

      expect(autoRes).toEqual({
        status: 'skipped',
        trigger: 'background',
        reason: 'failure_cooldown',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(autoExecSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

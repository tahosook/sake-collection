/**
 * sake-collection 自動同期オーケストレーター
 *
 * 設計: docs/archive/auto-sync-design.md §2, §3
 * - 既存の executeFullSync() をそのまま再利用し、新規の同期経路を作らない
 * - 失敗時は例外を外に投げず status: 'failed' を返し、syncDirty を保持してクールダウンを記録する
 * - 手動同期を含む executeFullSync() 成功時は失敗クールダウンを自動解除する
 */

import { SyncConnectionConfig } from '../types/sake';
import {
  AutoSyncMode,
  AutoSyncSkipReason,
  AutoSyncTrigger,
  evaluateAutoSyncDecision,
} from '../domain/autoSyncPolicy';
import {
  getLastSyncAt,
  getMeta,
  getSyncConfig,
  hasUnsyncedLocalChanges,
} from '../storage/db';
import {
  DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE,
  executeFullSync,
  isDestructiveOperationInProgress,
  isSyncInProgress,
  subscribeSyncState,
  SYNC_IN_PROGRESS_ERROR_MESSAGE,
  SyncResult,
} from './syncService';

export type AutoSyncRunResult =
  | { status: 'skipped'; trigger: AutoSyncTrigger; reason: AutoSyncSkipReason }
  | { status: 'synced'; trigger: AutoSyncTrigger; mode: AutoSyncMode; result: SyncResult }
  | { status: 'failed'; trigger: AutoSyncTrigger; mode: AutoSyncMode; error: string };

export interface AutoSyncDependencies {
  now: () => number;
  isOnline: () => boolean;
  isSyncInProgress: () => boolean;
  isDestructiveOperationInProgress: () => boolean;
  getSyncConfig: () => Promise<SyncConnectionConfig | null>;
  isSampleDataLoaded: () => Promise<boolean>;
  hasUnsyncedLocalChanges: () => Promise<boolean>;
  getLastSyncAt: () => Promise<string | null>;
  executeFullSync: () => Promise<SyncResult>;
}

let lastFailureAtMs: number | null = null;
let isAutoSyncEvaluating = false;
let isAutoSyncExecuting = false;

subscribeSyncState((state) => {
  if (!state.inFlight && state.lastOutcome === 'succeeded') {
    lastFailureAtMs = null;
  } else if (!state.inFlight && state.lastOutcome === 'failed' && !isAutoSyncExecuting) {
    lastFailureAtMs = Date.now();
  }
});

/**
 * 失敗後クールダウン状態をリセットする
 */
export function resetAutoSyncFailureCooldown(): void {
  lastFailureAtMs = null;
}

function getDefaultDependencies(): AutoSyncDependencies {
  return {
    now: () => Date.now(),
    isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true),
    isSyncInProgress,
    isDestructiveOperationInProgress,
    getSyncConfig,
    isSampleDataLoaded: async () => Boolean(await getMeta<boolean>('isSampleDataLoaded')),
    hasUnsyncedLocalChanges,
    getLastSyncAt,
    executeFullSync: () => executeFullSync(),
  };
}

/**
 * トリガーに応じて自動同期の実行可否を判定し、必要な場合のみ既存 executeFullSync() を実行する
 */
export async function triggerAutoSync(
  trigger: AutoSyncTrigger,
  deps: Partial<AutoSyncDependencies> = {}
): Promise<AutoSyncRunResult> {
  const resolvedDeps: AutoSyncDependencies = {
    ...getDefaultDependencies(),
    ...deps,
  };

  if (
    isAutoSyncEvaluating ||
    resolvedDeps.isSyncInProgress() ||
    resolvedDeps.isDestructiveOperationInProgress()
  ) {
    return {
      status: 'skipped',
      trigger,
      reason: 'in_flight',
    };
  }

  isAutoSyncEvaluating = true;
  let currentMode: AutoSyncMode = 'pull';

  try {
    const [config, isSampleDataLoaded, isDirty, lastSyncAtIso] = await Promise.all([
      resolvedDeps.getSyncConfig(),
      resolvedDeps.isSampleDataLoaded(),
      resolvedDeps.hasUnsyncedLocalChanges(),
      resolvedDeps.getLastSyncAt(),
    ]);

    const decision = evaluateAutoSyncDecision({
      trigger,
      nowMs: resolvedDeps.now(),
      isOnline: resolvedDeps.isOnline(),
      hasSyncConfig: Boolean(config && config.gasUrl && config.passphrase),
      isSampleDataLoaded,
      isSyncInFlight:
        resolvedDeps.isSyncInProgress() || resolvedDeps.isDestructiveOperationInProgress(),
      isDirty,
      lastSyncAtIso,
      lastFailureAtMs,
    });

    if (!decision.shouldSync) {
      return {
        status: 'skipped',
        trigger,
        reason: decision.reason,
      };
    }

    currentMode = decision.mode;
    isAutoSyncExecuting = true;
    let result: SyncResult;
    try {
      result = await resolvedDeps.executeFullSync();
    } finally {
      isAutoSyncExecuting = false;
    }
    lastFailureAtMs = null;

    return {
      status: 'synced',
      trigger,
      mode: decision.mode,
      result,
    };
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message === SYNC_IN_PROGRESS_ERROR_MESSAGE ||
        err.message === DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE)
    ) {
      return {
        status: 'skipped',
        trigger,
        reason: 'in_flight',
      };
    }
    lastFailureAtMs = resolvedDeps.now();
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[autoSync] 自動同期 (${trigger}/${currentMode}) に失敗しました:`, message);
    return {
      status: 'failed',
      trigger,
      mode: currentMode,
      error: message,
    };
  } finally {
    isAutoSyncEvaluating = false;
  }
}

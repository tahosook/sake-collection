/**
 * 自動同期の判定ポリシー（純粋関数群）
 *
 * 設計: docs/archive/auto-sync-design.md §2, §3.3
 * - 起動時・フォアグラウンド復帰時: 前回同期から1時間以上空いている場合のみ実行
 *   (未送信変更があれば push、なければ pull)
 * - バックグラウンド移行時 (visibilitychange: hidden): dirty の場合のみ1時間待機せず push
 * - 30秒スロットル・変更直後の即時 push・定期ポーリングは行わない
 */

export const AUTO_SYNC_INTERVAL_MS = 60 * 60 * 1000; // 1時間 (3,600,000 ms)
export const AUTO_SYNC_FAILURE_COOLDOWN_MS = 5 * 60 * 1000; // 失敗後クールダウン (5分)

export type AutoSyncTrigger = 'startup' | 'foreground' | 'background';
export type AutoSyncMode = 'push' | 'pull';
export type AutoSyncSkipReason =
  | 'in_flight'
  | 'offline'
  | 'unconfigured'
  | 'sample_data'
  | 'failure_cooldown'
  | 'not_dirty'
  | 'interval_not_elapsed';

export interface AutoSyncEvaluationInput {
  trigger: AutoSyncTrigger;
  nowMs: number;
  isOnline: boolean;
  hasSyncConfig: boolean;
  isSampleDataLoaded: boolean;
  isSyncInFlight: boolean;
  isDirty: boolean;
  lastSyncAtIso: string | null;
  lastFailureAtMs: number | null;
}

export type AutoSyncDecision =
  | { shouldSync: true; trigger: AutoSyncTrigger; mode: AutoSyncMode }
  | { shouldSync: false; trigger: AutoSyncTrigger; reason: AutoSyncSkipReason };

/**
 * 前回同期日時から自動同期の最低間隔（既定1時間）が経過しているかを判定する
 */
export function isAutoSyncIntervalElapsed(
  lastSyncAtIso: string | null,
  nowMs: number,
  intervalMs: number = AUTO_SYNC_INTERVAL_MS
): boolean {
  if (lastSyncAtIso === null || lastSyncAtIso.trim().length === 0) {
    return true;
  }

  const lastSyncMs = Date.parse(lastSyncAtIso);
  if (!Number.isFinite(lastSyncMs)) {
    return true;
  }

  return nowMs - lastSyncMs >= intervalMs;
}

/**
 * 失敗後クールダウン期間中であるかを判定する
 */
export function isAutoSyncInFailureCooldown(
  lastFailureAtMs: number | null,
  nowMs: number,
  cooldownMs: number = AUTO_SYNC_FAILURE_COOLDOWN_MS
): boolean {
  if (lastFailureAtMs === null || !Number.isFinite(lastFailureAtMs)) {
    return false;
  }
  const elapsedMs = nowMs - lastFailureAtMs;
  return elapsedMs >= 0 && elapsedMs < cooldownMs;
}

/**
 * 自動同期の実行可否とモード (push / pull) を純粋に判定する
 */
export function evaluateAutoSyncDecision(
  input: AutoSyncEvaluationInput
): AutoSyncDecision {
  const { trigger } = input;

  if (input.isSyncInFlight) {
    return { shouldSync: false, trigger, reason: 'in_flight' };
  }
  if (!input.isOnline) {
    return { shouldSync: false, trigger, reason: 'offline' };
  }
  if (!input.hasSyncConfig) {
    return { shouldSync: false, trigger, reason: 'unconfigured' };
  }
  if (input.isSampleDataLoaded) {
    return { shouldSync: false, trigger, reason: 'sample_data' };
  }
  if (isAutoSyncInFailureCooldown(input.lastFailureAtMs, input.nowMs)) {
    return { shouldSync: false, trigger, reason: 'failure_cooldown' };
  }

  if (trigger === 'background') {
    if (!input.isDirty) {
      return { shouldSync: false, trigger, reason: 'not_dirty' };
    }
    return { shouldSync: true, trigger, mode: 'push' };
  }

  if (!isAutoSyncIntervalElapsed(input.lastSyncAtIso, input.nowMs)) {
    return { shouldSync: false, trigger, reason: 'interval_not_elapsed' };
  }

  return {
    shouldSync: true,
    trigger,
    mode: input.isDirty ? 'push' : 'pull',
  };
}

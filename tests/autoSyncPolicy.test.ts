import { describe, it, expect } from 'vitest';
import {
  AUTO_SYNC_FAILURE_COOLDOWN_MS,
  AUTO_SYNC_INTERVAL_MS,
  AutoSyncEvaluationInput,
  evaluateAutoSyncDecision,
  isAutoSyncInFailureCooldown,
  isAutoSyncIntervalElapsed,
} from '../src/domain/autoSyncPolicy';

describe('autoSyncPolicy (自動同期判定ロジック)', () => {
  const baseTimeMs = Date.parse('2026-12-02T12:00:00.000Z');

  const createInput = (
    overrides: Partial<AutoSyncEvaluationInput> = {}
  ): AutoSyncEvaluationInput => ({
    trigger: 'startup',
    nowMs: baseTimeMs,
    isOnline: true,
    hasSyncConfig: true,
    isSampleDataLoaded: false,
    isSyncInFlight: false,
    isDirty: false,
    lastSyncAtIso: null,
    lastFailureAtMs: null,
    ...overrides,
  });

  describe('isAutoSyncIntervalElapsed (1時間経過判定)', () => {
    it('lastSyncAtIso が null または空文字・不正日時の場合は経過済み (true) を返すこと', () => {
      expect(isAutoSyncIntervalElapsed(null, baseTimeMs)).toBe(true);
      expect(isAutoSyncIntervalElapsed('', baseTimeMs)).toBe(true);
      expect(isAutoSyncIntervalElapsed('invalid-date', baseTimeMs)).toBe(true);
    });

    it('経過時間が 59分59.999秒 (3,599,999ms) の場合は false、60分00.000秒 (3,600,000ms) で true を返すこと', () => {
      const lastSyncIso = '2026-12-02T11:00:00.000Z';
      const lastSyncMs = Date.parse(lastSyncIso);

      expect(isAutoSyncIntervalElapsed(lastSyncIso, lastSyncMs + AUTO_SYNC_INTERVAL_MS - 1)).toBe(
        false
      );
      expect(isAutoSyncIntervalElapsed(lastSyncIso, lastSyncMs + AUTO_SYNC_INTERVAL_MS)).toBe(true);
    });

    it('端末時計が前回同期時刻より過去（負の差分）の場合は false を返すこと', () => {
      const lastSyncIso = '2026-12-02T12:05:00.000Z';
      expect(isAutoSyncIntervalElapsed(lastSyncIso, baseTimeMs)).toBe(false);
    });
  });

  describe('起動時・フォアグラウンド復帰時 (startup / foreground)', () => {
    it('未同期 (lastSyncAt === null) の場合、dirty なら push、clean なら pull で実行すること', () => {
      expect(
        evaluateAutoSyncDecision(createInput({ trigger: 'startup', isDirty: true }))
      ).toEqual({
        shouldSync: true,
        trigger: 'startup',
        mode: 'push',
      });

      expect(
        evaluateAutoSyncDecision(createInput({ trigger: 'foreground', isDirty: false }))
      ).toEqual({
        shouldSync: true,
        trigger: 'foreground',
        mode: 'pull',
      });
    });

    it('前回同期から 1時間未満の場合は dirty の有無にかかわらず interval_not_elapsed でスキップすること', () => {
      const recentSyncIso = new Date(baseTimeMs - AUTO_SYNC_INTERVAL_MS + 1).toISOString();

      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'startup', isDirty: true, lastSyncAtIso: recentSyncIso })
        )
      ).toEqual({
        shouldSync: false,
        trigger: 'startup',
        reason: 'interval_not_elapsed',
      });

      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'foreground', isDirty: false, lastSyncAtIso: recentSyncIso })
        )
      ).toEqual({
        shouldSync: false,
        trigger: 'foreground',
        reason: 'interval_not_elapsed',
      });
    });

    it('前回同期からちょうど 1時間経過した場合は実行すること', () => {
      const oneHourAgoIso = new Date(baseTimeMs - AUTO_SYNC_INTERVAL_MS).toISOString();

      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'foreground', isDirty: true, lastSyncAtIso: oneHourAgoIso })
        )
      ).toEqual({
        shouldSync: true,
        trigger: 'foreground',
        mode: 'push',
      });
    });
  });

  describe('バックグラウンド移行時 (background)', () => {
    it('dirty === true なら前回同期から 1秒後でも push 実行すること', () => {
      const oneSecondAgoIso = new Date(baseTimeMs - 1000).toISOString();

      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'background', isDirty: true, lastSyncAtIso: oneSecondAgoIso })
        )
      ).toEqual({
        shouldSync: true,
        trigger: 'background',
        mode: 'push',
      });
    });

    it('dirty === false なら前回同期から 2時間経過していても not_dirty でスキップすること', () => {
      const twoHoursAgoIso = new Date(baseTimeMs - 2 * AUTO_SYNC_INTERVAL_MS).toISOString();

      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'background', isDirty: false, lastSyncAtIso: twoHoursAgoIso })
        )
      ).toEqual({
        shouldSync: false,
        trigger: 'background',
        reason: 'not_dirty',
      });
    });
  });

  describe('前提条件ガード優先順位とクールダウン', () => {
    it('ガード優先順位 (in_flight > offline > unconfigured > sample_data > failure_cooldown) を守ること', () => {
      expect(
        evaluateAutoSyncDecision(
          createInput({
            trigger: 'background',
            isDirty: true,
            isSyncInFlight: true,
            isOnline: false,
            hasSyncConfig: false,
            isSampleDataLoaded: true,
            lastFailureAtMs: baseTimeMs - 1000,
          })
        )
      ).toEqual({ shouldSync: false, trigger: 'background', reason: 'in_flight' });

      expect(
        evaluateAutoSyncDecision(
          createInput({
            trigger: 'background',
            isDirty: true,
            isOnline: false,
            hasSyncConfig: false,
            isSampleDataLoaded: true,
            lastFailureAtMs: baseTimeMs - 1000,
          })
        )
      ).toEqual({ shouldSync: false, trigger: 'background', reason: 'offline' });

      expect(
        evaluateAutoSyncDecision(
          createInput({
            trigger: 'background',
            isDirty: true,
            hasSyncConfig: false,
            isSampleDataLoaded: true,
            lastFailureAtMs: baseTimeMs - 1000,
          })
        )
      ).toEqual({ shouldSync: false, trigger: 'background', reason: 'unconfigured' });

      expect(
        evaluateAutoSyncDecision(
          createInput({
            trigger: 'background',
            isDirty: true,
            isSampleDataLoaded: true,
            lastFailureAtMs: baseTimeMs - 1000,
          })
        )
      ).toEqual({ shouldSync: false, trigger: 'background', reason: 'sample_data' });
    });

    it('失敗後クールダウンは 4分59.999秒までスキップ、5分00.000秒で解除されること', () => {
      const failAt = baseTimeMs - (AUTO_SYNC_FAILURE_COOLDOWN_MS - 1);
      expect(isAutoSyncInFailureCooldown(failAt, baseTimeMs)).toBe(true);
      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'background', isDirty: true, lastFailureAtMs: failAt })
        )
      ).toEqual({ shouldSync: false, trigger: 'background', reason: 'failure_cooldown' });

      const expiredFailAt = baseTimeMs - AUTO_SYNC_FAILURE_COOLDOWN_MS;
      expect(isAutoSyncInFailureCooldown(expiredFailAt, baseTimeMs)).toBe(false);
      expect(
        evaluateAutoSyncDecision(
          createInput({ trigger: 'background', isDirty: true, lastFailureAtMs: expiredFailAt })
        )
      ).toEqual({ shouldSync: true, trigger: 'background', mode: 'push' });
    });
  });
});

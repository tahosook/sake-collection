import { describe, it, expect } from 'vitest';
import {
  calculateOpenedDays,
  createNewBottle,
  findDuplicateBottles,
  getTodayDateString,
  resolveTabAfterCreate,
  transitionBottleStatus,
} from '../src/domain/bottleUtils';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';

describe('bottleUtils ドメインロジックテスト', () => {
  describe('calculateOpenedDays', () => {
    it('opened かつ openedDate がある場合、経過日数を正しく算出すること', () => {
      const openedBottle = SAMPLE_BOTTLES.find((b) => b.status === 'opened' && b.openedDate !== null)!;
      expect(openedBottle).toBeDefined();

      // 開封日: 2026-10-25、基準日: 2026-11-08 -> 14日差
      const days = calculateOpenedDays(openedBottle, '2026-11-08');
      expect(days).toBe(14);

      // 当日開封の場合 -> 0日
      const sameDay = calculateOpenedDays(openedBottle, '2026-10-25');
      expect(sameDay).toBe(0);

      // 翌日開封の場合 -> 1日
      const nextDay = calculateOpenedDays(openedBottle, '2026-10-26');
      expect(nextDay).toBe(1);
    });

    it('opened でも openedDate が null の場合は null を返すこと', () => {
      const bottle = createNewBottle({
        name: '開封日未入力ボトル',
        category: 'ウイスキー',
        status: 'opened',
        openedDate: null,
      });

      expect(calculateOpenedDays(bottle)).toBeNull();
    });

    it('unopened, finished, disposed の場合は openedDate があっても null を返すこと', () => {
      // 未開封
      const unopened = SAMPLE_BOTTLES.find((b) => b.status === 'unopened')!;
      expect(calculateOpenedDays(unopened)).toBeNull();

      // 飲み切り
      const finished = SAMPLE_BOTTLES.find((b) => b.status === 'finished')!;
      expect(finished.openedDate).not.toBeNull();
      expect(calculateOpenedDays(finished)).toBeNull();

      // 手放した
      const disposed = SAMPLE_BOTTLES.find((b) => b.status === 'disposed')!;
      expect(calculateOpenedDays(disposed)).toBeNull();
    });

    it('不正な日付や実在しない日付のときは null を返すこと', () => {
      const bottle = createNewBottle({
        name: '実在しない日付ボトル',
        category: '日本酒',
        status: 'opened',
        openedDate: '2026-02-30', // 実在しない
      });

      expect(calculateOpenedDays(bottle, '2026-11-08')).toBeNull();

      const validBottle = SAMPLE_BOTTLES.find((b) => b.status === 'opened' && b.openedDate !== null)!;
      expect(calculateOpenedDays(validBottle, 'invalid-target-date')).toBeNull();
      expect(calculateOpenedDays(validBottle, '2026-13-01')).toBeNull();
    });
  });

  describe('transitionBottleStatus', () => {
    const original = SAMPLE_BOTTLES.find((b) => b.name === '純米大吟醸 鳳凰' && b.status === 'opened')!;

    it('unopened に変更したとき、全ての日付が null にクリアされること（取り消し）', () => {
      const transitioned = transitionBottleStatus(original, 'unopened', {
        nowIso: '2026-11-08T12:00:00.000Z',
      });

      expect(transitioned.status).toBe('unopened');
      expect(transitioned.openedDate).toBeNull();
      expect(transitioned.finishedDate).toBeNull();
      expect(transitioned.disposedDate).toBeNull();
      expect(transitioned.updatedAt).toBe('2026-11-08T12:00:00.000Z');
      // イミュータブルであること
      expect(original.status).toBe('opened');
    });

    it('opened に変更したとき、openedDate が設定され不要日付が null になること', () => {
      const unopened = SAMPLE_BOTTLES.find((b) => b.status === 'unopened')!;
      const transitioned = transitionBottleStatus(unopened, 'opened', {
        dateOverride: '2026-11-01',
      });

      expect(transitioned.status).toBe('opened');
      expect(transitioned.openedDate).toBe('2026-11-01');
      expect(transitioned.finishedDate).toBeNull();
      expect(transitioned.disposedDate).toBeNull();
    });

    it('finished に変更したとき、finishedDate が自動設定され disposedDate が null になること', () => {
      const transitioned = transitionBottleStatus(original, 'finished', {
        dateOverride: '2026-11-08',
      });

      expect(transitioned.status).toBe('finished');
      expect(transitioned.openedDate).toBe(original.openedDate); // 開封日は維持
      expect(transitioned.finishedDate).toBe('2026-11-08');
      expect(transitioned.disposedDate).toBeNull();
    });

    it('disposed に変更したとき、disposedDate が自動設定され finishedDate が null になること', () => {
      const transitioned = transitionBottleStatus(original, 'disposed', {
        dateOverride: '2026-11-08',
      });

      expect(transitioned.status).toBe('disposed');
      expect(transitioned.disposedDate).toBe('2026-11-08');
      expect(transitioned.finishedDate).toBeNull();
    });

    it('dateOverride に null を指定した場合、日付が null（空欄）のまま保存できること', () => {
      const unopened = SAMPLE_BOTTLES.find((b) => b.status === 'unopened')!;

      // opened で日付空欄
      const openedWithNull = transitionBottleStatus(unopened, 'opened', {
        dateOverride: null,
      });
      expect(openedWithNull.status).toBe('opened');
      expect(openedWithNull.openedDate).toBeNull();

      // finished で日付空欄
      const finishedWithNull = transitionBottleStatus(unopened, 'finished', {
        dateOverride: null,
      });
      expect(finishedWithNull.status).toBe('finished');
      expect(finishedWithNull.finishedDate).toBeNull();

      // disposed で日付空欄
      const disposedWithNull = transitionBottleStatus(unopened, 'disposed', {
        dateOverride: null,
      });
      expect(disposedWithNull.status).toBe('disposed');
      expect(disposedWithNull.disposedDate).toBeNull();
    });

    it('unopened 以外で不正な dateOverride（5桁年・1900年未満・実在しない暦日等）が渡された場合は例外で拒否し、unopened 指定時はクリアを許可すること', () => {
      const unopened = SAMPLE_BOTTLES.find((b) => b.status === 'unopened')!;

      for (const badDate of ['20260-05-01', '0206-05-01', '2026-02-30', 'not-a-date', '']) {
        expect(() =>
          transitionBottleStatus(unopened, 'opened', { dateOverride: badDate })
        ).toThrow();
        expect(() =>
          transitionBottleStatus(unopened, 'finished', { dateOverride: badDate })
        ).toThrow();
        expect(() =>
          transitionBottleStatus(unopened, 'disposed', { dateOverride: badDate })
        ).toThrow();
      }

      // 省略 (undefined) は当日自動設定、unopened はすべて null クリアで正常通過
      const openedAuto = transitionBottleStatus(unopened, 'opened');
      expect(openedAuto.openedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      const revertedToUnopened = transitionBottleStatus(original, 'unopened', {
        dateOverride: '2026-02-30',
      });
      expect(revertedToUnopened.status).toBe('unopened');
      expect(revertedToUnopened.openedDate).toBeNull();
      expect(revertedToUnopened.finishedDate).toBeNull();
      expect(revertedToUnopened.disposedDate).toBeNull();
    });
  });

  describe('createNewBottle', () => {
    it('デフォルトで未開封(unopened)かつ日付がすべてnullのボトルを生成すること', () => {
      const bottle = createNewBottle({
        name: '手入力テスト酒',
        category: '日本酒',
        volumeMl: 720,
        abv: 15.0,
      });

      expect(bottle.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(bottle.status).toBe('unopened');
      expect(bottle.openedDate).toBeNull();
      expect(bottle.finishedDate).toBeNull();
      expect(bottle.disposedDate).toBeNull();
      expect(bottle.deleted).toBe(false);
      expect(bottle.purchaseInfo.purchasePlace).toBe('');
      expect(bottle.purchaseInfo.purchasePriceYen).toBeNull();
      expect(bottle.referencePrice).toBeNull();
    });

    it('登録時から開封済みを選択した場合、openedDate が設定可能で不要日付が null になること', () => {
      const bottle = createNewBottle({
        name: '最初から開封済み酒',
        category: 'ウイスキー',
        status: 'opened',
        openedDate: '2026-10-01',
      });

      expect(bottle.status).toBe('opened');
      expect(bottle.openedDate).toBe('2026-10-01');
      expect(bottle.finishedDate).toBeNull();
      expect(bottle.disposedDate).toBeNull();
    });
  });

  describe('getTodayDateString', () => {
    it('YYYY-MM-DD 形式の日付文字列を返すこと', () => {
      const date = new Date(2026, 9, 25); // 2026-10-25
      expect(getTodayDateString(date)).toBe('2026-10-25');
    });
  });

  describe('resolveTabAfterCreate', () => {
    it('状態に応じた遷移先タブと履歴サブタブを返すこと', () => {
      expect(resolveTabAfterCreate('unopened')).toEqual({ activeTab: 'inventory' });
      expect(resolveTabAfterCreate('opened')).toEqual({ activeTab: 'inventory' });
      expect(resolveTabAfterCreate('finished')).toEqual({
        activeTab: 'finished',
        historySubTab: 'finished',
      });
      expect(resolveTabAfterCreate('disposed')).toEqual({
        activeTab: 'finished',
        historySubTab: 'disposed',
      });
    });
  });

  describe('findDuplicateBottles (ヴィンテージ年・NV 重複判定)', () => {
    it('ワイン・スパークリングワインで年違いは nameMatches に、同年・NV一致は exactMatches に分類されること', () => {
      const wine2015 = createNewBottle({
        name: 'Dom Perignon',
        category: 'スパークリングワイン',
        status: 'unopened',
        volumeMl: 750,
        categoryAttributes: { vintageYear: 2015 },
      });
      const wine2018 = createNewBottle({
        name: 'Dom Perignon',
        category: 'スパークリングワイン',
        status: 'finished',
        finishedDate: '2026-10-01',
        volumeMl: 750,
        categoryAttributes: { vintageYear: 2018 },
      });
      const wineNv = createNewBottle({
        name: 'Dom Perignon',
        category: 'スパークリングワイン',
        status: 'opened',
        openedDate: '2026-11-01',
        volumeMl: 750,
        categoryAttributes: { vintageYear: null },
      });

      const res2015 = findDuplicateBottles([wine2015, wine2018, wineNv], {
        name: '  Dom   Perignon ',
        category: 'スパークリングワイン',
        volumeMl: 750,
        vintageYear: 2015,
      });
      expect(res2015.exactMatches.map((b) => b.id)).toEqual([wine2015.id]);
      expect(res2015.nameMatches).toHaveLength(3);
      expect(res2015.breakdown).toEqual({ inventory: 2, finished: 1, disposed: 0 });

      const resNv = findDuplicateBottles([wine2015, wine2018, wineNv], {
        name: 'Dom Perignon',
        category: 'スパークリングワイン',
        volumeMl: 750,
        vintageYear: null,
      });
      expect(resNv.exactMatches.map((b) => b.id)).toEqual([wineNv.id]);
      expect(resNv.nameMatches).toHaveLength(3);
    });
  });
});

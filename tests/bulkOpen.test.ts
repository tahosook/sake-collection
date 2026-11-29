import { describe, it, expect } from 'vitest';
import {
  isBottleBulkOpenEligible,
  validateBulkOpenedDate,
  sanitizeSelectedBottleIds,
  getGroupSelectionSummary,
  toggleBottleSelection,
  toggleGroupUnopenedSelection,
  selectAllEligibleBottles,
  resolveSelectedBottlesForPreview,
  prepareBulkOpenBottles,
} from '../src/domain/bulkOpen';
import { createNewBottle, getTodayDateString } from '../src/domain/bottleUtils';
import { groupBottlesForDisplay } from '../src/domain/sortAndGroup';
import { validateBottleRecord } from '../src/domain/validation';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';
import { BottleRecord } from '../src/types/sake';

describe('bulkOpen ドメインロジックテスト', () => {
  const unopened1 = createNewBottle(
    {
      name: 'テスト純米酒 A',
      category: '日本酒',
      status: 'unopened',
      volumeMl: 720,
      purchaseInfo: {
        purchaseDate: '2026-10-10',
        purchasePlace: '地酒専門店',
        purchasePriceYen: 3200,
      },
      referencePrice: {
        estimatedPriceYen: 3500,
        fetchedDate: '2026-10-10',
        note: '720ml参考価格',
      },
      tastingNote: '冷蔵保管中',
      photoIds: ['11111111-1111-4111-8111-111111111111'],
      primaryPhotoId: '11111111-1111-4111-8111-111111111111',
      userEditedFields: ['name'],
    },
    { id: 'aaaaaaaa-0001-4000-8000-000000000001', nowIso: '2026-10-10T10:00:00.000Z' }
  );

  const unopened2 = createNewBottle(
    {
      name: 'テスト純米酒 A',
      category: '日本酒',
      status: 'unopened',
      volumeMl: 720,
      purchaseInfo: { purchaseDate: '2026-10-15' },
    },
    { id: 'aaaaaaaa-0001-4000-8000-000000000002', nowIso: '2026-10-15T10:00:00.000Z' }
  );

  const openedInSameGroup = createNewBottle(
    {
      name: 'テスト純米酒 A',
      category: '日本酒',
      status: 'opened',
      openedDate: '2026-10-20',
      volumeMl: 720,
    },
    { id: 'aaaaaaaa-0001-4000-8000-000000000003', nowIso: '2026-10-20T10:00:00.000Z' }
  );

  const unopenedOther = createNewBottle(
    {
      name: 'テストモルト B',
      category: 'ウイスキー',
      status: 'unopened',
      volumeMl: 700,
      purchaseInfo: { purchaseDate: '2026-10-22' },
    },
    { id: 'aaaaaaaa-0002-4000-8000-000000000001', nowIso: '2026-10-22T10:00:00.000Z' }
  );

  const openedOther = createNewBottle(
    {
      name: 'テストワイン C',
      category: 'ワイン',
      status: 'opened',
      openedDate: '2026-10-05',
      volumeMl: 750,
    },
    { id: 'aaaaaaaa-0003-4000-8000-000000000001', nowIso: '2026-10-05T10:00:00.000Z' }
  );

  const finishedBottle = createNewBottle(
    {
      name: '飲み切り済み D',
      category: '焼酎',
      status: 'finished',
      openedDate: '2026-09-01',
      finishedDate: '2026-09-20',
    },
    { id: 'aaaaaaaa-0004-4000-8000-000000000001', nowIso: '2026-09-20T10:00:00.000Z' }
  );

  const disposedBottle = createNewBottle(
    {
      name: '手放した E',
      category: 'ジン',
      status: 'disposed',
      disposedDate: '2026-09-25',
    },
    { id: 'aaaaaaaa-0005-4000-8000-000000000001', nowIso: '2026-09-25T10:00:00.000Z' }
  );

  const deletedUnopened: BottleRecord = {
    ...createNewBottle(
      {
        name: '削除済み未開封 F',
        category: 'ビール',
        status: 'unopened',
      },
      { id: 'aaaaaaaa-0006-4000-8000-000000000001', nowIso: '2026-09-28T10:00:00.000Z' }
    ),
    deleted: true,
  };

  describe('isBottleBulkOpenEligible', () => {
    it('unopened かつ deleted === false の場合のみ true を返すこと', () => {
      expect(isBottleBulkOpenEligible(unopened1)).toBe(true);
      expect(isBottleBulkOpenEligible(openedInSameGroup)).toBe(false);
      expect(isBottleBulkOpenEligible(finishedBottle)).toBe(false);
      expect(isBottleBulkOpenEligible(disposedBottle)).toBe(false);
      expect(isBottleBulkOpenEligible(deletedUnopened)).toBe(false);
    });
  });

  describe('validateBulkOpenedDate', () => {
    it('null / undefined / 空文字 / 空白のみは開封日未設定（null）として有効と判定すること', () => {
      expect(validateBulkOpenedDate(null)).toEqual({ valid: true, normalizedDate: null });
      expect(validateBulkOpenedDate(undefined)).toEqual({ valid: true, normalizedDate: null });
      expect(validateBulkOpenedDate('')).toEqual({ valid: true, normalizedDate: null });
      expect(validateBulkOpenedDate('   ')).toEqual({ valid: true, normalizedDate: null });
    });

    it('実在する YYYY-MM-DD 日付はトリム済みで有効と判定すること', () => {
      expect(validateBulkOpenedDate('2026-11-29')).toEqual({
        valid: true,
        normalizedDate: '2026-11-29',
      });
      expect(validateBulkOpenedDate(' 2024-02-29 ')).toEqual({
        valid: true,
        normalizedDate: '2024-02-29',
      });
    });

    it('実在しない暦日や不正フォーマットは無効と判定すること', () => {
      expect(validateBulkOpenedDate('2026-02-30').valid).toBe(false);
      expect(validateBulkOpenedDate('2026-04-31').valid).toBe(false);
      expect(validateBulkOpenedDate('2026/11/29').valid).toBe(false);
      expect(validateBulkOpenedDate('invalid-date').valid).toBe(false);
    });
  });

  describe('選択状態操作・グループサマリー', () => {
    it('toggleBottleSelection は未開封のみイミュータブルに追加・解除し、対象外ボトルは無視すること', () => {
      const initial = new Set<string>();
      const added = toggleBottleSelection(initial, unopened1);
      expect(initial.size).toBe(0);
      expect(added.has(unopened1.id)).toBe(true);

      const removed = toggleBottleSelection(added, unopened1);
      expect(removed.has(unopened1.id)).toBe(false);

      const ignoredOpened = toggleBottleSelection(added, openedInSameGroup);
      expect(Array.from(ignoredOpened)).toEqual([unopened1.id]);

      const ignoredDeleted = toggleBottleSelection(added, deletedUnopened);
      expect(Array.from(ignoredDeleted)).toEqual([unopened1.id]);
    });

    it('getGroupSelectionSummary が混在グループと全開封済みグループを正しく集計すること', () => {
      const groups = groupBottlesForDisplay([
        unopened1,
        unopened2,
        openedInSameGroup,
        openedOther,
      ]);
      const mixedGroup = groups.find((g) => g.name === 'テスト純米酒 A')!;
      const openedOnlyGroup = groups.find((g) => g.name === 'テストワイン C')!;

      const summaryPartial = getGroupSelectionSummary(
        mixedGroup,
        new Set([unopened1.id, openedInSameGroup.id])
      );
      expect(summaryPartial).toEqual({
        totalCount: 3,
        unopenedCount: 2,
        selectedCount: 1,
        isSelectable: true,
        isAllUnopenedSelected: false,
      });

      const summaryAll = getGroupSelectionSummary(
        mixedGroup,
        new Set([unopened1.id, unopened2.id])
      );
      expect(summaryAll).toEqual({
        totalCount: 3,
        unopenedCount: 2,
        selectedCount: 2,
        isSelectable: true,
        isAllUnopenedSelected: true,
      });

      const summaryOpenedOnly = getGroupSelectionSummary(openedOnlyGroup, new Set());
      expect(summaryOpenedOnly).toEqual({
        totalCount: 1,
        unopenedCount: 0,
        selectedCount: 0,
        isSelectable: false,
        isAllUnopenedSelected: false,
      });
    });

    it('toggleGroupUnopenedSelection はグループの未開封のみ全選択／全解除し他グループの選択を維持すること', () => {
      const groups = groupBottlesForDisplay([
        unopened1,
        unopened2,
        openedInSameGroup,
        unopenedOther,
      ]);
      const mixedGroup = groups.find((g) => g.name === 'テスト純米酒 A')!;

      // 他グループが選択された状態で部分選択 → グループ内の未開封をすべて選択
      const withPartial = new Set([unopened1.id, unopenedOther.id]);
      const afterSelectAll = toggleGroupUnopenedSelection(withPartial, mixedGroup);
      expect(afterSelectAll.has(unopened1.id)).toBe(true);
      expect(afterSelectAll.has(unopened2.id)).toBe(true);
      expect(afterSelectAll.has(openedInSameGroup.id)).toBe(false);
      expect(afterSelectAll.has(unopenedOther.id)).toBe(true);

      // グループの未開封が全選択済み → グループ内のみ解除（他グループは残る）
      const afterDeselect = toggleGroupUnopenedSelection(afterSelectAll, mixedGroup);
      expect(afterDeselect.has(unopened1.id)).toBe(false);
      expect(afterDeselect.has(unopened2.id)).toBe(false);
      expect(afterDeselect.has(unopenedOther.id)).toBe(true);
    });

    it('selectAllEligibleBottles と sanitizeSelectedBottleIds が仕様通り動作すること', () => {
      const existing = new Set([unopenedOther.id, 'non-existent-id', openedOther.id]);
      const added = selectAllEligibleBottles(existing, [
        unopened1,
        openedInSameGroup,
        deletedUnopened,
      ]);
      expect(added.has(unopenedOther.id)).toBe(true);
      expect(added.has(unopened1.id)).toBe(true);
      expect(added.has(openedInSameGroup.id)).toBe(false);
      expect(added.has(deletedUnopened.id)).toBe(false);

      const sanitized = sanitizeSelectedBottleIds(added, [
        unopened1,
        unopenedOther,
        openedOther,
        deletedUnopened,
      ]);
      expect(Array.from(sanitized).sort()).toEqual([unopened1.id, unopenedOther.id].sort());
    });
  });

  describe('resolveSelectedBottlesForPreview', () => {
    it('選択済みの未開封ボトルのみを compareBottles 順で返すこと', () => {
      const selected = new Set([
        unopenedOther.id,
        unopened1.id,
        openedOther.id,
        deletedUnopened.id,
      ]);
      const preview = resolveSelectedBottlesForPreview(
        [unopenedOther, openedOther, deletedUnopened, unopened1],
        selected
      );
      // 日本酒 (unopened1) がウイスキー (unopenedOther) より先になる
      expect(preview.map((b) => b.id)).toEqual([unopened1.id, unopenedOther.id]);
    });
  });

  describe('prepareBulkOpenBottles', () => {
    it('複数未開封ボトルを指定日付で一括開封でき、スキーマ検証と付帯情報の保持を満たすこと', () => {
      const all = [unopened1, unopened2, unopenedOther];
      const result = prepareBulkOpenBottles(all, [unopened1.id, unopenedOther.id], {
        openedDate: '2026-11-25',
        nowIso: '2026-11-29T01:00:00.000Z',
      });

      expect(result.skippedIds).toEqual([]);
      expect(result.updatedBottles).toHaveLength(2);

      const updated1 = result.updatedBottles[0]!;
      expect(updated1.id).toBe(unopened1.id);
      expect(updated1.status).toBe('opened');
      expect(updated1.openedDate).toBe('2026-11-25');
      expect(updated1.finishedDate).toBeNull();
      expect(updated1.disposedDate).toBeNull();
      expect(updated1.updatedAt).toBe('2026-11-29T01:00:00.000Z');
      // 付帯情報が完全保持されていること
      expect(updated1.purchaseInfo).toEqual(unopened1.purchaseInfo);
      expect(updated1.referencePrice).toEqual(unopened1.referencePrice);
      expect(updated1.photoIds).toEqual(unopened1.photoIds);
      expect(updated1.primaryPhotoId).toBe(unopened1.primaryPhotoId);
      expect(updated1.tastingNote).toBe(unopened1.tastingNote);
      expect(updated1.userEditedFields).toEqual(unopened1.userEditedFields);

      // 同一銘柄の2本目 (unopened2) は対象外なのでイミュータブルのまま
      expect(unopened1.status).toBe('unopened');
      expect(unopened1.openedDate).toBeNull();
      expect(unopened2.status).toBe('unopened');

      for (const b of result.updatedBottles) {
        expect(validateBottleRecord(b).success).toBe(true);
      }
    });

    it('openedDate に null を指定すると openedDate: null で開封済みとなりスキーマ検証を通ること', () => {
      const result = prepareBulkOpenBottles([unopened1], [unopened1.id], {
        openedDate: null,
        nowIso: '2026-11-29T02:00:00.000Z',
      });

      expect(result.updatedBottles).toHaveLength(1);
      expect(result.updatedBottles[0]?.status).toBe('opened');
      expect(result.updatedBottles[0]?.openedDate).toBeNull();
      expect(validateBottleRecord(result.updatedBottles[0]).success).toBe(true);
    });

    it('openedDate を省略すると当日日付（YYYY-MM-DD）が設定されること', () => {
      const today = getTodayDateString();
      const result = prepareBulkOpenBottles([unopened1], [unopened1.id], {
        nowIso: '2026-11-29T03:00:00.000Z',
      });

      expect(result.updatedBottles[0]?.status).toBe('opened');
      expect(result.updatedBottles[0]?.openedDate).toBe(today);
    });

    it('不正な日付文字列を渡した場合は例外を送出すること', () => {
      expect(() =>
        prepareBulkOpenBottles([unopened1], [unopened1.id], {
          openedDate: '2026-02-30',
        })
      ).toThrow();
      expect(() =>
        prepareBulkOpenBottles([unopened1], [unopened1.id], {
          openedDate: '',
        })
      ).toThrow();
    });

    it('重複ID・未存在ID・既開封・飲み切り・手放した・削除済み混在時は未開封のみ1回更新し他をスキップすること', () => {
      const all = [
        unopened1,
        openedInSameGroup,
        finishedBottle,
        disposedBottle,
        deletedUnopened,
      ];
      const result = prepareBulkOpenBottles(
        all,
        [
          unopened1.id,
          unopened1.id, // 重複
          openedInSameGroup.id,
          finishedBottle.id,
          disposedBottle.id,
          deletedUnopened.id,
          '99999999-9999-4999-8999-999999999999', // 未存在
        ],
        {
          openedDate: '2026-11-29',
          nowIso: '2026-11-29T04:00:00.000Z',
        }
      );

      expect(result.updatedBottles.map((b) => b.id)).toEqual([unopened1.id]);
      expect(result.skippedIds).toEqual([
        openedInSameGroup.id,
        finishedBottle.id,
        disposedBottle.id,
        deletedUnopened.id,
        '99999999-9999-4999-8999-999999999999',
      ]);

      // 対象外レコードの updatedAt や日付が変化していないこと
      expect(openedInSameGroup.openedDate).toBe('2026-10-20');
      expect(openedInSameGroup.updatedAt).toBe('2026-10-20T10:00:00.000Z');
      expect(finishedBottle.updatedAt).toBe('2026-09-20T10:00:00.000Z');
    });

    it('サンプルデータの未開封ボトル群を一括開封しても全件がスキーマ検証をパスすること', () => {
      const sampleUnopenedIds = SAMPLE_BOTTLES.filter(isBottleBulkOpenEligible).map((b) => b.id);
      expect(sampleUnopenedIds.length).toBeGreaterThan(1);

      const result = prepareBulkOpenBottles(SAMPLE_BOTTLES, sampleUnopenedIds, {
        openedDate: '2026-11-29',
        nowIso: '2026-11-29T05:00:00.000Z',
      });

      expect(result.updatedBottles).toHaveLength(sampleUnopenedIds.length);
      for (const updated of result.updatedBottles) {
        expect(validateBottleRecord(updated).success).toBe(true);
      }
    });
  });
});

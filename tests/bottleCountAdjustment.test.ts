import { describe, it, expect } from 'vitest';
import {
  getInStockBottlesForGroup,
  getHistoryCountsForGroup,
  getMaxAllowedTotalCount,
  computeCountAdjustmentDeltas,
  calculateIndividualInfoScore,
  hasBottleIndividualDifferences,
  resolveCountAdjustmentTargets,
  buildAdditionTemplateFromGroup,
  buildBottleCountAdjustmentPlan,
  resolvePostCountAdjustmentView,
} from '../src/domain/bottleCountAdjustment';
import { createNewBottle, getTodayDateString } from '../src/domain/bottleUtils';
import { generateGroupKey } from '../src/domain/sortAndGroup';
import { validateBottleRecord } from '../src/domain/validation';
import { BottleRecord } from '../src/types/sake';

describe('bottleCountAdjustment ドメインロジックテスト', () => {
  const baseId = (n: number) => `bbbbbbbb-0001-4000-8000-00000000000${n}`;

  const unopenedOld = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'unopened',
      abv: 16,
      volumeMl: 720,
      categoryAttributes: { brewery: 'テスト酒造', specificName: '純米大吟醸' },
      purchaseInfo: {
        purchaseDate: '2026-10-01',
        purchasePlace: '百貨店',
        purchasePriceYen: 5500,
      },
      tastingNote: '贈答候補',
      wantToBuyAgain: true,
      description: {
        summary: '華やかな香り',
        tasteProfile: 'まろやか',
        background: '老舗蔵',
        servingSuggestion: '冷酒',
      },
      sources: [{ title: '公式', url: 'https://example.com/sake' }],
      referencePrice: {
        estimatedPriceYen: 5500,
        fetchedDate: '2026-10-01',
        note: '720ml',
      },
      photoIds: [
        '11111111-1111-4111-8111-111111111101',
        '11111111-1111-4111-8111-111111111102',
      ],
      primaryPhotoId: '11111111-1111-4111-8111-111111111102',
      userEditedFields: ['name', 'abv'],
    },
    { id: baseId(1), nowIso: '2026-10-01T10:00:00.000Z' }
  );

  const unopenedPlainNew = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'unopened',
      volumeMl: 720,
      purchaseInfo: { purchaseDate: '2026-10-20' },
    },
    { id: baseId(2), nowIso: '2026-10-20T10:00:00.000Z' }
  );

  const unopenedMid = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'unopened',
      volumeMl: 720,
      purchaseInfo: { purchaseDate: '2026-10-10' },
    },
    { id: baseId(3), nowIso: '2026-10-10T10:00:00.000Z' }
  );

  const openedDatedOld = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'opened',
      openedDate: '2026-10-05',
      volumeMl: 720,
      purchaseInfo: { purchaseDate: '2026-10-02', purchasePriceYen: 5200 },
    },
    { id: baseId(4), nowIso: '2026-10-02T10:00:00.000Z' }
  );

  const openedDatedNew = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'opened',
      openedDate: '2026-10-25',
      volumeMl: 720,
      purchaseInfo: { purchaseDate: '2026-10-15' },
    },
    { id: baseId(5), nowIso: '2026-10-15T10:00:00.000Z' }
  );

  const openedNoDate = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'opened',
      openedDate: null,
      volumeMl: 720,
      purchaseInfo: { purchaseDate: '2026-10-18' },
    },
    { id: baseId(6), nowIso: '2026-10-18T10:00:00.000Z' }
  );

  const groupKey = generateGroupKey(unopenedOld);

  const finishedSameGroup = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'finished',
      openedDate: '2026-09-01',
      finishedDate: '2026-09-10',
      volumeMl: 720,
    },
    { id: baseId(7), nowIso: '2026-09-10T10:00:00.000Z' }
  );

  const disposedSameGroup = createNewBottle(
    {
      name: '純米大吟醸 調整テスト',
      category: '日本酒',
      status: 'disposed',
      disposedDate: '2026-09-12',
      volumeMl: 720,
    },
    { id: baseId(8), nowIso: '2026-09-12T10:00:00.000Z' }
  );

  const deletedSameGroup: BottleRecord = {
    ...createNewBottle(
      {
        name: '純米大吟醸 調整テスト',
        category: '日本酒',
        status: 'unopened',
        volumeMl: 720,
      },
      { id: baseId(9), nowIso: '2026-09-15T10:00:00.000Z' }
    ),
    deleted: true,
  };

  describe('在庫集計と境界ヘルパー', () => {
    it('getInStockBottlesForGroup が未開封・開封済みかつ未削除のみを抽出し、飲み切り・手放した・別容量・別ヴィンテージを除外すること', () => {
      const otherVolume = createNewBottle(
        { name: '純米大吟醸 調整テスト', category: '日本酒', volumeMl: 1800 },
        { id: 'cccccccc-0001-4000-8000-000000000001', nowIso: '2026-10-01T10:00:00.000Z' }
      );
      const wine2020 = createNewBottle(
        {
          name: 'ドメーヌ・テスト',
          category: 'ワイン',
          volumeMl: 750,
          categoryAttributes: { vintageYear: 2020 },
        },
        { id: 'cccccccc-0002-4000-8000-000000000001', nowIso: '2026-10-01T10:00:00.000Z' }
      );
      const wine2021 = createNewBottle(
        {
          name: 'ドメーヌ・テスト',
          category: 'ワイン',
          volumeMl: 750,
          categoryAttributes: { vintageYear: 2021 },
        },
        { id: 'cccccccc-0002-4000-8000-000000000002', nowIso: '2026-10-01T10:00:00.000Z' }
      );

      const all = [
        unopenedOld,
        openedDatedOld,
        finishedSameGroup,
        disposedSameGroup,
        deletedSameGroup,
        otherVolume,
        wine2020,
        wine2021,
      ];

      const inStock = getInStockBottlesForGroup(all, groupKey);
      expect(inStock.map((b) => b.id)).toEqual([openedDatedOld.id, unopenedOld.id]);

      const wine2020Stock = getInStockBottlesForGroup(all, generateGroupKey(wine2020));
      expect(wine2020Stock.map((b) => b.id)).toEqual([wine2020.id]);
    });

    it('getHistoryCountsForGroup が飲み切り・手放したの未削除件数のみを集計すること', () => {
      const deletedFinished: BottleRecord = {
        ...finishedSameGroup,
        id: 'dddddddd-0001-4000-8000-000000000001',
        deleted: true,
      };
      const counts = getHistoryCountsForGroup(
        [unopenedOld, finishedSameGroup, disposedSameGroup, deletedFinished, deletedSameGroup],
        groupKey
      );
      expect(counts).toEqual({ finished: 1, disposed: 1 });
    });

    it('getMaxAllowedTotalCount が通常上限99と1回あたり+20上限を守り、100本超の既存在庫でも現在値以上を維持すること', () => {
      expect(getMaxAllowedTotalCount(3)).toBe(23);
      expect(getMaxAllowedTotalCount(85)).toBe(99);
      expect(getMaxAllowedTotalCount(105)).toBe(105);
    });
  });

  describe('computeCountAdjustmentDeltas (最小差分分解・全9パターン)', () => {
    it('ΔT=0, ΔO=0 (変更なし)', () => {
      expect(computeCountAdjustmentDeltas(2, 1, 3, 1)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
    });

    it('ΔT=0, ΔO>0 (既存未開封を開封)', () => {
      expect(computeCountAdjustmentDeltas(2, 1, 3, 2)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 0,
        openExistingCount: 1,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
    });

    it('ΔT=0, ΔO<0 (既存開封済みを未開封へ戻す)', () => {
      expect(computeCountAdjustmentDeltas(1, 2, 3, 1)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 1,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
    });

    it('ΔT>0, ΔO=0 (新規未開封を追加)', () => {
      expect(computeCountAdjustmentDeltas(1, 1, 4, 1)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 2,
      });
    });

    it('ΔT>0, ΔO>0 (既存未開封の開封＋新規開封追加＋新規未開封追加)', () => {
      expect(computeCountAdjustmentDeltas(1, 0, 3, 2)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 0,
        openExistingCount: 1,
        addOpenedCount: 1,
        addUnopenedCount: 1,
      });
      expect(computeCountAdjustmentDeltas(0, 1, 4, 2)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 1,
        addUnopenedCount: 2,
      });
    });

    it('ΔT>0, ΔO<0 (開封戻し＋新規未開封追加)', () => {
      expect(computeCountAdjustmentDeltas(0, 2, 3, 1)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 1,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 1,
      });
    });

    it('ΔT<0, ΔO=0 (未開封のみ削減)', () => {
      expect(computeCountAdjustmentDeltas(2, 1, 2, 1)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 1,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
    });

    it('ΔT<0, ΔO<0 (開封済み削減優先＋必要に応じて未開封削減または未開封戻し)', () => {
      // (U0=2, O0=1) -> (T1=2, O1=0): 開封済み1本のみ削減、未開封2本は無傷
      expect(computeCountAdjustmentDeltas(2, 1, 2, 0)).toEqual({
        removeOpenedCount: 1,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
      // (U0=2, O0=2) -> (T1=1, O1=0): 開封済み2本＋未開封1本を削減
      expect(computeCountAdjustmentDeltas(2, 2, 1, 0)).toEqual({
        removeOpenedCount: 2,
        removeUnopenedCount: 1,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
      // (U0=0, O0=3) -> (T1=2, O1=1): 開封済み1本削減＋開封済み1本を未開封戻し
      expect(computeCountAdjustmentDeltas(0, 3, 2, 1)).toEqual({
        removeOpenedCount: 1,
        removeUnopenedCount: 0,
        revertToUnopenedCount: 1,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
    });

    it('ΔT<0, ΔO>0 (未開封削減＋残り未開封の開封)', () => {
      expect(computeCountAdjustmentDeltas(3, 0, 2, 1)).toEqual({
        removeOpenedCount: 0,
        removeUnopenedCount: 1,
        revertToUnopenedCount: 0,
        openExistingCount: 1,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });
    });

    it('0本への削減が可能であり、不正な目標値や上限超過は例外を送出すること', () => {
      expect(computeCountAdjustmentDeltas(1, 2, 0, 0)).toEqual({
        removeOpenedCount: 2,
        removeUnopenedCount: 1,
        revertToUnopenedCount: 0,
        openExistingCount: 0,
        addOpenedCount: 0,
        addUnopenedCount: 0,
      });

      expect(() => computeCountAdjustmentDeltas(1, 0, -1, 0)).toThrow();
      expect(() => computeCountAdjustmentDeltas(1, 0, 2, -1)).toThrow();
      expect(() => computeCountAdjustmentDeltas(1, 0, 2, 3)).toThrow();
      expect(() => computeCountAdjustmentDeltas(1, 0, 1.5, 0)).toThrow();
      expect(() => computeCountAdjustmentDeltas(1, 0, 22, 0)).toThrow();
    });
  });

  describe('対象ボトル自動選定と個体差判定', () => {
    it('削除モードでは個別情報保護スコア昇順→LIFOで対象を選定すること', () => {
      expect(calculateIndividualInfoScore(unopenedPlainNew)).toBeLessThan(
        calculateIndividualInfoScore(unopenedOld)
      );

      // 同一スコア（情報なし）の2本で作成日時の新しい方 (unopenedPlainNew) が優先削除されること
      const unopenedPlainOlder = createNewBottle(
        {
          name: '純米大吟醸 調整テスト',
          category: '日本酒',
          status: 'unopened',
          volumeMl: 720,
          purchaseInfo: { purchaseDate: '2026-10-05' },
        },
        { id: 'eeeeeeee-0001-4000-8000-000000000001', nowIso: '2026-10-05T10:00:00.000Z' }
      );

      const preview = resolveCountAdjustmentTargets(
        [unopenedOld, unopenedPlainOlder, unopenedPlainNew],
        { targetTotal: 2, targetOpened: 0, removalMode: 'delete' }
      );
      expect(preview.removeUnopenedIds).toEqual([unopenedPlainNew.id]);
    });

    it('飲み切り/手放したモードでは開封済みが古い開封日順(null後ろ)、未開封が古い購入日順(FIFO)で選定されること', () => {
      const preview = resolveCountAdjustmentTargets(
        [unopenedPlainNew, unopenedOld, openedDatedNew, openedNoDate, openedDatedOld],
        { targetTotal: 3, targetOpened: 1, removalMode: 'finished' }
      );
      // total 5 -> 3, opened 3 -> 1: removeOpened=2 (openedDatedOld, openedDatedNew), removeUnopened=0
      expect(preview.removeOpenedIds).toEqual([openedDatedOld.id, openedDatedNew.id]);

      const previewUnopened = resolveCountAdjustmentTargets(
        [unopenedPlainNew, unopenedMid, unopenedOld],
        { targetTotal: 1, targetOpened: 0, removalMode: 'disposed' }
      );
      expect(previewUnopened.removeUnopenedIds).toEqual([unopenedOld.id, unopenedMid.id]);
    });

    it('未開封戻しでは openedDate === null が最優先、次に開封日が新しい順で選定されること', () => {
      const preview = resolveCountAdjustmentTargets(
        [openedDatedOld, openedDatedNew, openedNoDate],
        { targetTotal: 3, targetOpened: 1 }
      );
      expect(preview.revertToUnopenedIds).toEqual([openedNoDate.id, openedDatedNew.id]);
      expect(preview.revertedWithOpenedDateCount).toBe(1);
    });

    it('複合変更時（removeUnopened + openExisting / removeOpened + revertToUnopened）で対象集合が排他的であること', () => {
      const pUnopened = resolveCountAdjustmentTargets(
        [unopenedOld, unopenedMid, unopenedPlainNew],
        { targetTotal: 2, targetOpened: 1, removalMode: 'finished' }
      );
      expect(pUnopened.removeUnopenedIds).toEqual([unopenedOld.id]);
      expect(pUnopened.openExistingIds).toEqual([unopenedMid.id]);
      expect(
        pUnopened.removeUnopenedIds.some((id) => pUnopened.openExistingIds.includes(id))
      ).toBe(false);

      const pOpened = resolveCountAdjustmentTargets(
        [openedDatedOld, openedDatedNew, openedNoDate],
        { targetTotal: 2, targetOpened: 1, removalMode: 'finished' }
      );
      expect(pOpened.removeOpenedIds).toEqual([openedDatedOld.id]);
      expect(pOpened.revertToUnopenedIds).toEqual([openedNoDate.id]);
      expect(
        pOpened.removeOpenedIds.some((id) => pOpened.revertToUnopenedIds.includes(id))
      ).toBe(false);
    });

    it('targetOverrides の妥当性検証（有効差し替え／不正・重複・別状態・排他違反の拒否）が機能すること', () => {
      const preview = resolveCountAdjustmentTargets(
        [unopenedOld, unopenedMid, unopenedPlainNew],
        {
          targetTotal: 2,
          targetOpened: 1,
          removalMode: 'finished',
          targetOverrides: {
            removeUnopenedIds: [unopenedPlainNew.id],
            openExistingIds: [unopenedOld.id],
          },
        }
      );
      expect(preview.removeUnopenedIds).toEqual([unopenedPlainNew.id]);
      expect(preview.openExistingIds).toEqual([unopenedOld.id]);

      // 排他違反（同じIDを指定）
      expect(() =>
        resolveCountAdjustmentTargets([unopenedOld, unopenedMid, unopenedPlainNew], {
          targetTotal: 2,
          targetOpened: 1,
          targetOverrides: {
            removeUnopenedIds: [unopenedOld.id],
            openExistingIds: [unopenedOld.id],
          },
        })
      ).toThrow();

      // 存在しないID・本数不一致
      expect(() =>
        resolveCountAdjustmentTargets([unopenedOld, unopenedMid], {
          targetTotal: 1,
          targetOpened: 0,
          targetOverrides: { removeUnopenedIds: ['non-existent-id'] },
        })
      ).toThrow();
      expect(() =>
        resolveCountAdjustmentTargets([unopenedOld, unopenedMid], {
          targetTotal: 1,
          targetOpened: 0,
          targetOverrides: { removeUnopenedIds: [unopenedOld.id, unopenedMid.id] },
        })
      ).toThrow();
    });

    it('hasBottleIndividualDifferences が同一まとめ買い群で false、個体差あり群で true を返すこと', () => {
      const identical1 = createNewBottle(
        {
          name: 'まとめ買い酒',
          category: '日本酒',
          purchaseInfo: { purchaseDate: '2026-11-01', purchasePriceYen: 2000 },
        },
        { id: 'ffffffff-0001-4000-8000-000000000001', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      const identical2 = createNewBottle(
        {
          name: 'まとめ買い酒',
          category: '日本酒',
          purchaseInfo: { purchaseDate: '2026-11-01', purchasePriceYen: 2000 },
        },
        { id: 'ffffffff-0001-4000-8000-000000000002', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      expect(hasBottleIndividualDifferences([identical1, identical2], false)).toBe(false);
      expect(hasBottleIndividualDifferences([unopenedOld, unopenedPlainNew], false)).toBe(true);
    });
  });

  describe('テンプレート生成と実行計画構築 (buildBottleCountAdjustmentPlan)', () => {
    it('増加時に銘柄共通項目・代表写真1枚のみをクローンし、購入情報・メモ・編集保護をリセットすること', () => {
      // primaryBottle (openedNoDate) に写真・解説がない場合でもグループ内の別個体 (unopenedOld) から補完される
      const template = buildAdditionTemplateFromGroup([openedNoDate, unopenedOld]);
      expect(template.name).toBe(unopenedOld.name);
      expect(template.abv).toBe(16);
      expect(template.description).toEqual(unopenedOld.description);
      expect(template.sourcePrimaryPhotoId).toBe('11111111-1111-4111-8111-111111111102');

      const plan = buildBottleCountAdjustmentPlan(
        [unopenedOld],
        {
          groupKey,
          targetTotal: 3,
          targetOpened: 2,
          openedDate: '2026-11-29',
        },
        { nowIso: '2026-11-29T09:00:00.000Z' }
      );

      expect(plan.updatedBottles).toHaveLength(1);
      expect(plan.updatedBottles[0]?.status).toBe('opened');
      expect(plan.updatedBottles[0]?.openedDate).toBe('2026-11-29');
      expect(plan.addedBottles).toHaveLength(2);
      expect(plan.photosToClone).toHaveLength(2);
      for (const added of plan.addedBottles) {
        expect(added.id).not.toBe(unopenedOld.id);
        expect(generateGroupKey(added)).toBe(groupKey);
        expect(added.purchaseInfo).toEqual({
          purchaseDate: null,
          purchasePlace: '',
          purchasePriceYen: null,
        });
        expect(added.tastingNote).toBe('');
        expect(added.wantToBuyAgain).toBe(false);
        expect(added.userEditedFields).toEqual([]);
        // 元は2枚だが代表写真1枚のみクローンされる
        expect(added.photoIds).toHaveLength(1);
        expect(added.primaryPhotoId).toBe(added.photoIds[0]);
        expect(validateBottleRecord(added).success).toBe(true);
      }

      const addedOpened = plan.addedBottles.filter((b) => b.status === 'opened');
      const addedUnopened = plan.addedBottles.filter((b) => b.status === 'unopened');
      expect(addedOpened).toHaveLength(1);
      expect(addedOpened[0]?.openedDate).toBe('2026-11-29');
      expect(addedUnopened).toHaveLength(1);
      expect(addedUnopened[0]?.openedDate).toBeNull();
    });

    it('未開封戻し時に openedDate/finishedDate/disposedDate がすべて null にクリアされスキーマ検証を通ること', () => {
      const plan = buildBottleCountAdjustmentPlan(
        [openedDatedOld],
        {
          groupKey,
          targetTotal: 1,
          targetOpened: 0,
        },
        { nowIso: '2026-11-29T10:00:00.000Z' }
      );

      expect(plan.updatedBottles).toHaveLength(1);
      const reverted = plan.updatedBottles[0]!;
      expect(reverted.status).toBe('unopened');
      expect(reverted.openedDate).toBeNull();
      expect(reverted.finishedDate).toBeNull();
      expect(reverted.disposedDate).toBeNull();
      expect(reverted.updatedAt).toBe('2026-11-29T10:00:00.000Z');
      expect(validateBottleRecord(reverted).success).toBe(true);
      // 元オブジェクトは不変
      expect(openedDatedOld.status).toBe('opened');
      expect(openedDatedOld.openedDate).toBe('2026-10-05');
    });

    it('飲み切り・手放した・削除の各モードで正しく遷移し、日付デフォルト・null・不正日付検証が機能すること', () => {
      const today = getTodayDateString();

      const planFinishedDefault = buildBottleCountAdjustmentPlan(
        [openedDatedOld, unopenedOld],
        {
          groupKey,
          targetTotal: 1,
          targetOpened: 1,
          removalMode: 'finished',
        },
        { nowIso: '2026-11-29T11:00:00.000Z' }
      );
      expect(planFinishedDefault.updatedBottles[0]?.status).toBe('finished');
      expect(planFinishedDefault.updatedBottles[0]?.finishedDate).toBe(today);
      expect(validateBottleRecord(planFinishedDefault.updatedBottles[0]).success).toBe(true);

      const planDisposedNull = buildBottleCountAdjustmentPlan(
        [openedDatedOld, unopenedOld],
        {
          groupKey,
          targetTotal: 1,
          targetOpened: 0,
          removalMode: 'disposed',
          removalDate: null,
        },
        { nowIso: '2026-11-29T11:00:00.000Z' }
      );
      expect(planDisposedNull.updatedBottles[0]?.status).toBe('disposed');
      expect(planDisposedNull.updatedBottles[0]?.disposedDate).toBeNull();
      expect(validateBottleRecord(planDisposedNull.updatedBottles[0]).success).toBe(true);

      const planDelete = buildBottleCountAdjustmentPlan(
        [openedDatedOld, unopenedOld],
        {
          groupKey,
          targetTotal: 1,
          targetOpened: 1,
          removalMode: 'delete',
        },
        { nowIso: '2026-11-29T11:00:00.000Z' }
      );
      expect(planDelete.deletedBottles).toHaveLength(1);
      expect(planDelete.deletedBottles[0]?.deleted).toBe(true);
      expect(planDelete.deletedBottles[0]?.photoIds).toEqual([]);
      expect(planDelete.deletedBottles[0]?.primaryPhotoId).toBeNull();
      expect(validateBottleRecord(planDelete.deletedBottles[0]).success).toBe(true);

      // 不正日付は例外
      expect(() =>
        buildBottleCountAdjustmentPlan([unopenedOld], {
          groupKey,
          targetTotal: 1,
          targetOpened: 1,
          openedDate: '2026-02-30',
        })
      ).toThrow();
      expect(() =>
        buildBottleCountAdjustmentPlan([unopenedOld], {
          groupKey,
          targetTotal: 0,
          targetOpened: 0,
          removalMode: 'finished',
          removalDate: '2026-04-31',
        })
      ).toThrow();
    });

    it('楽観的同時実行チェックで expectedCurrentTotal / expectedCurrentOpened の不一致時に例外を送出すること', () => {
      expect(() =>
        buildBottleCountAdjustmentPlan([unopenedOld, openedDatedOld], {
          groupKey,
          targetTotal: 3,
          targetOpened: 1,
          expectedCurrentTotal: 1,
          expectedCurrentOpened: 1,
        })
      ).toThrow();

      expect(() =>
        buildBottleCountAdjustmentPlan([unopenedOld, openedDatedOld], {
          groupKey,
          targetTotal: 2,
          targetOpened: 2,
          expectedCurrentTotal: 2,
          expectedCurrentOpened: 0,
        })
      ).toThrow();
    });
  });

  describe('resolvePostCountAdjustmentView', () => {
    it('シート表示中で調整後も在庫2本以上かつフィルタに1本以上残る場合はシート継続＋sheet 通知になること', () => {
      const updatedOpened: BottleRecord = {
        ...unopenedPlainNew,
        status: 'opened',
        openedDate: '2026-11-10',
      };
      const view = resolvePostCountAdjustmentView({
        groupKey,
        inventoryBottles: [unopenedOld, unopenedPlainNew, openedDatedOld],
        filter: { query: '', category: 'all', status: 'all' },
        result: {
          plan: { deletedBottleIds: [openedDatedOld.id] },
          remainingInStockCount: 2,
          remainingOpenedCount: 1,
          updatedBottleMap: { [unopenedPlainNew.id]: updatedOpened },
        },
        selectedGroupKeyForSheet: groupKey,
        selectedBottleIdForDetail: null,
      });

      expect(view.keepSheetOpen).toBe(true);
      expect(view.keepDetailOpen).toBe(false);
      expect(view.noticeTarget).toBe('sheet');
      expect(view.notice).toContain('現在 2本');
      expect(view.notice).toContain('開封済み 1本');
    });

    it('シート表示中でも残在庫1本またはフィルタ該当0本になった場合はシートを閉じて inventory 通知になること', () => {
      const viewOneLeft = resolvePostCountAdjustmentView({
        groupKey,
        inventoryBottles: [unopenedOld, unopenedPlainNew],
        filter: { query: '', category: 'all', status: 'all' },
        result: {
          plan: { deletedBottleIds: [unopenedPlainNew.id] },
          remainingInStockCount: 1,
          remainingOpenedCount: 0,
          updatedBottleMap: {},
        },
        selectedGroupKeyForSheet: groupKey,
        selectedBottleIdForDetail: null,
      });
      expect(viewOneLeft.keepSheetOpen).toBe(false);
      expect(viewOneLeft.noticeTarget).toBe('inventory');

      const openedVersion: BottleRecord = {
        ...unopenedOld,
        status: 'opened',
        openedDate: '2026-11-10',
      };
      const viewFilteredOut = resolvePostCountAdjustmentView({
        groupKey,
        inventoryBottles: [unopenedOld, unopenedPlainNew],
        filter: { query: '', category: 'all', status: 'unopened' },
        result: {
          plan: { deletedBottleIds: [] },
          remainingInStockCount: 2,
          remainingOpenedCount: 2,
          updatedBottleMap: {
            [unopenedOld.id]: openedVersion,
            [unopenedPlainNew.id]: { ...unopenedPlainNew, status: 'opened', openedDate: '2026-11-10' },
          },
        },
        selectedGroupKeyForSheet: groupKey,
        selectedBottleIdForDetail: null,
      });
      expect(viewFilteredOut.keepSheetOpen).toBe(false);
      expect(viewFilteredOut.noticeTarget).toBe('inventory');
    });

    it('詳細表示中のボトルが削除または飲み切り/手放したへ移動した場合、詳細を閉じシート継続可否に応じた通知先を返すこと', () => {
      const movedToFinished: BottleRecord = {
        ...openedDatedOld,
        status: 'finished',
        finishedDate: '2026-11-10',
      };
      const viewToSheet = resolvePostCountAdjustmentView({
        groupKey,
        inventoryBottles: [unopenedOld, unopenedPlainNew, openedDatedOld],
        filter: { query: '', category: 'all', status: 'all' },
        result: {
          plan: { deletedBottleIds: [] },
          remainingInStockCount: 2,
          remainingOpenedCount: 0,
          updatedBottleMap: { [openedDatedOld.id]: movedToFinished },
        },
        selectedGroupKeyForSheet: groupKey,
        selectedBottleIdForDetail: openedDatedOld.id,
      });
      expect(viewToSheet.keepDetailOpen).toBe(false);
      expect(viewToSheet.keepSheetOpen).toBe(true);
      expect(viewToSheet.noticeTarget).toBe('sheet');

      const viewDeletedToInventory = resolvePostCountAdjustmentView({
        groupKey,
        inventoryBottles: [unopenedOld],
        filter: { query: '', category: 'all', status: 'all' },
        result: {
          plan: { deletedBottleIds: [unopenedOld.id] },
          remainingInStockCount: 0,
          remainingOpenedCount: 0,
          updatedBottleMap: {},
        },
        selectedGroupKeyForSheet: null,
        selectedBottleIdForDetail: unopenedOld.id,
      });
      expect(viewDeletedToInventory.keepDetailOpen).toBe(false);
      expect(viewDeletedToInventory.keepSheetOpen).toBe(false);
      expect(viewDeletedToInventory.noticeTarget).toBe('inventory');
    });

    it('詳細表示中のボトルが在庫のまま残った場合、詳細継続＋detail 通知となり、シート残存不可ならシートのみ閉じること', () => {
      const openedVersion: BottleRecord = {
        ...unopenedOld,
        status: 'opened',
        openedDate: '2026-11-10',
      };
      const view = resolvePostCountAdjustmentView({
        groupKey,
        inventoryBottles: [unopenedOld, unopenedPlainNew],
        filter: { query: '', category: 'all', status: 'all' },
        result: {
          plan: { deletedBottleIds: [unopenedPlainNew.id] },
          remainingInStockCount: 1,
          remainingOpenedCount: 1,
          updatedBottleMap: { [unopenedOld.id]: openedVersion },
        },
        selectedGroupKeyForSheet: groupKey,
        selectedBottleIdForDetail: unopenedOld.id,
      });
      expect(view.keepDetailOpen).toBe(true);
      expect(view.keepSheetOpen).toBe(false);
      expect(view.noticeTarget).toBe('detail');
    });
  });
});

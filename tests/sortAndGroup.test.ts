import { describe, it, expect } from 'vitest';
import {
  compareBottles,
  compareGroups,
  generateGroupKey,
  getEffectivePurchaseDate,
  groupBottlesForDisplay,
  isInStockBottle,
  normalizeSakeName,
  sortHistoryBottles,
  summarizeGroupReferencePrice,
} from '../src/domain/sortAndGroup';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';
import { WineAttributes, SparklingWineAttributes } from '../src/types/sake';
import { createNewBottle } from '../src/domain/bottleUtils';
import { collectListPrimaryPhotoIds } from '../src/domain/photoUtils';

describe('sortAndGroup ドメインロジックテスト', () => {
  describe('normalizeSakeName', () => {
    it('前後の空白を除去し、連続する空白を半角スペース1つに正規化すること', () => {
      expect(normalizeSakeName('  純米大吟醸   鳳凰  ')).toBe('純米大吟醸 鳳凰');
      expect(normalizeSakeName('\tChateau   Margaux\n')).toBe('Chateau Margaux');
    });
  });

  describe('getEffectivePurchaseDate', () => {
    it('purchaseDate が存在する場合はそれを返すこと', () => {
      const bottle = SAMPLE_BOTTLES.find((b) => b.purchaseInfo.purchaseDate !== null)!;
      expect(getEffectivePurchaseDate(bottle)).toBe(bottle.purchaseInfo.purchaseDate);
    });

    it('purchaseDate が null の場合は createdAt の YYYY-MM-DD 部分で代用すること', () => {
      const bottle = SAMPLE_BOTTLES.find((b) => b.purchaseInfo.purchaseDate === null)!;
      expect(bottle).toBeDefined();
      expect(getEffectivePurchaseDate(bottle)).toBe(bottle.createdAt.slice(0, 10));
    });
  });

  describe('generateGroupKey', () => {
    it('名前・種類・容量から一意なグループキーを生成すること', () => {
      const b1 = SAMPLE_BOTTLES.find((b) => b.name === '純米大吟醸 鳳凰' && b.status === 'opened')!;
      const b2 = SAMPLE_BOTTLES.find((b) => b.name === '純米大吟醸 鳳凰' && b.status === 'unopened')!;
      expect(generateGroupKey(b1)).toBe(generateGroupKey(b2));
      expect(generateGroupKey(b1)).toBe('日本酒::純米大吟醸 鳳凰::720ml::');
    });

    it('ワインの場合はヴィンテージ年を含め、年違いで別キーになること', () => {
      const w2018 = SAMPLE_BOTTLES.find(
        (b) => b.name === 'シャトー・グラン・レゼルヴ' &&
        (b.categoryAttributes as WineAttributes).vintageYear === 2018
      )!;
      const w2019 = SAMPLE_BOTTLES.find(
        (b) => b.name === 'シャトー・グラン・レゼルヴ' &&
        (b.categoryAttributes as WineAttributes).vintageYear === 2019
      )!;
      expect(w2018).toBeDefined();
      expect(w2019).toBeDefined();
      expect(generateGroupKey(w2018)).toBe('ワイン::シャトー・グラン・レゼルヴ::750ml::2018');
      expect(generateGroupKey(w2019)).toBe('ワイン::シャトー・グラン・レゼルヴ::750ml::2019');
      expect(generateGroupKey(w2018)).not.toBe(generateGroupKey(w2019));
    });

    it('スパークリングワインの場合はヴィンテージ年を含め、年違いおよびNV(null)で別キーになること', () => {
      const s2018 = SAMPLE_BOTTLES.find(
        (b) =>
          b.category === 'スパークリングワイン' &&
          (b.categoryAttributes as SparklingWineAttributes).vintageYear === 2018
      )!;
      const s2019 = SAMPLE_BOTTLES.find(
        (b) =>
          b.category === 'スパークリングワイン' &&
          (b.categoryAttributes as SparklingWineAttributes).vintageYear === 2019
      )!;
      const sNv = createNewBottle({
        name: 'シャンパーニュ・ミレジメ・ブリュット',
        category: 'スパークリングワイン',
        volumeMl: 750,
        categoryAttributes: { vintageYear: null },
      });

      expect(s2018).toBeDefined();
      expect(s2019).toBeDefined();
      expect(generateGroupKey(s2018)).toBe('スパークリングワイン::シャンパーニュ・ミレジメ・ブリュット::750ml::2018');
      expect(generateGroupKey(s2019)).toBe('スパークリングワイン::シャンパーニュ・ミレジメ・ブリュット::750ml::2019');
      expect(generateGroupKey(sNv)).toBe('スパークリングワイン::シャンパーニュ・ミレジメ・ブリュット::750ml::nv');
    });
  });

  describe('compareBottles (1本単位の並び順)', () => {
    it('1. 状態優先度: opened（開封済み）が unopened（未開封）より先に来ること', () => {
      const opened = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        status: 'opened',
        openedDate: '2026-10-01',
        purchaseInfo: { purchaseDate: '2026-09-01' },
      });
      const unopened = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        status: 'unopened',
        purchaseInfo: { purchaseDate: '2026-11-01' }, // 購入日は新しいが未開封
      });

      expect(compareBottles(opened, unopened)).toBeLessThan(0);
      expect(compareBottles(unopened, opened)).toBeGreaterThan(0);
    });

    it('2. 種類順: SAKE_CATEGORIES の記載順（日本酒 → ワイン → スパークリングワイン → ウイスキー... → 梅酒・果実酒 → その他）に従うこと', () => {
      const sake = createNewBottle({ name: '酒', category: '日本酒', status: 'unopened' });
      const wine = createNewBottle({ name: '酒', category: 'ワイン', status: 'unopened' });
      const sparkling = createNewBottle({ name: '酒', category: 'スパークリングワイン', status: 'unopened' });
      const whisky = createNewBottle({ name: '酒', category: 'ウイスキー', status: 'unopened' });
      const vodka = createNewBottle({ name: '酒', category: 'ウォッカ', status: 'unopened' });
      const fruitLiqueur = createNewBottle({ name: '酒', category: '梅酒・果実酒', status: 'unopened' });
      const other = createNewBottle({ name: '酒', category: 'その他', status: 'unopened' });

      expect(compareBottles(sake, wine)).toBeLessThan(0);
      expect(compareBottles(wine, sparkling)).toBeLessThan(0);
      expect(compareBottles(sparkling, whisky)).toBeLessThan(0);
      expect(compareBottles(whisky, sake)).toBeGreaterThan(0);
      expect(compareBottles(vodka, fruitLiqueur)).toBeLessThan(0);
      expect(compareBottles(fruitLiqueur, other)).toBeLessThan(0);
    });

    it('3. 有効購入日: 新しい日付が上（降順）に来ること', () => {
      const older = createNewBottle({
        name: '酒',
        category: '日本酒',
        status: 'unopened',
        purchaseInfo: { purchaseDate: '2026-01-01' },
      });
      const newer = createNewBottle({
        name: '酒',
        category: '日本酒',
        status: 'unopened',
        purchaseInfo: { purchaseDate: '2026-05-01' },
      });

      expect(compareBottles(newer, older)).toBeLessThan(0);
      expect(compareBottles(older, newer)).toBeGreaterThan(0);
    });

    it('4. 購入日未入力の場合、登録日(createdAt)の日付で代用されること', () => {
      const b1 = createNewBottle(
        { name: '酒', category: '日本酒', status: 'unopened', purchaseInfo: { purchaseDate: null } },
        { nowIso: '2026-10-20T12:00:00.000Z' }
      );
      const b2 = createNewBottle(
        { name: '酒', category: '日本酒', status: 'unopened', purchaseInfo: { purchaseDate: '2026-10-10' } }
      );

      // b1の代用有効購入日 (2026-10-20) > b2の購入日 (2026-10-10) なので b1 が先
      expect(compareBottles(b1, b2)).toBeLessThan(0);
    });

    it('5. タイブレーク: createdAt 降順 → id 辞書順で安定ソートされること', () => {
      const b1 = createNewBottle(
        { name: '酒', category: '日本酒', status: 'unopened', purchaseInfo: { purchaseDate: '2026-10-01' } },
        { nowIso: '2026-10-01T12:00:00.000Z', id: '11111111-1111-4000-8000-000000000001' }
      );
      const b2 = createNewBottle(
        { name: '酒', category: '日本酒', status: 'unopened', purchaseInfo: { purchaseDate: '2026-10-01' } },
        { nowIso: '2026-10-01T10:00:00.000Z', id: '22222222-2222-4000-8000-000000000002' }
      );

      // b1 の方が createdAt が新しいので先
      expect(compareBottles(b1, b2)).toBeLessThan(0);
    });
  });

  describe('groupBottlesForDisplay (まとめ表示とグループ化)', () => {
    it('同一銘柄（名前＋種類＋容量一致）が1つのグループにまとまること', () => {
      const groups = groupBottlesForDisplay(SAMPLE_BOTTLES);
      const hououGroup = groups.find((g) => g.name === '純米大吟醸 鳳凰');

      expect(hououGroup).toBeDefined();
      expect(hououGroup?.count).toBe(2);
      expect(hououGroup?.bottles).toHaveLength(2);
      // グループ内ソートで opened が先頭
      expect(hououGroup?.bottles[0]?.status).toBe('opened');
      expect(hououGroup?.bottles[1]?.status).toBe('unopened');
      expect(hououGroup?.priorityStatus).toBe('opened');
    });

    it('ワインのヴィンテージ違いが別グループになること', () => {
      const groups = groupBottlesForDisplay(SAMPLE_BOTTLES);
      const wineGroups = groups.filter((g) => g.name === 'シャトー・グラン・レゼルヴ');

      expect(wineGroups).toHaveLength(2);
      const years = wineGroups.map((g) => g.vintageYear).sort();
      expect(years).toEqual([2018, 2019]);
    });

    it('スパークリングワインのヴィンテージ違いおよびNVが別グループになること', () => {
      const nvBottle = createNewBottle({
        name: 'シャンパーニュ・ミレジメ・ブリュット',
        category: 'スパークリングワイン',
        volumeMl: 750,
        categoryAttributes: { vintageYear: null },
      });
      const groups = groupBottlesForDisplay([...SAMPLE_BOTTLES, nvBottle]);
      const sparklingGroups = groups.filter(
        (g) => g.category === 'スパークリングワイン' && g.name === 'シャンパーニュ・ミレジメ・ブリュット'
      );

      expect(sparklingGroups).toHaveLength(3);
      const years = sparklingGroups.map((g) => g.vintageYear);
      expect(years).toContain(2018);
      expect(years).toContain(2019);
      expect(years).toContain(null);
    });

    it('飲み切り(finished)や手放した(disposed)は一覧グループ化から除外されること', () => {
      const groups = groupBottlesForDisplay(SAMPLE_BOTTLES);
      const allBottlesInGroups = groups.flatMap((g) => g.bottles);

      for (const b of allBottlesInGroups) {
        expect(['unopened', 'opened']).toContain(b.status);
        expect(b.deleted).toBe(false);
      }

      // サンプル内の finished（初雪）や disposed（コニャック1970）が含まれていないこと
      expect(allBottlesInGroups.some((b) => b.name === '特別純米 初雪')).toBe(false);
      expect(allBottlesInGroups.some((b) => b.name === 'ヴィンテージ コニャック 1970')).toBe(false);
    });

    it('グループ代表写真が適切に選定されること', () => {
      const groups = groupBottlesForDisplay(SAMPLE_BOTTLES);
      const hououGroup = groups.find((g) => g.name === '純米大吟醸 鳳凰')!;
      expect(hououGroup.primaryPhotoId).toBe('11111111-0001-4000-8000-000000000001');
    });

    it('グループ間の並び順が開封済み優先 → 種類記載順 → 最新購入日順になること', () => {
      const groups = groupBottlesForDisplay(SAMPLE_BOTTLES);

      for (let i = 0; i < groups.length - 1; i++) {
        const current = groups[i]!;
        const next = groups[i + 1]!;
        expect(compareGroups(current, next)).toBeLessThanOrEqual(0);
      }
    });

    it('絞り込み後の配列を渡した場合、本数(count)は絞り込み後の数になること', () => {
      // 鳳凰のうち未開封のみに絞り込んだ場合
      const filtered = SAMPLE_BOTTLES.filter((b) => b.name === '純米大吟醸 鳳凰' && b.status === 'unopened');
      const groups = groupBottlesForDisplay(filtered);

      expect(groups).toHaveLength(1);
      expect(groups[0]?.count).toBe(1);
      expect(groups[0]?.priorityStatus).toBe('unopened');
    });
  });

  describe('summarizeGroupReferencePrice (一覧カード相場目安集計)', () => {
    it('単一ボトルに価格が設定されている場合は single を返すこと', () => {
      const bottle = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        referencePrice: {
          estimatedPriceYen: 4000,
          fetchedDate: '2026-10-01',
          estimationBasis: 'market',
        },
      });

      expect(summarizeGroupReferencePrice([bottle])).toEqual({
        kind: 'single',
        priceYen: 4000,
      });
    });

    it('複数ボトルがすべて同じ価格の場合は single を返すこと', () => {
      const b1 = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        referencePrice: { estimatedPriceYen: 4000, fetchedDate: '2026-10-01' },
      });
      const b2 = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        referencePrice: { estimatedPriceYen: 4000, fetchedDate: '2026-10-15' },
      });

      expect(summarizeGroupReferencePrice([b1, b2])).toEqual({
        kind: 'single',
        priceYen: 4000,
      });
    });

    it('複数ボトルで価格が異なる場合は入力順によらず最小〜最大の range を返すこと', () => {
      const b1 = createNewBottle({
        name: '銘柄A',
        category: 'ウイスキー',
        referencePrice: { estimatedPriceYen: 5000, fetchedDate: '2026-10-01' },
      });
      const b2 = createNewBottle({
        name: '銘柄A',
        category: 'ウイスキー',
        referencePrice: { estimatedPriceYen: 3200, fetchedDate: '2026-10-02' },
      });
      const b3 = createNewBottle({
        name: '銘柄A',
        category: 'ウイスキー',
        referencePrice: { estimatedPriceYen: 4000, fetchedDate: '2026-10-03' },
      });

      expect(summarizeGroupReferencePrice([b1, b2, b3])).toEqual({
        kind: 'range',
        minPriceYen: 3200,
        maxPriceYen: 5000,
      });
    });

    it('複数ボトルのうち一部のみ価格設定済みで同値の場合は single を返すこと', () => {
      const withPrice = createNewBottle({
        name: '銘柄A',
        category: 'ワイン',
        referencePrice: { estimatedPriceYen: 4000, fetchedDate: '2026-10-01' },
      });
      const withoutPrice = createNewBottle({
        name: '銘柄A',
        category: 'ワイン',
        referencePrice: null,
      });

      expect(summarizeGroupReferencePrice([withPrice, withoutPrice])).toEqual({
        kind: 'single',
        priceYen: 4000,
      });
    });

    it('複数ボトルのうち一部のみ価格設定済みで異値の場合は価格設定済みの範囲を返すこと', () => {
      const b1 = createNewBottle({
        name: '銘柄A',
        category: 'ワイン',
        referencePrice: { estimatedPriceYen: 4500, fetchedDate: '2026-10-01' },
      });
      const b2 = createNewBottle({
        name: '銘柄A',
        category: 'ワイン',
        referencePrice: null,
      });
      const b3 = createNewBottle({
        name: '銘柄A',
        category: 'ワイン',
        referencePrice: { estimatedPriceYen: 3800, fetchedDate: '2026-10-02' },
      });
      const b4 = createNewBottle({
        name: '銘柄A',
        category: 'ワイン',
        referencePrice: { estimatedPriceYen: null, fetchedDate: '2026-10-03' },
      });

      expect(summarizeGroupReferencePrice([b1, b2, b3, b4])).toEqual({
        kind: 'range',
        minPriceYen: 3800,
        maxPriceYen: 4500,
      });
    });

    it('価格が付いたボトルが1本もない場合は null を返すこと', () => {
      const noRef = createNewBottle({
        name: '銘柄A',
        category: '焼酎',
        referencePrice: null,
      });
      const nullPrice = createNewBottle({
        name: '銘柄A',
        category: '焼酎',
        referencePrice: { estimatedPriceYen: null, fetchedDate: '2026-10-01' },
      });

      expect(summarizeGroupReferencePrice([])).toBeNull();
      expect(summarizeGroupReferencePrice([noRef])).toBeNull();
      expect(summarizeGroupReferencePrice([noRef, nullPrice])).toBeNull();
    });

    it('購入価格のみ設定されている場合は参照せず null を返し、混在時も購入価格を混ぜないこと', () => {
      const purchaseOnly = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        purchaseInfo: { purchasePriceYen: 3850 },
        referencePrice: null,
      });
      const both = createNewBottle({
        name: '銘柄A',
        category: '日本酒',
        purchaseInfo: { purchasePriceYen: 3850 },
        referencePrice: { estimatedPriceYen: 4000, fetchedDate: '2026-10-01' },
      });

      expect(summarizeGroupReferencePrice([purchaseOnly])).toBeNull();
      expect(summarizeGroupReferencePrice([purchaseOnly, both])).toEqual({
        kind: 'single',
        priceYen: 4000,
      });
    });

    it('0円・estimationBasis混在・deleted除外・非有限値/負数除外の境界条件を満たすこと', () => {
      const zeroYen = createNewBottle({
        name: '銘柄0',
        category: 'ビール',
        referencePrice: { estimatedPriceYen: 0, fetchedDate: '2026-10-01' },
      });
      expect(summarizeGroupReferencePrice([zeroYen])).toEqual({
        kind: 'single',
        priceYen: 0,
      });

      const marketBottle = createNewBottle({
        name: '銘柄B',
        category: '日本酒',
        referencePrice: {
          estimatedPriceYen: 3000,
          fetchedDate: '2026-10-01',
          estimationBasis: 'market',
        },
      });
      const inferredBottle = createNewBottle({
        name: '銘柄B',
        category: '日本酒',
        referencePrice: {
          estimatedPriceYen: 3500,
          fetchedDate: '2026-10-02',
          estimationBasis: 'inferred',
          note: '類似銘柄から推測',
        },
      });
      const legacyBottle = createNewBottle({
        name: '銘柄B',
        category: '日本酒',
        referencePrice: {
          estimatedPriceYen: 3000,
          fetchedDate: '2026-10-03',
        },
      });
      expect(summarizeGroupReferencePrice([marketBottle, inferredBottle, legacyBottle])).toEqual({
        kind: 'range',
        minPriceYen: 3000,
        maxPriceYen: 3500,
      });

      const deletedBottle = {
        ...createNewBottle({
          name: '銘柄B',
          category: '日本酒',
          referencePrice: { estimatedPriceYen: 99999, fetchedDate: '2026-10-04' },
        }),
        deleted: true,
      };
      const nanBottle = createNewBottle({
        name: '銘柄B',
        category: '日本酒',
        referencePrice: { estimatedPriceYen: Number.NaN, fetchedDate: '2026-10-05' },
      });
      const infBottle = createNewBottle({
        name: '銘柄B',
        category: '日本酒',
        referencePrice: { estimatedPriceYen: Number.POSITIVE_INFINITY, fetchedDate: '2026-10-06' },
      });
      const negativeBottle = createNewBottle({
        name: '銘柄B',
        category: '日本酒',
        referencePrice: { estimatedPriceYen: -100, fetchedDate: '2026-10-07' },
      });

      expect(
        summarizeGroupReferencePrice([
          marketBottle,
          deletedBottle,
          nanBottle,
          infBottle,
          negativeBottle,
        ])
      ).toEqual({
        kind: 'single',
        priceYen: 3000,
      });
    });

    it('groupBottlesForDisplayの結果および状態絞り込み後のグループと連動すること', () => {
      const groups = groupBottlesForDisplay(SAMPLE_BOTTLES);
      const hououGroup = groups.find((g) => g.name === '純米大吟醸 鳳凰')!;
      expect(summarizeGroupReferencePrice(hououGroup.bottles)).toEqual({
        kind: 'single',
        priceYen: 4000,
      });

      const unpricedGroup = groups.find((g) => g.name === 'クラフト ジン 翠緑');
      expect(unpricedGroup).toBeDefined();
      expect(summarizeGroupReferencePrice(unpricedGroup!.bottles)).toBeNull();

      // 絞り込み後は絞り込み後の個体群のみで集計されること
      const bOpened = createNewBottle({
        name: '銘柄C',
        category: '日本酒',
        status: 'opened',
        openedDate: '2026-10-10',
        referencePrice: { estimatedPriceYen: 3000, fetchedDate: '2026-10-01' },
      });
      const bUnopened = createNewBottle({
        name: '銘柄C',
        category: '日本酒',
        status: 'unopened',
        referencePrice: { estimatedPriceYen: 4200, fetchedDate: '2026-10-02' },
      });

      const allGroups = groupBottlesForDisplay([bOpened, bUnopened]);
      expect(summarizeGroupReferencePrice(allGroups[0]!.bottles)).toEqual({
        kind: 'range',
        minPriceYen: 3000,
        maxPriceYen: 4200,
      });

      const unopenedOnlyGroups = groupBottlesForDisplay(
        [bOpened, bUnopened].filter((b) => b.status === 'unopened')
      );
      expect(summarizeGroupReferencePrice(unopenedOnlyGroups[0]!.bottles)).toEqual({
        kind: 'single',
        priceYen: 4200,
      });
    });
  });

  describe('sortHistoryBottles', () => {
    it('飲み切り日の降順で並べ、未設定時は updatedAt の日付部分でフォールバックし、入力配列を破壊しないこと', () => {
      const older = createNewBottle(
        { name: '旧酒', category: '日本酒', status: 'finished', finishedDate: '2026-10-01' },
        { id: '11111111-1111-4111-8111-111111111111', nowIso: '2026-11-20T00:00:00Z' }
      );
      const undated = createNewBottle(
        { name: '日付未入力酒', category: '日本酒', status: 'finished', finishedDate: null },
        { id: '22222222-2222-4222-8222-222222222222', nowIso: '2026-11-10T09:00:00Z' }
      );
      const newest = createNewBottle(
        { name: '新酒', category: '日本酒', status: 'finished', finishedDate: '2026-11-15' },
        { id: '33333333-3333-4333-8333-333333333333', nowIso: '2026-11-01T00:00:00Z' }
      );
      const input = [older, undated, newest];
      const snapshot = [...input];

      const sorted = sortHistoryBottles(input, 'finished');
      expect(sorted.map((b) => b.id)).toEqual([newest.id, undated.id, older.id]);
      expect(input).toEqual(snapshot);
      expect(sorted).not.toBe(input);
    });

    it('手放した日の降順で並べ、未設定時は updatedAt の日付部分でフォールバックすること', () => {
      const older = createNewBottle(
        { name: '譲渡A', category: 'ワイン', status: 'disposed', disposedDate: '2026-09-15' },
        { id: '44444444-4444-4444-8444-444444444444', nowIso: '2026-11-01T00:00:00Z' }
      );
      const undatedNew = createNewBottle(
        { name: '廃棄B', category: 'ワイン', status: 'disposed', disposedDate: null },
        { id: '55555555-5555-4555-8555-555555555555', nowIso: '2026-11-18T12:00:00Z' }
      );
      const middle = createNewBottle(
        { name: '廃棄C', category: 'ワイン', status: 'disposed', disposedDate: '2026-10-20' },
        { id: '66666666-6666-4666-8666-666666666666', nowIso: '2026-10-21T00:00:00Z' }
      );

      const sorted = sortHistoryBottles([older, undatedNew, middle], 'disposed');
      expect(sorted.map((b) => b.id)).toEqual([undatedNew.id, middle.id, older.id]);
    });
  });

  describe('collectListPrimaryPhotoIds との不変一致', () => {
    it('groupBottlesForDisplay が選ぶ全グループの primaryPhotoId が collectListPrimaryPhotoIds の結果集合に必ず含まれること', () => {
      const bHeadNoPhoto = createNewBottle({
        name: '代表フォールバック銘柄',
        category: '日本酒',
        status: 'opened',
        openedDate: '2026-11-01',
        photoIds: [],
        primaryPhotoId: null,
      });
      const bSecondWithPhoto = createNewBottle({
        name: '代表フォールバック銘柄',
        category: '日本酒',
        status: 'unopened',
        photoIds: ['p-sub-1', 'p-sub-2'],
        primaryPhotoId: 'p-sub-2',
      });
      const combined = [...SAMPLE_BOTTLES, bHeadNoPhoto, bSecondWithPhoto];

      const groups = groupBottlesForDisplay(combined);
      const listPrimarySet = new Set(collectListPrimaryPhotoIds(combined));

      for (const group of groups) {
        if (group.primaryPhotoId !== null) {
          expect(listPrimarySet.has(group.primaryPhotoId)).toBe(true);
        }
      }
    });
  });

  describe('isInStockBottle と最小 Pick 引数の generateGroupKey', () => {
    it('4状態 × deleted=true/false の全8パターンで在庫判定が一貫すること', () => {
      expect(isInStockBottle({ status: 'unopened', deleted: false })).toBe(true);
      expect(isInStockBottle({ status: 'opened', deleted: false })).toBe(true);
      expect(isInStockBottle({ status: 'finished', deleted: false })).toBe(false);
      expect(isInStockBottle({ status: 'disposed', deleted: false })).toBe(false);
      expect(isInStockBottle({ status: 'unopened', deleted: true })).toBe(false);
      expect(isInStockBottle({ status: 'opened', deleted: true })).toBe(false);
      expect(isInStockBottle({ status: 'finished', deleted: true })).toBe(false);
      expect(isInStockBottle({ status: 'disposed', deleted: true })).toBe(false);
    });

    it('generateGroupKey が最小 Pick 入力で完全な BottleRecord と同じキーを返すこと', () => {
      const fullWine = createNewBottle({
        name: '  Chateau   Margaux ',
        category: 'ワイン',
        volumeMl: 750,
        categoryAttributes: { vintageYear: 2015, region: 'Bordeaux' },
      });
      expect(
        generateGroupKey({
          name: '  Chateau   Margaux ',
          category: 'ワイン',
          volumeMl: 750,
          categoryAttributes: { vintageYear: 2015 },
        })
      ).toBe(generateGroupKey(fullWine));

      const fullSake = createNewBottle({
        name: '十四代',
        category: '日本酒',
        volumeMl: null,
        categoryAttributes: { brewery: '高木酒造' },
      });
      expect(
        generateGroupKey({
          name: '十四代',
          category: '日本酒',
          volumeMl: null,
          categoryAttributes: {},
        })
      ).toBe(generateGroupKey(fullSake));
    });
  });
});

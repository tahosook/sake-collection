import { describe, it, expect } from 'vitest';
import {
  OPENED_BOTTLE_PREFERENCES,
  SUGGESTION_COUNT_OPTIONS,
  MAX_MEAL_DESCRIPTION_CHARS,
  MAX_ADDITIONAL_NOTE_CHARS,
  MAX_TASTE_SUMMARY_CHARS,
  PROMPT_LENGTH_WARN_THRESHOLD,
  PAIRING_QUICK_PREFERENCE_CHIPS,
  getInStockPairingInventorySummary,
  createInitialFoodPairingInput,
  toggleQuickPreferenceChip,
  collectPairingSections,
  formatPairingGroupLine,
  buildFoodPairingPrompt,
  FoodPairingConsultInput,
} from '../src/domain/foodPairingPrompt';
import { createNewBottle } from '../src/domain/bottleUtils';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';
import { BottleRecord, SAKE_CATEGORIES, SakeCategory } from '../src/types/sake';

const BASE_INPUT: FoodPairingConsultInput = {
  mealDescription: '鶏の唐揚げ、枝豆、冷奴',
  openedPreference: 'prefer_opened',
  selectedCategories: [],
  suggestionCount: 3,
  additionalNote: '',
  includeTasteSummary: true,
};

function makeId(index: number): string {
  const hex = index.toString(16).padStart(12, '0');
  return `dddddddd-0000-4000-8000-${hex}`;
}

describe('foodPairingPrompt ドメインロジックテスト', () => {
  describe('1. 対象ボトルの状態フィルタ・除外検証', () => {
    it('未開封と開封済みのみを対象とし、飲み切り・手放した・論理削除を完全に除外すること', () => {
      const opened = createNewBottle(
        { name: '在庫開封酒', category: '日本酒', status: 'opened', openedDate: '2026-11-20' },
        { id: makeId(1), nowIso: '2026-11-01T00:00:00.000Z' }
      );
      const unopened = createNewBottle(
        { name: '在庫未開封酒', category: 'ワイン', status: 'unopened' },
        { id: makeId(2), nowIso: '2026-11-02T00:00:00.000Z' }
      );
      const finished = createNewBottle(
        { name: '飲み切り済み酒', category: '日本酒', status: 'finished', finishedDate: '2026-11-10' },
        { id: makeId(3), nowIso: '2026-11-03T00:00:00.000Z' }
      );
      const disposed = createNewBottle(
        { name: '手放した酒', category: 'ウイスキー', status: 'disposed', disposedDate: '2026-11-15' },
        { id: makeId(4), nowIso: '2026-11-04T00:00:00.000Z' }
      );
      const deletedOpened: BottleRecord = {
        ...createNewBottle(
          { name: '論理削除済み酒', category: 'ジン', status: 'opened', openedDate: '2026-11-18' },
          { id: makeId(5), nowIso: '2026-11-05T00:00:00.000Z' }
        ),
        deleted: true,
      };

      const bottles = [opened, unopened, finished, disposed, deletedOpened];
      const summary = getInStockPairingInventorySummary(bottles);
      expect(summary.totalGroups).toBe(2);
      expect(summary.totalBottles).toBe(2);
      expect(summary.openedBottles).toBe(1);
      expect(summary.unopenedBottles).toBe(1);

      const res = buildFoodPairingPrompt(bottles, BASE_INPUT, { todayDate: '2026-11-29' });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.prompt).toContain('在庫開封酒');
      expect(res.prompt).toContain('在庫未開封酒');
      expect(res.prompt).not.toContain('飲み切り済み酒');
      expect(res.prompt).not.toContain('手放した酒');
      expect(res.prompt).not.toContain('論理削除済み酒');
      expect(res.prompt).toContain('計 2銘柄・2本／うち開封済み 1本');
    });

    it('同一銘柄に開封済み1本・飲み切り1本・手放した1本がある場合は開封済み1本のみ集計・出力すること', () => {
      const bottles = [
        createNewBottle(
          { name: '同一銘柄テスト', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: '2026-11-24' },
          { id: makeId(10), nowIso: '2026-11-01T00:00:00.000Z' }
        ),
        createNewBottle(
          { name: '同一銘柄テスト', category: '日本酒', volumeMl: 720, status: 'finished', finishedDate: '2026-11-10' },
          { id: makeId(11), nowIso: '2026-10-01T00:00:00.000Z' }
        ),
        createNewBottle(
          { name: '同一銘柄テスト', category: '日本酒', volumeMl: 720, status: 'disposed', disposedDate: '2026-11-12' },
          { id: makeId(12), nowIso: '2026-10-02T00:00:00.000Z' }
        ),
      ];

      const res = buildFoodPairingPrompt(bottles, BASE_INPUT, { todayDate: '2026-11-29' });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.summary).toEqual({
        totalGroups: 1,
        totalBottles: 1,
        openedBottles: 1,
        unopenedBottles: 0,
      });
      expect(res.prompt).toContain('- 同一銘柄テスト [開封(5日)] 720ml');
    });

    it('openedPreference: opened_only で未開封を除外し、selectedCategories で種類を絞り込めること', () => {
      const bottles = [
        createNewBottle(
          { name: '開封日本酒', category: '日本酒', status: 'opened', openedDate: '2026-11-20' },
          { id: makeId(20) }
        ),
        createNewBottle(
          { name: '未開封日本酒', category: '日本酒', status: 'unopened' },
          { id: makeId(21) }
        ),
        createNewBottle(
          { name: '開封ワイン', category: 'ワイン', status: 'opened', openedDate: '2026-11-28' },
          { id: makeId(22) }
        ),
      ];

      const resOpenedOnly = buildFoodPairingPrompt(
        bottles,
        { ...BASE_INPUT, openedPreference: 'opened_only' },
        { todayDate: '2026-11-29' }
      );
      expect(resOpenedOnly.ok).toBe(true);
      if (!resOpenedOnly.ok) return;
      expect(resOpenedOnly.prompt).toContain('開封日本酒');
      expect(resOpenedOnly.prompt).toContain('開封ワイン');
      expect(resOpenedOnly.prompt).not.toContain('未開封日本酒');

      const resCategoryOnly = buildFoodPairingPrompt(
        bottles,
        { ...BASE_INPUT, selectedCategories: ['ワイン'] },
        { todayDate: '2026-11-29' }
      );
      expect(resCategoryOnly.ok).toBe(true);
      if (!resCategoryOnly.ok) return;
      expect(resCategoryOnly.prompt).toContain('開封ワイン');
      expect(resCategoryOnly.prompt).not.toContain('開封日本酒');
      expect(resCategoryOnly.prompt).not.toContain('未開封日本酒');
    });
  });

  describe('2. プライバシー・非対象項目の完全遮断検証', () => {
    it('購入情報・感想メモ・相場目安・背景・飲み方・出典URL・写真IDが一切含まれないこと', () => {
      const secretBottle = createNewBottle(
        {
          name: '公開銘柄X',
          category: '日本酒',
          status: 'opened',
          openedDate: '2026-11-19',
          volumeMl: 720,
          abv: 15.5,
          categoryAttributes: {
            brewery: '公開酒造',
            ricePolishingRatio: '50%',
            specificName: '純米吟醸',
          },
          description: {
            summary: '公開概要テキスト',
            tasteProfile: '柑橘系の爽やかな香りと穏やかな旨味。',
            background: '非掲載の蔵元歴史バックグラウンドZZZ',
            servingSuggestion: '非掲載のおすすめ飲み方サービングWWW',
          },
          sources: [{ title: '非掲載参照サイト', url: 'https://secret-source.example.com/123' }],
          purchaseInfo: {
            purchaseDate: '2025-11-11',
            purchasePlace: '秘密の購入店XYZ',
            purchasePriceYen: 987654,
          },
          referencePrice: {
            estimatedPriceYen: 765432,
            fetchedDate: '2026-10-10',
            estimationBasis: 'inferred',
            note: '極秘の相場根拠DEF',
          },
          tastingNote: '極秘の感想メモABC',
          wantToBuyAgain: true,
          photoIds: ['11111111-1111-4111-8111-111111111111'],
          primaryPhotoId: '11111111-1111-4111-8111-111111111111',
        },
        { id: makeId(30), nowIso: '2026-01-01T00:00:00.000Z' }
      );

      const res = buildFoodPairingPrompt([secretBottle], BASE_INPUT, { todayDate: '2026-11-29' });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.prompt).toContain('公開銘柄X');
      expect(res.prompt).toContain('柑橘系の爽やかな香りと穏やかな旨味。');

      const forbiddenTokens = [
        '987654',
        '秘密の購入店XYZ',
        '2025-11-11',
        '極秘の感想メモABC',
        '765432',
        '極秘の相場根拠DEF',
        '2026-10-10',
        '非掲載の蔵元歴史バックグラウンドZZZ',
        '非掲載のおすすめ飲み方サービングWWW',
        'https://secret-source.example.com/123',
        '非掲載参照サイト',
        '11111111-1111-4111-8111-111111111111',
        '2026-11-19', // 開封日の生文字列ではなく経過日数「10日」のみ出力
      ];
      for (const token of forbiddenTokens) {
        expect(res.prompt).not.toContain(token);
      }
      expect(res.prompt).toContain('[開封(10日)]');
    });
  });

  describe('3. 同一銘柄のグループ集約・補完・状態タグ検証', () => {
    it('状態・本数・開封日数の全パターンの状態タグが正しく出力されること', () => {
      const bottles = [
        // 1) 開封1 + 未開封1（開封日あり）
        createNewBottle(
          { name: '銘柄A', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: '2026-11-19' },
          { id: makeId(40) }
        ),
        createNewBottle(
          { name: '銘柄A', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(41) }
        ),
        // 2) 開封2本（最古25日）
        createNewBottle(
          { name: '銘柄B', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: '2026-11-04' },
          { id: makeId(42) }
        ),
        createNewBottle(
          { name: '銘柄B', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: '2026-11-20' },
          { id: makeId(43) }
        ),
        // 3) 未開封2本
        createNewBottle(
          { name: '銘柄C', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(44) }
        ),
        createNewBottle(
          { name: '銘柄C', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(45) }
        ),
        // 4) 開封1（開封日なし）
        createNewBottle(
          { name: '銘柄D', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: null },
          { id: makeId(46) }
        ),
        // 5) 開封2（開封日なし）
        createNewBottle(
          { name: '銘柄E', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: null },
          { id: makeId(47) }
        ),
        createNewBottle(
          { name: '銘柄E', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: null },
          { id: makeId(48) }
        ),
        // 6) 開封1 + 未開封1（開封日なし）
        createNewBottle(
          { name: '銘柄F', category: '日本酒', volumeMl: 720, status: 'opened', openedDate: null },
          { id: makeId(49) }
        ),
        createNewBottle(
          { name: '銘柄F', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(50) }
        ),
      ];

      const sections = collectPairingSections(bottles, {
        openedPreference: 'prefer_opened',
        selectedCategories: [],
        includeTasteSummary: true,
        todayDate: '2026-11-29',
      });
      expect(sections).toHaveLength(1);
      const lines = sections[0]!.groups.map((g) => formatPairingGroupLine(g, true));

      expect(lines.some((l) => l.includes('銘柄A [開封1(10日)/未開封1]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄B [開封2本・最古25日]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄C [未開封2本]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄D [開封]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄E [開封2本]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄F [開封1/未開封1]'))).toBe(true);
    });

    it('ワイン・スパークリングワインのヴィンテージ違い（2020 vs 2021 vs NV）は別行に分離されること', () => {
      const bottles = [
        createNewBottle(
          {
            name: 'シャブリ',
            category: 'ワイン',
            volumeMl: 750,
            status: 'unopened',
            categoryAttributes: { grapeVarieties: 'シャルドネ', wineType: '白', vintageYear: 2020 },
          },
          { id: makeId(60) }
        ),
        createNewBottle(
          {
            name: 'シャブリ',
            category: 'ワイン',
            volumeMl: 750,
            status: 'unopened',
            categoryAttributes: { grapeVarieties: 'シャルドネ', wineType: '白', vintageYear: 2021 },
          },
          { id: makeId(61) }
        ),
        createNewBottle(
          {
            name: 'シャンパーニュ・キュヴェ',
            category: 'スパークリングワイン',
            volumeMl: 750,
            status: 'unopened',
            categoryAttributes: { sparklingType: '白・ブリュット', vintageYear: null },
          },
          { id: makeId(62) }
        ),
        createNewBottle(
          {
            name: 'シャンパーニュ・キュヴェ',
            category: 'スパークリングワイン',
            volumeMl: 750,
            status: 'unopened',
            categoryAttributes: { sparklingType: '白・ブリュット', vintageYear: 2018 },
          },
          { id: makeId(63) }
        ),
      ];

      const sections = collectPairingSections(bottles, {
        openedPreference: 'prefer_opened',
        selectedCategories: [],
        includeTasteSummary: true,
        todayDate: '2026-11-29',
      });
      expect(sections).toHaveLength(2);
      expect(sections[0]!.groups).toHaveLength(2);
      expect(sections[1]!.groups).toHaveLength(2);
    });

    it('先頭ボトルに欠損している度数・属性・味わいが、同一グループ内の他ボトルから補完されること', () => {
      const primary = createNewBottle(
        {
          name: '補完テスト酒',
          category: '日本酒',
          volumeMl: 720,
          abv: null,
          status: 'opened',
          openedDate: '2026-11-20',
          categoryAttributes: {},
          description: null,
        },
        { id: makeId(70) }
      );
      const secondary = createNewBottle(
        {
          name: '補完テスト酒',
          category: '日本酒',
          volumeMl: 720,
          abv: 15.0,
          status: 'unopened',
          categoryAttributes: { brewery: '補完酒造', specificName: '特別純米' },
          description: {
            summary: '概要',
            tasteProfile: '補完された味わいプロファイル',
            background: '背景',
            servingSuggestion: '飲み方',
          },
        },
        { id: makeId(71) }
      );

      const sections = collectPairingSections([primary, secondary], {
        openedPreference: 'prefer_opened',
        selectedCategories: [],
        includeTasteSummary: true,
        todayDate: '2026-11-29',
      });
      const line = formatPairingGroupLine(sections[0]!.groups[0]!, true);
      expect(line).toBe(
        '- 補完テスト酒 [開封1(9日)/未開封1] 720ml 15% | 補完酒造 / 特別純米 | 味: 補完された味わいプロファイル'
      );
    });
  });

  describe('4. 決定論的ソート順（購入情報非依存）検証', () => {
    it('種類見出しが SAKE_CATEGORIES 順で在庫0の種類が省略され、購入日を変えても出力が不変であること', () => {
      const baseBottles: BottleRecord[] = [
        createNewBottle(
          {
            name: 'ウイスキー銘柄',
            category: 'ウイスキー',
            status: 'unopened',
            purchaseInfo: { purchaseDate: '2026-01-01', purchasePlace: '店1', purchasePriceYen: 1000 },
          },
          { id: makeId(80) }
        ),
        createNewBottle(
          {
            name: '日本酒_未開封B',
            category: '日本酒',
            status: 'unopened',
            purchaseInfo: { purchaseDate: '2026-11-01', purchasePlace: '店2', purchasePriceYen: 2000 },
          },
          { id: makeId(81) }
        ),
        createNewBottle(
          {
            name: '日本酒_未開封A',
            category: '日本酒',
            status: 'unopened',
            purchaseInfo: { purchaseDate: '2020-01-01', purchasePlace: '店3', purchasePriceYen: 3000 },
          },
          { id: makeId(82) }
        ),
        createNewBottle(
          {
            name: '日本酒_開封日付なし',
            category: '日本酒',
            status: 'opened',
            openedDate: null,
          },
          { id: makeId(83) }
        ),
        createNewBottle(
          {
            name: '日本酒_開封新しい',
            category: '日本酒',
            status: 'opened',
            openedDate: '2026-11-25',
          },
          { id: makeId(84) }
        ),
        createNewBottle(
          {
            name: '日本酒_開封古い',
            category: '日本酒',
            status: 'opened',
            openedDate: '2026-10-01',
          },
          { id: makeId(85) }
        ),
      ];

      const res1 = buildFoodPairingPrompt(baseBottles, BASE_INPUT, { todayDate: '2026-11-29' });
      expect(res1.ok).toBe(true);
      if (!res1.ok) return;

      expect(res1.sections.map((s) => s.category)).toEqual(['日本酒', 'ウイスキー']);
      expect(res1.sections[0]!.groups.map((g) => g.name)).toEqual([
        '日本酒_開封古い',
        '日本酒_開封新しい',
        '日本酒_開封日付なし',
        '日本酒_未開封A',
        '日本酒_未開封B',
      ]);
      expect(res1.prompt).not.toContain('### ワイン');

      // purchaseDate を逆転・変更しても出力が 1 文字も変わらないこと
      const modifiedPurchaseDates = baseBottles.map((b, idx) => ({
        ...b,
        purchaseInfo: {
          ...b.purchaseInfo,
          purchaseDate: `202${idx % 5}-05-05`,
          purchasePriceYen: 99999 - idx * 100,
        },
      }));
      const res2 = buildFoodPairingPrompt(modifiedPurchaseDates, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(res2.ok).toBe(true);
      if (!res2.ok) return;
      expect(res2.prompt).toBe(res1.prompt);
    });
  });

  describe('5. テキスト整形・種類別属性・味わい要約の切り詰め検証', () => {
    it('全12種類の主要属性整形（精米歩合重複回避・年・ボタニカル・原料・ベース酒・不正キー無視）が正しく動くこと', () => {
      const nihonshuAlreadyPrefixed = createNewBottle(
        {
          name: '精米済み表記テスト',
          category: '日本酒',
          status: 'unopened',
          categoryAttributes: {
            brewery: 'テスト蔵',
            ricePolishingRatio: '精米歩合50%',
            specificName: '純米大吟醸',
          },
        },
        { id: makeId(90) }
      );
      const nihonshuShortRatio = createNewBottle(
        {
          name: '精米数値のみテスト',
          category: '日本酒',
          status: 'unopened',
          categoryAttributes: {
            brewery: '別蔵',
            ricePolishingRatio: '45%',
          },
        },
        { id: makeId(91) }
      );
      const wine = createNewBottle(
        {
          name: 'ワインテスト',
          category: 'ワイン',
          status: 'unopened',
          categoryAttributes: {
            grapeVarieties: 'カベルネ・ソーヴィニヨン',
            region: 'ボルドー',
            wineType: '赤',
            vintageYear: 2021,
          },
        },
        { id: makeId(92) }
      );
      const sparkling = createNewBottle(
        {
          name: 'スパークリングテスト',
          category: 'スパークリングワイン',
          status: 'unopened',
          categoryAttributes: {
            grapeVarieties: 'シャルドネ',
            region: 'シャンパーニュ',
            sparklingType: '白・ブリュット',
            vintageYear: 2019,
          },
        },
        { id: makeId(93) }
      );

      // 不正キーや未知キーが混入していても無視されること
      const rawWhiskyAttrs = {
        distillery: 'スペイサイド蒸留所',
        ageStatement: '12年',
        unknownKey: '漏れてはいけない値',
      } as BottleRecord<'ウイスキー'>['categoryAttributes'];
      const whisky = createNewBottle(
        {
          name: 'ウイスキーテスト',
          category: 'ウイスキー',
          status: 'unopened',
          categoryAttributes: rawWhiskyAttrs,
        },
        { id: makeId(94) }
      );

      const gin = createNewBottle(
        {
          name: 'クラフトジン',
          category: 'ジン',
          status: 'unopened',
          categoryAttributes: {
            distillery: '京都蒸溜所',
            botanicals: '柚子、山椒、玉露',
          },
        },
        { id: makeId(95) }
      );
      const shochu = createNewBottle(
        {
          name: '芋焼酎テスト',
          category: '焼酎',
          status: 'unopened',
          categoryAttributes: {
            ingredients: 'さつまいも・米麹',
            brewery: '南九州酒造',
          },
        },
        { id: makeId(96) }
      );
      const beer = createNewBottle(
        {
          name: 'ビールテスト',
          category: 'ビール',
          status: 'unopened',
          categoryAttributes: {
            beerStyle: 'ヘイジーIPA',
            brewery: '志賀高原ビール',
          },
        },
        { id: makeId(97) }
      );
      const brandy = createNewBottle(
        {
          name: 'ブランデーテスト',
          category: 'ブランデー',
          status: 'unopened',
          categoryAttributes: {
            region: 'コニャック',
            grade: 'XO',
          },
        },
        { id: makeId(98) }
      );
      const sherry = createNewBottle(
        {
          name: 'シェリーテスト',
          category: 'シェリー',
          status: 'unopened',
          categoryAttributes: {
            sherryType: 'Fino',
            bodega: 'ティオ・ペペ',
          },
        },
        { id: makeId(99) }
      );
      const vodka = createNewBottle(
        {
          name: 'ウォッカテスト',
          category: 'ウォッカ',
          status: 'unopened',
          categoryAttributes: {
            ingredients: 'ライ麦',
            region: 'ポーランド',
          },
        },
        { id: makeId(100) }
      );
      const umeshu = createNewBottle(
        {
          name: '梅酒テスト',
          category: '梅酒・果実酒',
          status: 'unopened',
          categoryAttributes: {
            fruit: '南高梅',
            baseLiquor: '日本酒',
            producer: '梅蔵',
          },
        },
        { id: makeId(101) }
      );
      const other = createNewBottle(
        {
          name: 'その他ラムテスト',
          category: 'その他',
          status: 'unopened',
          categoryAttributes: {},
        },
        { id: makeId(102) }
      );

      const sections = collectPairingSections(
        [
          nihonshuAlreadyPrefixed,
          nihonshuShortRatio,
          wine,
          sparkling,
          whisky,
          gin,
          shochu,
          beer,
          brandy,
          sherry,
          vodka,
          umeshu,
          other,
        ],
        {
          openedPreference: 'prefer_opened',
          selectedCategories: [],
          includeTasteSummary: true,
        }
      );

      expect(sections.map((s) => s.category)).toEqual([...SAKE_CATEGORIES]);

      const allLines = sections.flatMap((s) => s.groups.map((g) => formatPairingGroupLine(g, true)));
      expect(allLines).toContain('- 精米済み表記テスト [未開封] | テスト蔵 / 精米歩合50% / 純米大吟醸');
      expect(allLines).toContain('- 精米数値のみテスト [未開封] | 別蔵 / 精米45%');
      expect(allLines).toContain('- ワインテスト [未開封] | カベルネ・ソーヴィニヨン / ボルドー / 赤 / 2021年');
      expect(allLines).toContain('- スパークリングテスト [未開封] | シャルドネ / シャンパーニュ / 白・ブリュット / 2019年');
      expect(allLines).toContain('- ウイスキーテスト [未開封] | スペイサイド蒸留所 / 12年');
      expect(allLines).toContain('- クラフトジン [未開封] | 京都蒸溜所 / ボタニカル:柚子、山椒、玉露');
      expect(allLines).toContain('- 芋焼酎テスト [未開封] | 原料:さつまいも・米麹 / 南九州酒造');
      expect(allLines).toContain('- ビールテスト [未開封] | ヘイジーIPA / 志賀高原ビール');
      expect(allLines).toContain('- ブランデーテスト [未開封] | コニャック / XO');
      expect(allLines).toContain('- シェリーテスト [未開封] | Fino / ティオ・ペペ');
      expect(allLines).toContain('- ウォッカテスト [未開封] | 原料:ライ麦 / ポーランド');
      expect(allLines).toContain('- 梅酒テスト [未開封] | 南高梅 / ベース:日本酒 / 梅蔵');
      expect(allLines).toContain('- その他ラムテスト [未開封]');
      expect(allLines.join('\n')).not.toContain('漏れてはいけない値');
    });

    it('味わい要約の60文字切り詰め（サロゲートペア含む）・summaryフォールバック・改行正規化・OFF圧縮が機能すること', () => {
      // 絵文字（サロゲートペア 2 code units だが 1 code point）を 65 個並べる
      const longEmojiTaste = '🍶'.repeat(65);
      const emojiBottle = createNewBottle(
        {
          name: 'サロゲート\n銘柄\tテスト',
          category: '日本酒',
          status: 'unopened',
          categoryAttributes: { brewery: '改行\r\n蔵元' },
          description: {
            summary: '概要',
            tasteProfile: longEmojiTaste,
            background: '背景',
            servingSuggestion: '飲み方',
          },
        },
        { id: makeId(100) }
      );

      const fallbackBottle = createNewBottle(
        {
          name: '要約フォールバック酒',
          category: 'ワイン',
          status: 'unopened',
          description: {
            summary: '  summary\nからのフォールバック味わい  ',
            tasteProfile: '   ',
            background: '背景',
            servingSuggestion: '飲み方',
          },
        },
        { id: makeId(101) }
      );

      const resWithTaste = buildFoodPairingPrompt([emojiBottle, fallbackBottle], BASE_INPUT);
      expect(resWithTaste.ok).toBe(true);
      if (!resWithTaste.ok) return;

      const expectedTruncated = `${'🍶'.repeat(MAX_TASTE_SUMMARY_CHARS - 1)}…`;
      expect(resWithTaste.prompt).toContain(
        `- サロゲート 銘柄 テスト [未開封] | 改行 蔵元 | 味: ${expectedTruncated}`
      );
      expect(resWithTaste.prompt).toContain(
        '- 要約フォールバック酒 [未開封] | 味: summary からのフォールバック味わい'
      );

      // サロゲートペアが割れて置換文字や孤立サロゲートが生じていないこと
      const emojiGroup = resWithTaste.sections[0]!.groups[0]!;
      expect(Array.from(emojiGroup.tasteSummary ?? '')).toHaveLength(MAX_TASTE_SUMMARY_CHARS);

      const resWithoutTaste = buildFoodPairingPrompt([emojiBottle, fallbackBottle], {
        ...BASE_INPUT,
        includeTasteSummary: false,
      });
      expect(resWithoutTaste.ok).toBe(true);
      if (!resWithoutTaste.ok) return;
      expect(resWithoutTaste.prompt).not.toContain('| 味:');
      expect(resWithoutTaste.charCount).toBeLessThan(resWithTaste.charCount);
    });
  });

  describe('6. 入力バリデーション・動的プロンプト指示・補助チップ検証', () => {
    const sampleOneOpened = [
      createNewBottle(
        { name: '一本目', category: '日本酒', status: 'opened', openedDate: '2026-11-20' },
        { id: makeId(110) }
      ),
    ];
    const sampleAllUnopened = [
      createNewBottle({ name: '未開封一本目', category: '日本酒', status: 'unopened' }, { id: makeId(111) }),
    ];

    it('食事内容・その他希望・一致0件のバリデーションが機能すること', () => {
      expect(
        buildFoodPairingPrompt(sampleOneOpened, { ...BASE_INPUT, mealDescription: '   \n\t  ' })
      ).toMatchObject({ ok: false, reason: 'empty_meal' });

      expect(
        buildFoodPairingPrompt(sampleOneOpened, {
          ...BASE_INPUT,
          mealDescription: 'あ'.repeat(MAX_MEAL_DESCRIPTION_CHARS + 1),
        })
      ).toMatchObject({ ok: false, reason: 'meal_too_long' });

      expect(
        buildFoodPairingPrompt(sampleOneOpened, {
          ...BASE_INPUT,
          additionalNote: 'い'.repeat(MAX_ADDITIONAL_NOTE_CHARS + 1),
        })
      ).toMatchObject({ ok: false, reason: 'note_too_long' });

      expect(
        buildFoodPairingPrompt(sampleAllUnopened, {
          ...BASE_INPUT,
          openedPreference: 'opened_only',
        })
      ).toMatchObject({ ok: false, reason: 'no_matching_bottles' });
    });

    it('openedPreference の4パターンに応じたルール2文言・提案本数・一覧外禁止ルールが含まれること', () => {
      expect(OPENED_BOTTLE_PREFERENCES).toEqual(['prefer_opened', 'opened_only', 'no_preference']);
      expect(SUGGESTION_COUNT_OPTIONS).toEqual([3, 5]);

      const r1 = buildFoodPairingPrompt(sampleOneOpened, {
        ...BASE_INPUT,
        openedPreference: 'prefer_opened',
        suggestionCount: 5,
        additionalNote: 'さっぱり合わせたい',
      });
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        expect(r1.prompt).toContain('まずは [開封] のお酒を優先して候補を選んでください');
        expect(r1.prompt).toContain('一覧にない銘柄や、買い足しの提案はしないでください');
        expect(r1.prompt).toContain('提案数は5本');
        expect(r1.prompt).toContain('- 提案本数: 5本');
        expect(r1.prompt).toContain('- その他の希望: さっぱり合わせたい');
      }

      const r2 = buildFoodPairingPrompt(sampleAllUnopened, {
        ...BASE_INPUT,
        openedPreference: 'prefer_opened',
      });
      expect(r2.ok).toBe(true);
      if (r2.ok) {
        expect(r2.prompt).toContain('対象のお酒は現在すべて未開封です');
        expect(r2.prompt).not.toContain('- その他の希望:');
      }

      const r3 = buildFoodPairingPrompt(sampleOneOpened, {
        ...BASE_INPUT,
        openedPreference: 'opened_only',
      });
      expect(r3.ok).toBe(true);
      if (r3.ok) {
        expect(r3.prompt).toContain('下記の一覧は現在開封済みのお酒のみです');
      }

      const r4 = buildFoodPairingPrompt(sampleOneOpened, {
        ...BASE_INPUT,
        openedPreference: 'no_preference',
      });
      expect(r4.ok).toBe(true);
      if (r4.ok) {
        expect(r4.prompt).toContain('開封済み・未開封の区別にはこだわらず');
      }
    });

    it('createInitialFoodPairingInput と toggleQuickPreferenceChip が設計どおり動作すること', () => {
      expect(createInitialFoodPairingInput(sampleOneOpened).openedPreference).toBe('prefer_opened');
      expect(createInitialFoodPairingInput(sampleAllUnopened).openedPreference).toBe('no_preference');
      expect(createInitialFoodPairingInput([]).openedPreference).toBe('no_preference');

      const chip1 = PAIRING_QUICK_PREFERENCE_CHIPS[0];
      const chip2 = PAIRING_QUICK_PREFERENCE_CHIPS[1];

      let note = toggleQuickPreferenceChip('', chip1);
      expect(note).toBe(chip1);
      note = toggleQuickPreferenceChip(note, chip2);
      expect(note).toBe(`${chip1}、${chip2}`);
      note = toggleQuickPreferenceChip(note, chip1);
      expect(note).toBe(chip2);

      // 200文字上限を超える場合は変更しないこと
      const nearLimit = 'あ'.repeat(MAX_ADDITIONAL_NOTE_CHARS - 2);
      expect(toggleQuickPreferenceChip(nearLimit, chip1)).toBe(nearLimit);
    });
  });

  describe('7. 160本超スケーラビリティ＆無断切り捨てなし検証', () => {
    function buildSyntheticInventory(groupCount: number): BottleRecord[] {
      const bottles: BottleRecord[] = [];
      let idSeq = 1000;

      for (let i = 0; i < groupCount; i++) {
        const category: SakeCategory = SAKE_CATEGORIES[i % SAKE_CATEGORIES.length]!;
        const name = `大規模検証銘柄_${String(i + 1).padStart(3, '0')}`;
        const isOpened = i % 3 === 0;
        const hasMultiple = i < 40;

        bottles.push(
          createNewBottle(
            {
              name,
              category,
              volumeMl: 720,
              abv: 15.0,
              status: isOpened ? 'opened' : 'unopened',
              openedDate: isOpened ? '2026-11-10' : null,
              categoryAttributes:
                category === '日本酒'
                  ? { brewery: `蔵元${i + 1}`, ricePolishingRatio: '50%', specificName: '純米吟醸' }
                  : category === 'ワイン'
                    ? { grapeVarieties: 'ピノ・ノワール', region: 'ブルゴーニュ', wineType: '赤', vintageYear: 2020 + (i % 3) }
                    : {},
              description: {
                summary: `銘柄${i + 1}の概要説明です。`,
                tasteProfile: `果実味とキレのバランスに優れ、食中酒として幅広い料理に寄り添う味わい（番号${i + 1}、追加補足テスト文字列）`,
                background: '非掲載の長い背景説明'.repeat(5),
                servingSuggestion: '非掲載の飲み方説明'.repeat(5),
              },
            },
            { id: makeId(idSeq++) }
          )
        );

        if (hasMultiple) {
          bottles.push(
            createNewBottle(
              {
                name,
                category,
                volumeMl: 720,
                abv: 15.0,
                status: 'unopened',
                categoryAttributes:
                  category === 'ワイン' ? { vintageYear: 2020 + (i % 3) } : {},
              },
              { id: makeId(idSeq++) }
            )
          );
        }
      }

      return bottles;
    }

    it('180銘柄（計220本）が欠落なく出力され、文字数が実用レンジに収まり、OFFでさらに圧縮されること', () => {
      const inventory180 = buildSyntheticInventory(180);
      expect(inventory180.length).toBe(220);

      const resWithTaste = buildFoodPairingPrompt(inventory180, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(resWithTaste.ok).toBe(true);
      if (!resWithTaste.ok) return;

      expect(resWithTaste.summary.totalGroups).toBe(180);
      expect(resWithTaste.summary.totalBottles).toBe(220);
      expect(resWithTaste.charCount).toBeLessThan(PROMPT_LENGTH_WARN_THRESHOLD);
      expect(resWithTaste.isLongPrompt).toBe(false);

      // 最初・中間・最後の銘柄まで無断切り捨てなしで含まれること
      for (let i = 1; i <= 180; i++) {
        expect(resWithTaste.prompt).toContain(`大規模検証銘柄_${String(i).padStart(3, '0')}`);
      }

      const resWithoutTaste = buildFoodPairingPrompt(
        inventory180,
        { ...BASE_INPUT, includeTasteSummary: false },
        { todayDate: '2026-11-29' }
      );
      expect(resWithoutTaste.ok).toBe(true);
      if (!resWithoutTaste.ok) return;
      expect(resWithoutTaste.charCount).toBeLessThan(12000);
    });

    it('300銘柄でソフト上限を超過しても isLongPrompt: true となり、全300銘柄が欠落なく出力されること', () => {
      const inventory300 = buildSyntheticInventory(300);
      const res = buildFoodPairingPrompt(inventory300, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.summary.totalGroups).toBe(300);
      expect(res.charCount).toBeGreaterThan(PROMPT_LENGTH_WARN_THRESHOLD);
      expect(res.isLongPrompt).toBe(true);
      expect(res.prompt).toContain('大規模検証銘柄_001');
      expect(res.prompt).toContain('大規模検証銘柄_150');
      expect(res.prompt).toContain('大規模検証銘柄_300');
    });
  });

  describe('8. サンプルデータ連携検証', () => {
    it('SAMPLE_BOTTLES に対して飲み切り・手放したを除外し、購入情報や感想メモを漏らさず出力すること', () => {
      const inStockSample = SAMPLE_BOTTLES.filter(
        (b) => !b.deleted && (b.status === 'unopened' || b.status === 'opened')
      );
      const excludedSample = SAMPLE_BOTTLES.filter(
        (b) => b.deleted || b.status === 'finished' || b.status === 'disposed'
      );
      expect(excludedSample.length).toBeGreaterThan(0);

      const input = createInitialFoodPairingInput(SAMPLE_BOTTLES);
      const res = buildFoodPairingPrompt(
        SAMPLE_BOTTLES,
        { ...input, mealDescription: '刺身盛り合わせ、焼き鳥（塩）' },
        { todayDate: '2026-11-29' }
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.summary.totalBottles).toBe(inStockSample.length);
      expect(res.prompt).toContain('純米大吟醸 鳳凰 [開封1(');
      expect(res.prompt).toContain('/未開封1]');

      for (const excluded of excludedSample) {
        const stillInStock = inStockSample.some((b) => b.name === excluded.name);
        if (!stillInStock) {
          expect(res.prompt).not.toContain(excluded.name);
        }
      }

      for (const b of SAMPLE_BOTTLES) {
        if (b.purchaseInfo.purchasePlace) {
          expect(res.prompt).not.toContain(b.purchaseInfo.purchasePlace);
        }
        if (b.tastingNote) {
          expect(res.prompt).not.toContain(b.tastingNote);
        }
      }
    });
  });
});

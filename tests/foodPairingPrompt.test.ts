import { describe, it, expect } from 'vitest';
import {
  OPENED_BOTTLE_PREFERENCES,
  REFERENCE_PRICE_FILTER_OPTIONS,
  REFERENCE_PRICE_UNDER_5000_LIMIT_YEN,
  NO_MATCHING_BOTTLES_MESSAGE,
  FIXED_SUGGESTION_COUNT,
  MAX_MEAL_DESCRIPTION_CHARS,
  MAX_ADDITIONAL_NOTE_CHARS,
  MAX_TASTE_SUMMARY_CHARS,
  SHORT_TASTE_SUMMARY_CHARS,
  PROMPT_AUTO_COMPACT_THRESHOLD,
  PROMPT_LENGTH_WARN_THRESHOLD,
  TASTE_SUMMARY_MODES,
  PAIRING_QUICK_PREFERENCE_CHIPS,
  getInStockPairingInventorySummary,
  createInitialFoodPairingInput,
  toggleQuickPreferenceChip,
  collectPairingSections,
  dedupeAttributesAgainstName,
  formatPairingGroupLine,
  buildFoodPairingPrompt,
  buildFoodPairingPromptFromSections,
  FoodPairingConsultInput,
} from '../src/domain/foodPairingPrompt';
import { createNewBottle } from '../src/domain/bottleUtils';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';
import { BottleRecord, SAKE_CATEGORIES, SakeCategory } from '../src/types/sake';

const BASE_INPUT: FoodPairingConsultInput = {
  mealDescription: '鶏の唐揚げ、枝豆、冷奴',
  openedPreference: 'no_preference',
  referencePriceFilter: 'all',
  selectedCategories: [],
  additionalNote: '',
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
      expect(res.prompt).toContain('2銘柄・2本／開封済1本');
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
      expect(res.prompt).toContain('- 同一銘柄テスト [開封(5日)]');
      expect(res.prompt).not.toContain('720ml');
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

    it('referencePriceFilter: under_5000 で相場目安5,000円未満のみを対象とし、未設定・5,000円以上を除外し、金額自体はプロンプトに出さないこと', () => {
      expect(REFERENCE_PRICE_FILTER_OPTIONS).toEqual(['all', 'under_5000']);
      expect(REFERENCE_PRICE_UNDER_5000_LIMIT_YEN).toBe(5000);

      const bottles = [
        createNewBottle(
          {
            name: '境界未満_未開封日本酒',
            category: '日本酒',
            status: 'unopened',
            referencePrice: {
              estimatedPriceYen: 4999,
              fetchedDate: '2026-12-01',
              estimationBasis: 'market',
            },
          },
          { id: makeId(23) }
        ),
        createNewBottle(
          {
            name: '対象内_開封ワイン',
            category: 'ワイン',
            status: 'opened',
            openedDate: '2026-11-25',
            referencePrice: {
              estimatedPriceYen: 3200,
              fetchedDate: '2026-12-01',
              estimationBasis: 'inferred',
              note: '定価換算',
            },
          },
          { id: makeId(24) }
        ),
        createNewBottle(
          {
            name: '境界除外_上限ちょうど',
            category: '日本酒',
            status: 'opened',
            openedDate: '2026-11-20',
            referencePrice: {
              estimatedPriceYen: 5000,
              fetchedDate: '2026-12-01',
            },
          },
          { id: makeId(25) }
        ),
        createNewBottle(
          {
            name: '未設定_null_購入価格のみあり',
            category: '日本酒',
            status: 'opened',
            openedDate: '2026-11-20',
            purchaseInfo: {
              purchaseDate: '2026-11-01',
              purchasePlace: 'テスト店',
              purchasePriceYen: 3000,
            },
            referencePrice: null,
          },
          { id: makeId(26) }
        ),
        createNewBottle(
          {
            name: '未設定_金額null',
            category: 'ワイン',
            status: 'unopened',
            referencePrice: {
              estimatedPriceYen: null,
              fetchedDate: '2026-12-01',
            },
          },
          { id: makeId(27) }
        ),
      ];

      // 指定なし（all）は全5本対象
      const resAll = buildFoodPairingPrompt(
        bottles,
        { ...BASE_INPUT, referencePriceFilter: 'all' },
        { todayDate: '2026-11-29' }
      );
      expect(resAll.ok).toBe(true);
      if (resAll.ok) {
        expect(resAll.summary.totalBottles).toBe(5);
      }

      // 5,000円未満のみ（4999円・3200円の2本のみ）
      const resUnder5000 = buildFoodPairingPrompt(
        bottles,
        { ...BASE_INPUT, referencePriceFilter: 'under_5000' },
        { todayDate: '2026-11-29' }
      );
      expect(resUnder5000.ok).toBe(true);
      if (!resUnder5000.ok) return;

      expect(resUnder5000.summary.totalBottles).toBe(2);
      expect(resUnder5000.prompt).toContain('境界未満_未開封日本酒');
      expect(resUnder5000.prompt).toContain('対象内_開封ワイン');
      expect(resUnder5000.prompt).not.toContain('境界除外_上限ちょうど');
      expect(resUnder5000.prompt).not.toContain('未設定_null_購入価格のみあり');
      expect(resUnder5000.prompt).not.toContain('未設定_金額null');
      // 相場目安の金額そのものや価格帯フィルター文言がプロンプトに混入しないこと
      expect(resUnder5000.prompt).not.toContain('4999');
      expect(resUnder5000.prompt).not.toContain('3200');
      expect(resUnder5000.prompt).not.toContain('5000');
      expect(resUnder5000.prompt).not.toContain('5,000');
      expect(resUnder5000.prompt).not.toContain('定価換算');

      // 種類・開封済みの扱いとの組み合わせ
      const resCombined = buildFoodPairingPrompt(
        bottles,
        {
          ...BASE_INPUT,
          openedPreference: 'opened_only',
          referencePriceFilter: 'under_5000',
          selectedCategories: ['ワイン'],
        },
        { todayDate: '2026-11-29' }
      );
      expect(resCombined.ok).toBe(true);
      if (resCombined.ok) {
        expect(resCombined.summary.totalBottles).toBe(1);
        expect(resCombined.prompt).toContain('対象内_開封ワイン');
        expect(resCombined.prompt).not.toContain('境界未満_未開封日本酒');
      }

      // 組み合わせ結果が0件のとき、価格帯見直しを含むメッセージが返ること
      const resEmpty = buildFoodPairingPrompt(
        bottles,
        {
          ...BASE_INPUT,
          openedPreference: 'opened_only',
          referencePriceFilter: 'under_5000',
          selectedCategories: ['日本酒'],
        },
        { todayDate: '2026-11-29' }
      );
      expect(resEmpty).toEqual({
        ok: false,
        reason: 'no_matching_bottles',
        message: NO_MATCHING_BOTTLES_MESSAGE,
      });
      if (!resEmpty.ok) {
        expect(resEmpty.message).toContain('条件に一致するお酒がありません');
        expect(resEmpty.message).toContain('相場目安');
      }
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
        // 7) 単一未開封（状態タグ省略）
        createNewBottle(
          { name: '銘柄G', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(51) }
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

      expect(lines.some((l) => l.includes('銘柄A [開封1(10日)/未1]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄B [開封2本・最古25日]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄C [未2本]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄D [開封]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄E [開封2本]'))).toBe(true);
      expect(lines.some((l) => l.includes('銘柄F [開封1/未1]'))).toBe(true);
      expect(lines.some((l) => l === '- 銘柄G')).toBe(true);
      expect(lines.join('\n')).not.toContain('[未開封]');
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
        '- 補完テスト酒 [開封1(9日)/未1] 15%｜補完酒造・特別純米｜味:補完された味わいプロファイル'
      );
    });

    it('volumeMl は単独容量銘柄では省略し、同一銘柄で複数容量が存在する場合のみ出力すること', () => {
      const bottles = [
        createNewBottle(
          { name: '鳳凰', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(72) }
        ),
        createNewBottle(
          { name: '鳳凰', category: '日本酒', volumeMl: 1800, status: 'unopened' },
          { id: makeId(73) }
        ),
        createNewBottle(
          { name: '単独銘柄', category: '日本酒', volumeMl: 720, status: 'unopened' },
          { id: makeId(74) }
        ),
      ];

      const res = buildFoodPairingPrompt(bottles, BASE_INPUT, { todayDate: '2026-11-29' });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const lines = res.prompt.split('\n').filter((l) => l.startsWith('- '));
      expect(lines.some((l) => l.includes('鳳凰 720ml'))).toBe(true);
      expect(lines.some((l) => l.includes('鳳凰 1800ml'))).toBe(true);
      expect(lines.some((l) => l === '- 単独銘柄')).toBe(true);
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
      expect(allLines).toContain('- 精米済み表記テスト｜テスト蔵・精米歩合50%・純米大吟醸');
      expect(allLines).toContain('- 精米数値のみテスト｜別蔵・精米45%');
      expect(allLines).toContain('- ワインテスト｜カベルネ・ソーヴィニヨン・ボルドー・赤・2021年');
      expect(allLines).toContain('- スパークリングテスト｜シャルドネ・シャンパーニュ・白・ブリュット・2019年');
      expect(allLines).toContain('- ウイスキーテスト｜スペイサイド蒸留所・12年');
      expect(allLines).toContain('- クラフトジン｜京都蒸溜所・ボタニカル:柚子、山椒、玉露');
      expect(allLines).toContain('- 芋焼酎テスト｜原料:さつまいも・米麹・南九州酒造');
      expect(allLines).toContain('- ビールテスト｜ヘイジーIPA・志賀高原ビール');
      expect(allLines).toContain('- ブランデーテスト｜コニャック・XO');
      expect(allLines).toContain('- シェリーテスト｜Fino・ティオ・ペペ');
      expect(allLines).toContain('- ウォッカテスト｜原料:ライ麦・ポーランド');
      expect(allLines).toContain('- 梅酒テスト｜南高梅・ベース:日本酒・梅蔵');
      expect(allLines).toContain('- その他ラムテスト');
      expect(allLines.join('\n')).not.toContain('漏れてはいけない値');
    });

    it('dedupeAttributesAgainstName が2文字以上の銘柄名重複属性を除去し、1文字属性や接頭辞トークンは誤除去しないこと', () => {
      expect(
        dedupeAttributesAgainstName('純米大吟醸 鳳凰', ['鳳凰酒造', '精米45%', '純米大吟醸'])
      ).toEqual(['鳳凰酒造', '精米45%']);
      expect(
        dedupeAttributesAgainstName('余市 12年 2020', ['余市蒸溜所', '12年', '2020年'])
      ).toEqual(['余市蒸溜所']);
      expect(
        dedupeAttributesAgainstName('赤兎馬', ['さつまいも', '赤', '白'])
      ).toEqual(['さつまいも', '赤', '白']);
      expect(
        dedupeAttributesAgainstName('柚子ジン', ['ボタニカル:柚子', '原料:柚子', 'ベース:柚子', '柚子'])
      ).toEqual(['ボタニカル:柚子', '原料:柚子', 'ベース:柚子']);
    });

    it('味わい要約の45文字切り詰め（サロゲートペア含む）・summaryフォールバック・改行正規化・OFF圧縮が機能すること', () => {
      expect(MAX_TASTE_SUMMARY_CHARS).toBe(45);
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

      expect(resWithTaste.tasteSummaryMode).toBe('full');
      const expectedTruncated = `${'🍶'.repeat(MAX_TASTE_SUMMARY_CHARS - 1)}…`;
      expect(resWithTaste.prompt).toContain(
        `- サロゲート 銘柄 テスト｜改行 蔵元｜味:${expectedTruncated}`
      );
      expect(resWithTaste.prompt).toContain(
        '- 要約フォールバック酒｜味:summary からのフォールバック味わい'
      );

      // サロゲートペアが割れて置換文字や孤立サロゲートが生じていないこと
      const emojiGroup = resWithTaste.sections[0]!.groups[0]!;
      expect(Array.from(emojiGroup.tasteSummary ?? '')).toHaveLength(MAX_TASTE_SUMMARY_CHARS);

      const shortenedLine = formatPairingGroupLine(emojiGroup, true, {
        maxTasteChars: SHORT_TASTE_SUMMARY_CHARS,
      });
      expect(shortenedLine).toBe(
        `- サロゲート 銘柄 テスト｜改行 蔵元｜味:${'🍶'.repeat(SHORT_TASTE_SUMMARY_CHARS - 1)}…`
      );

      const omittedLine = formatPairingGroupLine(emojiGroup, false);
      expect(omittedLine).toBe('- サロゲート 銘柄 テスト｜改行 蔵元');
      expect(omittedLine).not.toContain('｜味:');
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

    it('openedPreference 4パターンで異なる指示・5本固定・全銘柄への味わい要約付与・追加希望・固定部軽量化が機能すること', () => {
      expect(OPENED_BOTTLE_PREFERENCES).toEqual(['prefer_opened', 'opened_only', 'no_preference']);
      expect(FIXED_SUGGESTION_COUNT).toBe(5);
      expect(TASTE_SUMMARY_MODES).toEqual(['full', 'short', 'omitted']);

      const mixedBottles = [
        createNewBottle(
          {
            name: '開封済みテスト酒',
            category: '日本酒',
            status: 'opened',
            openedDate: '2026-11-20',
            description: {
              summary: '概要1',
              tasteProfile: '開封側の味わい',
              background: '背景',
              servingSuggestion: '飲み方',
            },
          },
          { id: makeId(112) }
        ),
        createNewBottle(
          {
            name: '未開封テスト酒',
            category: 'ワイン',
            status: 'unopened',
            description: {
              summary: '概要2',
              tasteProfile: '未開封側の味わい',
              background: '背景',
              servingSuggestion: '飲み方',
            },
          },
          { id: makeId(113) }
        ),
      ];

      const r1 = buildFoodPairingPrompt(mixedBottles, {
        ...BASE_INPUT,
        openedPreference: 'prefer_opened',
        additionalNote: 'さっぱり合わせたい',
      });
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        expect(r1.prompt).toContain('[開封…]');
        expect(r1.prompt).toContain('提案数は5本');
        expect(r1.prompt).toContain('100字以内');
        expect(r1.prompt).toContain('さっぱり合わせたい');
        expect(r1.prompt).toContain('【追加希望】');
        // 開封済み限定制限を外したため、prefer_opened でも開封・未開封双方に味わいが付くこと
        expect(r1.prompt).toContain('開封側の味わい');
        expect(r1.prompt).toContain('未開封側の味わい');
      }

      const r2 = buildFoodPairingPrompt(sampleAllUnopened, {
        ...BASE_INPUT,
        openedPreference: 'prefer_opened',
      });
      expect(r2.ok).toBe(true);
      if (r2.ok) {
        expect(r2.prompt).toContain('すべて未開封');
        expect(r2.prompt).toContain('提案数は5本');
        expect(r2.prompt).not.toContain('【追加希望】');
        // 固定部サイズの上限（480字以下）検証
        const fixedHeaderEnd = r2.prompt.indexOf('### 日本酒');
        const mealOverhead = BASE_INPUT.mealDescription.length;
        expect(fixedHeaderEnd - mealOverhead).toBeLessThanOrEqual(480);
      }

      const r3 = buildFoodPairingPrompt(sampleOneOpened, {
        ...BASE_INPUT,
        openedPreference: 'opened_only',
      });
      expect(r3.ok).toBe(true);
      if (r3.ok) {
        expect(r3.prompt).toContain('開封済みのみ');
      }

      const r4 = buildFoodPairingPrompt(mixedBottles, {
        ...BASE_INPUT,
        openedPreference: 'no_preference',
      });
      expect(r4.ok).toBe(true);
      if (r4.ok) {
        expect(r4.prompt).toContain('開封済み・未開封を問わず');
        expect(r4.prompt).toContain('提案数は5本');
        expect(r4.prompt).toContain('開封側の味わい');
        expect(r4.prompt).toContain('未開封側の味わい');
      }
    });

    it('createInitialFoodPairingInput が初期値として no_preference と referencePriceFilter: all を返し、toggleQuickPreferenceChip が動作すること', () => {
      expect(createInitialFoodPairingInput()).toEqual({
        mealDescription: '',
        openedPreference: 'no_preference',
        referencePriceFilter: 'all',
        selectedCategories: [],
        additionalNote: '',
      });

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

    it('180銘柄（計220本）が欠落なく出力され、全銘柄に通常長の味わい要約が付き、自動圧縮閾値内に収まること', () => {
      const inventory180 = buildSyntheticInventory(180);
      expect(inventory180.length).toBe(220);

      const res = buildFoodPairingPrompt(inventory180, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.summary.totalGroups).toBe(180);
      expect(res.summary.totalBottles).toBe(220);
      expect(res.tasteSummaryMode).toBe('full');
      expect(res.charCount).toBeLessThanOrEqual(PROMPT_AUTO_COMPACT_THRESHOLD);
      expect(res.isLongPrompt).toBe(false);

      // 開封・未開封を問わず全180銘柄が含まれ、味わい要約も付与されること
      for (let i = 1; i <= 180; i++) {
        expect(res.prompt).toContain(`大規模検証銘柄_${String(i).padStart(3, '0')}`);
      }
      expect(res.prompt).toContain('｜味:');
    });

    it('プロンプト長が閾値を超える場合は自動で味わい要約を短縮（short）または省略（omitted）してサイズ内に収めること', () => {
      const inventory290 = buildSyntheticInventory(290);
      const resShort = buildFoodPairingPrompt(inventory290, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(resShort.ok).toBe(true);
      if (!resShort.ok) return;

      expect(resShort.summary.totalGroups).toBe(290);
      expect(resShort.tasteSummaryMode).toBe('short');
      expect(resShort.charCount).toBeLessThanOrEqual(PROMPT_AUTO_COMPACT_THRESHOLD);
      expect(resShort.prompt).toContain('｜味:');

      const inventory480 = buildSyntheticInventory(480);
      const resOmitted = buildFoodPairingPrompt(inventory480, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(resOmitted.ok).toBe(true);
      if (!resOmitted.ok) return;

      expect(resOmitted.summary.totalGroups).toBe(480);
      expect(resOmitted.tasteSummaryMode).toBe('omitted');
      expect(resOmitted.charCount).toBeLessThanOrEqual(PROMPT_AUTO_COMPACT_THRESHOLD);
      expect(resOmitted.prompt).not.toContain('｜味:');
      for (let i = 1; i <= 480; i++) {
        expect(resOmitted.prompt).toContain(`大規模検証銘柄_${String(i).padStart(3, '0')}`);
      }
    });

    it('省略後もソフト上限（25,000字）を超過する超大規模在庫では isLongPrompt: true となり、全銘柄が欠落なく出力されること', () => {
      const inventory1050 = buildSyntheticInventory(1050);
      const res = buildFoodPairingPrompt(inventory1050, BASE_INPUT, {
        todayDate: '2026-11-29',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.summary.totalGroups).toBe(1050);
      expect(res.tasteSummaryMode).toBe('omitted');
      expect(res.charCount).toBeGreaterThan(PROMPT_LENGTH_WARN_THRESHOLD);
      expect(res.isLongPrompt).toBe(true);
      for (let i = 1; i <= 1050; i++) {
        expect(res.prompt).toContain(`大規模検証銘柄_${String(i).padStart(3, '0')}`);
      }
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

      const input = createInitialFoodPairingInput();
      const res = buildFoodPairingPrompt(
        SAMPLE_BOTTLES,
        { ...input, mealDescription: '刺身盛り合わせ、焼き鳥（塩）' },
        { todayDate: '2026-11-29' }
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.summary.totalBottles).toBe(inStockSample.length);
      expect(res.prompt).toContain('純米大吟醸 鳳凰 [開封1(');
      expect(res.prompt).toContain('/未1]');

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

  describe('buildFoodPairingPromptFromSections との等価性不変条件', () => {
    it('事前計算した collectPairingSections から組み立てた結果が buildFoodPairingPrompt と全フィールド完全一致すること', () => {
      const inputs: FoodPairingConsultInput[] = [
        {
          ...BASE_INPUT,
          mealDescription: '刺身盛り合わせ、焼き鳥（塩）',
          openedPreference: 'prefer_opened',
          additionalNote: '冷酒中心',
        },
        {
          ...BASE_INPUT,
          mealDescription: 'すき焼き',
          openedPreference: 'opened_only',
          referencePriceFilter: 'under_5000',
          selectedCategories: ['日本酒', 'ワイン'],
        },
        {
          ...BASE_INPUT,
          mealDescription: '',
          openedPreference: 'no_preference',
        },
      ];

      for (const input of inputs) {
        const direct = buildFoodPairingPrompt(SAMPLE_BOTTLES, input, {
          todayDate: '2026-11-29',
        });
        const sections = collectPairingSections(SAMPLE_BOTTLES, {
          openedPreference: input.openedPreference,
          referencePriceFilter: input.referencePriceFilter,
          selectedCategories: input.selectedCategories,
          todayDate: '2026-11-29',
        });
        const fromSections = buildFoodPairingPromptFromSections(sections, input);
        expect(fromSections).toEqual(direct);
      }
    });
  });
});

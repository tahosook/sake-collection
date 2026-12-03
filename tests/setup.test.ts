import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import {
  SAMPLE_BOTTLE_IDS,
  SAMPLE_BOTTLE_COUNT,
  SAMPLE_BOTTLE_ID_SET,
} from '../src/data/sampleMeta';
import { SAKE_CATEGORIES, BOTTLE_STATUSES, BottleRecord } from '../src/types/sake';
import {
  CATEGORY_ORDER,
  isSakeCategory,
  hasVintageYearCategory,
  isAllowedCategoryAttributeKey,
  migrateCategoryAttributesOnChange,
} from '../src/domain/categories';
import { STATUS_LABELS } from '../src/domain/status';
import { validateBackupData } from '../src/domain/validation';

describe('PR #1 検証環境セットアップテスト', () => {
  it('固定12種類が定義されており判定ガードが正しく動作すること', () => {
    expect(SAKE_CATEGORIES).toHaveLength(12);
    expect(isSakeCategory('日本酒')).toBe(true);
    expect(isSakeCategory('ワイン')).toBe(true);
    expect(isSakeCategory('スパークリングワイン')).toBe(true);
    expect(isSakeCategory('梅酒・果実酒')).toBe(true);
    expect(isSakeCategory('テキーラ')).toBe(false);
    expect(isSakeCategory('紹興酒')).toBe(false);
    expect(isSakeCategory('シャンパン')).toBe(false);
    expect(isSakeCategory('未知のお酒')).toBe(false);
  });

  it('固定種類の順序マップが0〜11で確定順どおり定義されていること', () => {
    expect(CATEGORY_ORDER['日本酒']).toBe(0);
    expect(CATEGORY_ORDER['ワイン']).toBe(1);
    expect(CATEGORY_ORDER['スパークリングワイン']).toBe(2);
    expect(CATEGORY_ORDER['ウイスキー']).toBe(3);
    expect(CATEGORY_ORDER['ウォッカ']).toBe(9);
    expect(CATEGORY_ORDER['梅酒・果実酒']).toBe(10);
    expect(CATEGORY_ORDER['その他']).toBe(11);
  });

  it('hasVintageYearCategory がワインとスパークリングワインのみ true を返すこと', () => {
    expect(hasVintageYearCategory('ワイン')).toBe(true);
    expect(hasVintageYearCategory('スパークリングワイン')).toBe(true);
    for (const cat of SAKE_CATEGORIES) {
      if (cat !== 'ワイン' && cat !== 'スパークリングワイン') {
        expect(hasVintageYearCategory(cat)).toBe(false);
      }
    }
  });

  it('migrateCategoryAttributesOnChange が種類切替時の属性引き継ぎと不要キー除去を正しく行うこと', () => {
    // ワイン -> スパークリングワイン: 共通属性保持 ＋ 非空 wineType -> sparklingType 引き継ぎ
    const fromBubbleWine = migrateCategoryAttributesOnChange('ワイン', 'スパークリングワイン', {
      grapeVarieties: 'シャルドネ',
      region: 'シャンパーニュ',
      wineType: '泡',
      vintageYear: 2018,
    });
    expect(fromBubbleWine).toEqual({
      grapeVarieties: 'シャルドネ',
      region: 'シャンパーニュ',
      sparklingType: '泡',
      vintageYear: 2018,
    });
    expect('wineType' in fromBubbleWine).toBe(false);

    // ワイン -> スパークリングワイン: wineType が空白のみなら sparklingType を作らない
    const fromEmptyTypeWine = migrateCategoryAttributesOnChange('ワイン', 'スパークリングワイン', {
      region: 'ブルゴーニュ',
      wineType: '   ',
    });
    expect(fromEmptyTypeWine).toEqual({ region: 'ブルゴーニュ' });

    // その他 -> 梅酒・果実酒
    expect(migrateCategoryAttributesOnChange('その他', '梅酒・果実酒', {})).toEqual({});

    // 日本酒 -> 焼酎: 共通キー brewery のみ保持し固有キーを除去
    expect(
      migrateCategoryAttributesOnChange('日本酒', '焼酎', {
        brewery: 'テスト蔵',
        ricePolishingRatio: '50%',
        specificName: '純米大吟醸',
      })
    ).toEqual({ brewery: 'テスト蔵' });

    // 日本酒 -> その他: 全キー除去
    expect(
      migrateCategoryAttributesOnChange('日本酒', 'その他', {
        brewery: 'テスト蔵',
        specificName: '純米酒',
      })
    ).toEqual({});

    // プロトタイプ由来のキー（constructor / toString / __proto__）が許可・引き継ぎされないこと
    const protoAttrs = JSON.parse(
      '{"brewery":"テスト蔵","constructor":"bad","toString":"bad","__proto__":"bad"}'
    ) as Record<string, string | number>;
    const migratedSame = migrateCategoryAttributesOnChange('日本酒', '日本酒', protoAttrs);
    expect(Object.keys(migratedSame)).toEqual(['brewery']);
    const migratedCross = migrateCategoryAttributesOnChange('日本酒', '焼酎', protoAttrs);
    expect(Object.keys(migratedCross)).toEqual(['brewery']);
  });

  it('isAllowedCategoryAttributeKey がプロトタイプ由来のキーを拒否すること', () => {
    expect(isAllowedCategoryAttributeKey('日本酒', 'brewery')).toBe(true);
    for (const protoKey of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      expect(isAllowedCategoryAttributeKey('日本酒', protoKey)).toBe(false);
      expect(isAllowedCategoryAttributeKey('その他', protoKey)).toBe(false);
    }
  });

  it('サンプルデータに固定4状態と固定12種類がすべて含まれていること', () => {
    const statuses = new Set(SAMPLE_BOTTLES.map((b) => b.status));
    for (const status of BOTTLE_STATUSES) {
      expect(statuses.has(status)).toBe(true);
      expect(STATUS_LABELS[status]).toBeDefined();
    }

    const categories = new Set(SAMPLE_BOTTLES.map((b) => b.category));
    for (const cat of SAKE_CATEGORIES) {
      expect(categories.has(cat)).toBe(true);
    }
  });

  it('サンプルボトルの購入価格と相場目安が構造上完全に分離されていること', () => {
    for (const bottle of SAMPLE_BOTTLES) {
      expect(bottle).toHaveProperty('purchaseInfo');
      expect(bottle.purchaseInfo).toHaveProperty('purchasePriceYen');
      if (bottle.referencePrice !== null) {
        expect(bottle.referencePrice).toHaveProperty('estimatedPriceYen');
        // purchasePriceYen と estimatedPriceYen は別オブジェクト・別プロパティである
        expect(Object.is(bottle.purchaseInfo, bottle.referencePrice)).toBe(false);
      }
    }
  });

  it('サンプルデータに market / inferred（非空note付き）/ 区分省略 / null の4パターンが含まれ、validateBackupData で全件・双方向参照整合性を通ること', () => {
    const hasMarket = SAMPLE_BOTTLES.some(
      (b) => b.referencePrice !== null && b.referencePrice.estimationBasis === 'market'
    );
    const inferredBottles = SAMPLE_BOTTLES.filter(
      (b) => b.referencePrice !== null && b.referencePrice.estimationBasis === 'inferred'
    );
    const hasOmittedBasis = SAMPLE_BOTTLES.some(
      (b) =>
        b.referencePrice !== null &&
        b.referencePrice.estimatedPriceYen !== null &&
        b.referencePrice.estimationBasis === undefined
    );
    const hasNullRefPrice = SAMPLE_BOTTLES.some((b) => b.referencePrice === null);

    expect(hasMarket).toBe(true);
    expect(inferredBottles.length).toBeGreaterThanOrEqual(1);
    for (const b of inferredBottles) {
      expect(typeof b.referencePrice?.note).toBe('string');
      expect(b.referencePrice?.note?.trim().length).toBeGreaterThan(0);
    }
    expect(hasOmittedBasis).toBe(true);
    expect(hasNullRefPrice).toBe(true);

    // スキーマ・属性キー・価格分離・双方向参照整合性は正本バリデータへ一本化
    const backupValidation = validateBackupData({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      bottles: SAMPLE_BOTTLES,
      photos: SAMPLE_PHOTOS,
    });
    expect(backupValidation.success).toBe(true);
  });

  it('サンプル写真の SHA-256 と実バイト長が一致すること', () => {
    expect(SAMPLE_PHOTOS.length).toBeGreaterThan(0);
    for (const photo of SAMPLE_PHOTOS) {
      const base64Part = photo.dataUrl.slice(`data:${photo.mimeType};base64,`.length);
      const buf = Buffer.from(base64Part, 'base64');
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      expect(photo.contentHash.toLowerCase()).toBe(hash.toLowerCase());
      expect(photo.byteSize).toBe(buf.length);
    }
  });

  it('BottleRecord の Discriminated Union 型が種類別属性と正しく連動すること', () => {
    const nihonshu: BottleRecord<'日本酒'> = SAMPLE_BOTTLES[0] as BottleRecord<'日本酒'>;
    expect(nihonshu.category).toBe('日本酒');
    expect(nihonshu.categoryAttributes.brewery).toBe('鳳凰酒造');
  });

  it('R-S2: sampleMeta (SAMPLE_BOTTLE_IDS / COUNT / ID_SET) が sampleData (SAMPLE_BOTTLES) と完全一致すること', () => {
    const expectedIds = SAMPLE_BOTTLES.map((b) => b.id);
    expect([...SAMPLE_BOTTLE_IDS]).toEqual(expectedIds);
    expect(SAMPLE_BOTTLE_COUNT).toBe(SAMPLE_BOTTLES.length);
    expect(SAMPLE_BOTTLE_ID_SET.size).toBe(SAMPLE_BOTTLES.length);
    for (const id of expectedIds) {
      expect(SAMPLE_BOTTLE_ID_SET.has(id)).toBe(true);
    }
  });
});

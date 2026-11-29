import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import { SAKE_CATEGORIES, BOTTLE_STATUSES, BottleRecord } from '../src/types/sake';
import {
  CATEGORY_ORDER,
  isSakeCategory,
  CATEGORY_ATTRIBUTE_LABELS,
  hasVintageYearCategory,
  isAllowedCategoryAttributeKey,
  migrateCategoryAttributesOnChange,
} from '../src/domain/categories';
import { STATUS_LABELS } from '../src/domain/status';
import { validateBottleRecord } from '../src/domain/validation';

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
        // 推定値が null の場合も許容される型整合性の確認
        if (bottle.referencePrice.estimatedPriceYen !== null) {
          expect(typeof bottle.referencePrice.estimatedPriceYen).toBe('number');
          expect(bottle.referencePrice.estimatedPriceYen).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('サンプルデータに market / inferred（非空note付き）/ 区分省略 / null の4パターンが含まれ全件検証を通ること', () => {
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

    for (const bottle of SAMPLE_BOTTLES) {
      expect(validateBottleRecord(bottle).success).toBe(true);
    }
  });

  it('サンプル写真の全枚数が紐付け可能で双方向参照整合性を満たすこと', () => {
    expect(SAMPLE_PHOTOS.length).toBeGreaterThan(0);
    const photoMap = new Map(SAMPLE_PHOTOS.map((p) => [p.id, p]));
    const bottleMap = new Map(SAMPLE_BOTTLES.map((b) => [b.id, b]));

    // 写真側から親ボトルへの検証
    const HASH_REGEX = /^[0-9a-f]{64}$/i;
    for (const photo of SAMPLE_PHOTOS) {
      expect(photo.dataUrl.startsWith(`data:${photo.mimeType};base64,`)).toBe(true);
      expect(HASH_REGEX.test(photo.contentHash)).toBe(true);

      // JPEG バイト列から計算した実際の SHA-256 と contentHash が一致すること
      const base64Part = photo.dataUrl.slice(`data:${photo.mimeType};base64,`.length);
      const buf = Buffer.from(base64Part, 'base64');
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      expect(photo.contentHash.toLowerCase()).toBe(hash.toLowerCase());
      expect(photo.byteSize).toBe(buf.length);

      const parentBottle = bottleMap.get(photo.bottleId);
      expect(parentBottle).toBeDefined();
      expect(parentBottle?.photoIds).toContain(photo.id);
    }

    // ボトル側から写真への検証
    for (const bottle of SAMPLE_BOTTLES) {
      for (const id of bottle.photoIds) {
        expect(photoMap.has(id)).toBe(true);
      }
      if (bottle.primaryPhotoId !== null) {
        expect(bottle.photoIds).toContain(bottle.primaryPhotoId);
      }
    }
  });

  it('BottleRecord が種類別属性と正しく連動すること', () => {
    for (const bottle of SAMPLE_BOTTLES) {
      const allowedAttrs = CATEGORY_ATTRIBUTE_LABELS[bottle.category];
      for (const key of Object.keys(bottle.categoryAttributes)) {
        expect(Object.hasOwn(allowedAttrs, key)).toBe(true);
      }
    }

    // Discriminated Union 型の動作確認
    const nihonshu: BottleRecord<'日本酒'> = SAMPLE_BOTTLES[0] as BottleRecord<'日本酒'>;
    expect(nihonshu.category).toBe('日本酒');
    expect(nihonshu.categoryAttributes.brewery).toBe('鳳凰酒造');
  });
});

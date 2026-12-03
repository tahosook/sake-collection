import { describe, it, expect } from 'vitest';
import { BottleRecord, SAKE_CATEGORIES } from '../src/types/sake';
import {
  CATEGORY_ATTRIBUTE_DEFS,
  CATEGORY_ATTRIBUTE_LABELS,
  getBottleVintageYear,
  getCategoryAttributeDefs,
  isNumberCategoryAttribute,
  migrateUserEditedFieldsOnCategoryChange,
  sanitizeCategoryAttributes,
} from '../src/domain/categories';
import {
  applyExplanationCorrectionToFormValues,
  applyGeminiPayloadToFormValues,
  applyReferencePriceToFormValues,
  applyReuseDraftToFormValues,
  buildDuplicateCheckTargetFromForm,
  buildExplanationCorrectionTargetFromForm,
  buildReferencePriceEstimateTargetFromForm,
  changeFormCategory,
  clonePhotosForBottle,
  createInitialBottleFormValues,
  validateAndBuildBottleSubmission,
  validateSourceUrlInput,
} from '../src/domain/bottleForm';
import { createNewBottle } from '../src/domain/bottleUtils';
import { BOTTLE_TEXT_MAX_LENGTHS } from '../src/domain/validation';
import { GeminiImportPayload } from '../src/domain/geminiPrompt';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';

describe('categories 属性メタデータと bottleForm 純粋ロジックテスト', () => {
  describe('CATEGORY_ATTRIBUTE_DEFS と属性サニタイズ', () => {
    it('固定 12 種類すべてで CATEGORY_ATTRIBUTE_DEFS と CATEGORY_ATTRIBUTE_LABELS が完全一致すること', () => {
      for (const category of SAKE_CATEGORIES) {
        const defs = getCategoryAttributeDefs(category);
        expect(CATEGORY_ATTRIBUTE_DEFS[category]).toEqual(defs);
        const labelMap = CATEGORY_ATTRIBUTE_LABELS[category];
        expect(Object.keys(labelMap)).toEqual(defs.map((d) => d.key));
        for (const def of defs) {
          expect(labelMap[def.key]).toBe(def.label);
          if (def.key === 'vintageYear') {
            expect(def.inputType).toBe('number');
          } else {
            expect(def.inputType).toBe('text');
          }
        }
      }
    });

    it('sanitizeCategoryAttributes が許可外キーや空値を除外し、数値属性を正規化すること', () => {
      const sanitized = sanitizeCategoryAttributes('ワイン', {
        grapeVarieties: 'ピノ・ノワール',
        region: '',
        wineType: null,
        vintageYear: '2019',
        brewery: '許可外の他種類キー',
      });
      expect(sanitized).toEqual({
        grapeVarieties: 'ピノ・ノワール',
        vintageYear: 2019,
      });

      const withInvalidNum = sanitizeCategoryAttributes('ワイン', {
        vintageYear: 'abc',
      });
      expect(withInvalidNum).toEqual({});

      const withNonInteger = sanitizeCategoryAttributes('ワイン', {
        vintageYear: 2020.5,
      });
      expect(withNonInteger).toEqual({});

      const withNonIntegerStrAndWhitespace = sanitizeCategoryAttributes('スパークリングワイン', {
        vintageYear: '2020.5',
      });
      expect(withNonIntegerStrAndWhitespace).toEqual({});

      const withWhitespaceOnly = sanitizeCategoryAttributes('ワイン', {
        vintageYear: '   ',
      });
      expect(withWhitespaceOnly).toEqual({});
    });
  });

  describe('createInitialBottleFormValues / changeFormCategory', () => {
    it('新規および既存ボトルから初期フォーム値を生成できること', () => {
      const empty = createInitialBottleFormValues(null);
      expect(empty.name).toBe('');
      expect(empty.category).toBe('日本酒');
      expect(empty.status).toBe('unopened');
      expect(empty.quantity).toBe(1);

      const sample = SAMPLE_BOTTLES[0]!;
      const editing = createInitialBottleFormValues(sample);
      expect(editing.name).toBe(sample.name);
      expect(editing.category).toBe(sample.category);
      expect(editing.status).toBe(sample.status);
      expect(editing.sources).not.toBe(sample.sources);
    });

    it('ワインからスパークリングワインへの種類変更で wineType の値と編集保護を引き継ぐこと', () => {
      const base = {
        ...createInitialBottleFormValues(),
        category: 'ワイン' as const,
        attributes: {
          grapeVarieties: 'シャルドネ',
          wineType: '白・辛口',
          vintageYear: 2020,
        },
      };
      const edited = new Set(['name', 'categoryAttributes.wineType', 'categoryAttributes.region']);

      const res = changeFormCategory(base, edited, 'スパークリングワイン');
      expect(res.values.category).toBe('スパークリングワイン');
      expect(res.values.attributes).toEqual({
        grapeVarieties: 'シャルドネ',
        sparklingType: '白・辛口',
        vintageYear: 2020,
      });
      expect(res.userEditedFields.has('name')).toBe(true);
      expect(res.userEditedFields.has('category')).toBe(true);
      expect(res.userEditedFields.has('categoryAttributes.sparklingType')).toBe(true);
      expect(res.userEditedFields.has('categoryAttributes.wineType')).toBe(false);
    });

    it('異なる種類への変更で無効な属性と userEditedFields が除去され category が追加されること', () => {
      const nextEdited = migrateUserEditedFieldsOnCategoryChange(
        '日本酒',
        'ウイスキー',
        ['name', 'categoryAttributes.brewery', 'categoryAttributes.ricePolishingRatio'],
        {}
      );
      expect(Array.from(nextEdited).sort()).toEqual(['category', 'name']);
    });
  });

  describe('applyGeminiPayloadToFormValues / 子モーダル反映 / 流用', () => {
    const samplePayload: GeminiImportPayload = {
      name: 'Gemini提案銘柄',
      category: '日本酒',
      abv: 16,
      volumeMl: 720,
      categoryAttributes: { brewery: '提案蔵元', specificName: '純米大吟醸' },
      description: {
        summary: '提案ひとこと',
        tasteProfile: '提案味わい',
        background: '提案背景',
        servingSuggestion: '提案飲み方',
      },
      sources: [{ title: '公式', url: 'https://example.com/official' }],
      referencePrice: {
        estimatedPriceYen: 4200,
        fetchedDate: '2026-12-01',
        estimationBasis: 'market',
        note: '720ml 実売目安',
      },
    };

    it('手編集済み項目（userEditedFields）は保護し、未編集項目のみ Gemini 結果で更新すること', () => {
      const initial = {
        ...createInitialBottleFormValues(),
        name: '手入力銘柄',
        category: '日本酒' as const,
        attributes: { brewery: '手入力蔵元' },
      };
      const edited = new Set(['name', 'categoryAttributes.brewery']);

      const { values, skippedFields } = applyGeminiPayloadToFormValues(
        initial,
        edited,
        samplePayload
      );
      expect(values.name).toBe('手入力銘柄');
      expect(values.attributes['brewery']).toBe('手入力蔵元');
      expect(values.attributes['specificName']).toBe('純米大吟醸');
      expect(values.volumeMl).toBe('720');
      expect(values.summary).toBe('提案ひとこと');
      expect(values.estimatedPriceYen).toBe('4200');
      expect(skippedFields).toEqual(
        expect.arrayContaining(['name', 'categoryAttributes.brewery'])
      );
    });

    it('説明修正・相場目安再推定の反映で対象値と userEditedFields が正しく更新されること', () => {
      const base = createInitialBottleFormValues();
      const edited = new Set<string>(['name']);

      const afterDesc = applyExplanationCorrectionToFormValues(base, edited, {
        description: {
          summary: '新ひとこと',
          tasteProfile: '新味わい',
          background: '新背景',
          servingSuggestion: '新飲み方',
        },
        sources: [{ title: '蔵元公式', url: 'https://example.com/kuramoto' }],
        characterCount: 16,
        warnings: [],
      });

      expect(afterDesc.values.summary).toBe('新ひとこと');
      expect(afterDesc.values.sources).toHaveLength(1);
      expect(Array.from(afterDesc.userEditedFields)).toEqual(
        expect.arrayContaining([
          'name',
          'description.summary',
          'description.tasteProfile',
          'description.background',
          'description.servingSuggestion',
          'sources',
        ])
      );

      const afterPrice = applyReferencePriceToFormValues(
        afterDesc.values,
        afterDesc.userEditedFields,
        {
          referencePrice: {
            estimatedPriceYen: 5500,
            fetchedDate: '2026-12-02',
            estimationBasis: 'inferred',
            note: '定価から推測',
          },
          warnings: [],
        }
      );

      expect(afterPrice.values.estimatedPriceYen).toBe('5500');
      expect(afterPrice.values.estimationBasis).toBe('inferred');
      expect(afterPrice.values.referencePriceNote).toBe('定価から推測');
      expect(afterPrice.userEditedFields.has('referencePrice')).toBe(true);
    });

    it('流用変換（applyReuseDraftToFormValues + clonePhotosForBottle）で状態・購入・メモが初期化され写真のみ独立複製されること', () => {
      const srcPhoto = SAMPLE_PHOTOS[0]!;
      const sourceBottle: BottleRecord = {
        ...createNewBottle({
          name: '流用元銘柄',
          category: '日本酒',
          status: 'finished',
          openedDate: '2026-11-01',
          finishedDate: '2026-11-10',
          purchaseInfo: {
            purchaseDate: '2026-10-20',
            purchasePlace: '酒販店',
            purchasePriceYen: 3200,
          },
          tastingNote: '美味しかった',
          wantToBuyAgain: true,
          photoIds: [srcPhoto.id],
          primaryPhotoId: srcPhoto.id,
          userEditedFields: ['name'],
        }),
      };

      const withPhotos = applyReuseDraftToFormValues(sourceBottle, { copyPhotos: true });
      expect(withPhotos.values.name).toBe('流用元銘柄');
      expect(withPhotos.values.status).toBe('unopened');
      expect(withPhotos.values.openedDate).toBe('');
      expect(withPhotos.values.finishedDate).toBe('');
      expect(withPhotos.values.purchaseDate).toBe('');
      expect(withPhotos.values.purchasePlace).toBe('');
      expect(withPhotos.values.purchasePriceYen).toBe('');
      expect(withPhotos.values.tastingNote).toBe('');
      expect(withPhotos.values.wantToBuyAgain).toBe(false);
      expect(withPhotos.photosToClone).toHaveLength(1);

      const cloned = clonePhotosForBottle(
        [srcPhoto],
        withPhotos.photosToClone,
        '00000000-0000-4000-8000-000000000999',
        '2026-12-02T00:00:00.000Z'
      );
      expect(cloned).toHaveLength(1);
      expect(cloned[0]!.id).toBe(withPhotos.photosToClone[0]!.newPhotoId);
      expect(cloned[0]!.id).not.toBe(srcPhoto.id);
      expect(cloned[0]!.bottleId).toBe('00000000-0000-4000-8000-000000000999');
      expect(cloned[0]!.driveFileId).toBeNull();
      expect(cloned[0]!.deleted).toBe(false);

      const withoutPhotos = applyReuseDraftToFormValues(sourceBottle, { copyPhotos: false });
      expect(withoutPhotos.photosToClone).toHaveLength(0);
      expect(withoutPhotos.draft.photoIds).toEqual([]);
    });
  });

  describe('validateSourceUrlInput / ターゲット構築', () => {
    it('有効な http/https URL のみ受理し、空ホストや空白含み URL を拒否すること', () => {
      expect(validateSourceUrlInput('  https://example.com/sake  ')).toEqual({
        valid: true,
        url: 'https://example.com/sake',
      });
      expect(validateSourceUrlInput('https://').valid).toBe(false);
      expect(validateSourceUrlInput('https://example.com/a b').valid).toBe(false);
      expect(validateSourceUrlInput('javascript:alert(1)').valid).toBe(false);
      expect(validateSourceUrlInput('   ').valid).toBe(false);
    });

    it('説明修正・相場再推定・重複チェックのターゲットを正しく構築できること', () => {
      const values = {
        ...createInitialBottleFormValues(),
        name: '  テストワイン  ',
        category: 'ワイン' as const,
        volumeMl: '750',
        abv: '13.5',
        attributes: { vintageYear: '2018', brewery: '不正キー' },
        estimatedPriceYen: '',
        estimationBasis: 'market' as const,
      };

      const expTarget = buildExplanationCorrectionTargetFromForm(values);
      expect(expTarget.name).toBe('テストワイン');
      expect(expTarget.categoryAttributes).toEqual({ vintageYear: 2018 });

      const priceTarget = buildReferencePriceEstimateTargetFromForm(values);
      expect(priceTarget.currentReferencePrice).toBeNull();

      const dupTarget = buildDuplicateCheckTargetFromForm(values);
      expect(dupTarget).toEqual({
        name: 'テストワイン',
        category: 'ワイン',
        volumeMl: 750,
        vintageYear: 2018,
      });
    });
  });

  describe('validateAndBuildBottleSubmission', () => {
    const baseCtx = {
      photoIds: [],
      primaryPhotoId: null,
      userEditedFields: new Set<string>(),
      nowIso: '2026-12-02T00:00:00.000Z',
    };

    it('銘柄名未入力・不正暦日・範囲外数値を拒否すること', () => {
      const emptyName = validateAndBuildBottleSubmission(createInitialBottleFormValues(), baseCtx);
      expect(emptyName.ok).toBe(false);

      const invalidDate = validateAndBuildBottleSubmission(
        { ...createInitialBottleFormValues(), name: 'テスト酒', purchaseDate: '2026-02-30' },
        baseCtx
      );
      expect(invalidDate.ok).toBe(false);

      const invalidVolume = validateAndBuildBottleSubmission(
        { ...createInitialBottleFormValues(), name: 'テスト酒', volumeMl: '0' },
        baseCtx
      );
      expect(invalidVolume.ok).toBe(false);

      const invalidAbv = validateAndBuildBottleSubmission(
        { ...createInitialBottleFormValues(), name: 'テスト酒', abv: '101' },
        baseCtx
      );
      expect(invalidAbv.ok).toBe(false);

      const negativePrice = validateAndBuildBottleSubmission(
        { ...createInitialBottleFormValues(), name: 'テスト酒', purchasePriceYen: '-1' },
        baseCtx
      );
      expect(negativePrice.ok).toBe(false);

      const decimalVintage = validateAndBuildBottleSubmission(
        {
          ...createInitialBottleFormValues(),
          name: '小数ヴィンテージワイン',
          category: 'ワイン',
          attributes: { vintageYear: 2020.5 },
        },
        baseCtx
      );
      expect(decimalVintage.ok).toBe(false);

      const nonNumericVintage = validateAndBuildBottleSubmission(
        {
          ...createInitialBottleFormValues(),
          name: '非数値ヴィンテージワイン',
          category: 'スパークリングワイン',
          attributes: { vintageYear: 'abc' },
        },
        baseCtx
      );
      expect(nonNumericVintage.ok).toBe(false);

      const validIntegerVintage = validateAndBuildBottleSubmission(
        {
          ...createInitialBottleFormValues(),
          name: '正常ヴィンテージワイン',
          category: 'ワイン',
          attributes: { vintageYear: '2020' },
        },
        baseCtx
      );
      expect(validIntegerVintage.ok).toBe(true);
      if (validIntegerVintage.ok) {
        expect(validIntegerVintage.payload.categoryAttributes).toEqual({ vintageYear: 2020 });
      }
    });

    it('状態別の不要日付をクリアし、購入価格と相場目安を独立構築すること', () => {
      const unopenedRes = validateAndBuildBottleSubmission(
        {
          ...createInitialBottleFormValues(),
          name: '未開封酒',
          status: 'unopened',
          openedDate: '2026-12-01',
          finishedDate: '2026-12-02',
          disposedDate: '2026-12-02',
          purchasePriceYen: '3000',
          estimatedPriceYen: '',
          estimationBasis: 'market',
          referencePriceNote: 'メモのみ',
        },
        baseCtx
      );
      expect(unopenedRes.ok).toBe(true);
      if (unopenedRes.ok) {
        expect(unopenedRes.payload.openedDate).toBeNull();
        expect(unopenedRes.payload.finishedDate).toBeNull();
        expect(unopenedRes.payload.disposedDate).toBeNull();
        expect(unopenedRes.payload.purchaseInfo?.purchasePriceYen).toBe(3000);
        expect(unopenedRes.payload.referencePrice).toEqual({
          estimatedPriceYen: null,
          fetchedDate: null,
          note: 'メモのみ',
        });
      }

      const openedRes = validateAndBuildBottleSubmission(
        {
          ...createInitialBottleFormValues(),
          name: '開封済酒',
          status: 'opened',
          openedDate: '2026-12-01',
          finishedDate: '2026-12-02',
          disposedDate: '2026-12-02',
        },
        baseCtx
      );
      expect(openedRes.ok).toBe(true);
      if (openedRes.ok) {
        expect(openedRes.payload.openedDate).toBe('2026-12-01');
        expect(openedRes.payload.finishedDate).toBeNull();
        expect(openedRes.payload.disposedDate).toBeNull();
      }
    });

    it('既存ボトル編集時は id/createdAt を引き継ぎ、updatedAt のみ現在時刻へ更新すること', () => {
      const initial = SAMPLE_BOTTLES[0]!;
      const values = createInitialBottleFormValues(initial);
      values.name = '更新後銘柄';

      const res = validateAndBuildBottleSubmission(values, {
        ...baseCtx,
        initialBottle: initial,
        photoIds: initial.photoIds,
        primaryPhotoId: initial.primaryPhotoId,
        userEditedFields: new Set(['name']),
      });

      expect(res.ok).toBe(true);
      if (res.ok && 'id' in res.payload) {
        expect(res.payload.id).toBe(initial.id);
        expect(res.payload.createdAt).toBe(initial.createdAt);
        expect(res.payload.updatedAt).toBe('2026-12-02T00:00:00.000Z');
        expect(res.payload.name).toBe('更新後銘柄');
        expect(res.payload.userEditedFields).toEqual(['name']);
      } else {
        throw new Error('編集ペイロードに id が含まれていません');
      }
    });

    it('自由記述フィールドの文字数上限以内は保存可能で、超過時はエラーで拒否すること', () => {
      const base = createInitialBottleFormValues();
      const validValues = {
        ...base,
        name: '銘'.repeat(BOTTLE_TEXT_MAX_LENGTHS.name),
        tastingNote: '感'.repeat(BOTTLE_TEXT_MAX_LENGTHS.tastingNote),
        purchasePlace: '店'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText),
        referencePriceNote: '補'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText),
        summary: '要'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection),
        attributes: { brewery: '蔵'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText) },
      };
      expect(validateAndBuildBottleSubmission(validValues, baseCtx).ok).toBe(true);

      expect(
        validateAndBuildBottleSubmission(
          { ...base, name: '銘'.repeat(BOTTLE_TEXT_MAX_LENGTHS.name + 1) },
          baseCtx
        ).ok
      ).toBe(false);
      expect(
        validateAndBuildBottleSubmission(
          { ...base, name: '日本酒', tastingNote: '感'.repeat(BOTTLE_TEXT_MAX_LENGTHS.tastingNote + 1) },
          baseCtx
        ).ok
      ).toBe(false);
      expect(
        validateAndBuildBottleSubmission(
          { ...base, name: '日本酒', summary: '要'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection + 1) },
          baseCtx
        ).ok
      ).toBe(false);
      expect(
        validateAndBuildBottleSubmission(
          {
            ...base,
            name: '日本酒',
            attributes: { brewery: '蔵'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText + 1) },
          },
          baseCtx
        ).ok
      ).toBe(false);

      const overUrl = `https://example.com/${'a'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText)}`;
      expect(validateSourceUrlInput(overUrl).valid).toBe(false);
    });
  });

  describe('isNumberCategoryAttribute と getBottleVintageYear', () => {
    it('数値型属性キーを定義ベースで判定できること', () => {
      expect(isNumberCategoryAttribute('ワイン', 'vintageYear')).toBe(true);
      expect(isNumberCategoryAttribute('スパークリングワイン', 'vintageYear')).toBe(true);
      expect(isNumberCategoryAttribute('ワイン', 'grapeVarieties')).toBe(false);
      expect(isNumberCategoryAttribute('スパークリングワイン', 'sparklingType')).toBe(false);
      expect(isNumberCategoryAttribute('日本酒', 'vintageYear')).toBe(false);
      expect(isNumberCategoryAttribute('ウイスキー', 'distillery')).toBe(false);
    });

    it('ワイン・スパークリングワインの vintageYear を安全に抽出し、未設定や対象外種類では null を返すこと', () => {
      expect(
        getBottleVintageYear({ category: 'ワイン', categoryAttributes: { vintageYear: 2018 } })
      ).toBe(2018);
      expect(
        getBottleVintageYear({
          category: 'スパークリングワイン',
          categoryAttributes: { vintageYear: null },
        })
      ).toBeNull();
      expect(
        getBottleVintageYear({ category: 'ワイン', categoryAttributes: {} })
      ).toBeNull();
      expect(
        getBottleVintageYear({
          category: 'ワイン',
          categoryAttributes: { vintageYear: Number.NaN },
        })
      ).toBeNull();
      expect(
        getBottleVintageYear({
          category: '日本酒',
          categoryAttributes: { vintageYear: 2020 },
        })
      ).toBeNull();
    });
  });
});

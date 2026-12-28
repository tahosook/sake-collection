import { describe, it, expect } from 'vitest';
import {
  MAX_GEMINI_BATCH_SIZE,
  CATEGORY_DESCRIPTION_AXES,
  REFERENCE_PRICE_PROMPT_RULES,
  buildCategoryAttributesPromptGuide,
  buildGeminiConsultationPrompt,
  extractJsonFromText,
  parseEstimatedPriceYen,
  parseAndValidateGeminiJson,
  mergeGeminiPayloadIntoBottle,
  GeminiImportPayload,
} from '../src/domain/geminiPrompt';
import {
  findDuplicateBottles,
  createReuseDraftFromBottle,
  createBottlesBatch,
  createNewBottle,
  CreateBottleInput,
} from '../src/domain/bottleUtils';
import { SAKE_CATEGORIES } from '../src/types/sake';
import {
  CATEGORY_ATTRIBUTE_DEFS,
  CATEGORY_ATTRIBUTE_LABELS,
} from '../src/domain/categories';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';

describe('Gemini 相談・取り込み・ドメインロジックテスト (PR #6)', () => {
  describe('CATEGORY_DESCRIPTION_AXES & buildGeminiConsultationPrompt', () => {
    it('固定12種類すべての解説軸と属性ラベルが漏れなく定義されていること', () => {
      for (const cat of SAKE_CATEGORIES) {
        const axes = CATEGORY_DESCRIPTION_AXES[cat];
        expect(axes).toBeDefined();
        expect(axes.tasteAxis.length).toBeGreaterThan(0);
        expect(axes.backgroundAxis.length).toBeGreaterThan(0);
        expect(axes.servingAxis.length).toBeGreaterThan(0);
        expect(CATEGORY_ATTRIBUTE_LABELS[cat]).toBeDefined();
      }
    });

    it('相談用プロンプトが構造・必須JSONキー・全12種・全属性キー・相場ルール・単体/一括モード切替と文字数上限を満たすこと', () => {
      const singlePrompt = buildGeminiConsultationPrompt({
        todayDate: '2026-11-09',
      });
      const batchPrompt = buildGeminiConsultationPrompt({
        todayDate: '2026-11-09',
        allowBatch: true,
      });

      // 軽量化目標文字数に収まっていること（単体 <= 2400字、一括 <= 2700字）
      expect(singlePrompt.length).toBeLessThanOrEqual(2400);
      expect(batchPrompt.length).toBeLessThanOrEqual(2700);

      // 相場ルールの単一正本と不変条件（4根拠 (a)〜(d)・"market"/"inferred"/null・description非記述）
      expect(singlePrompt).toContain(REFERENCE_PRICE_PROMPT_RULES);
      expect(batchPrompt).toContain(REFERENCE_PRICE_PROMPT_RULES);
      expect(REFERENCE_PRICE_PROMPT_RULES).not.toContain('description');
      for (const token of ['"market"', '"inferred"', '(a)', '(b)', '(c)', '(d)', 'estimatedPriceYen: null']) {
        expect(REFERENCE_PRICE_PROMPT_RULES).toContain(token);
      }

      // 登録時プロンプトの価格調査・容量未確定フォールバック不変条件（null時理由note記載は追加しない）
      for (const prompt of [singlePrompt, batchPrompt]) {
        expect(prompt).toContain('別途Web検索');
        expect(prompt).toContain('標準流通容量');
        expect(prompt).toContain('volumeMl: null');
        expect(prompt).not.toContain('note に理由を簡潔に記載');
      }

      // 必須 JSON スキーマキーと正確さ・分類の不変条件
      for (const key of [
        '"name"',
        '"category"',
        '"abv"',
        '"volumeMl"',
        '"categoryAttributes"',
        '"description"',
        '"summary"',
        '"tasteProfile"',
        '"background"',
        '"servingSuggestion"',
        '"sources"',
        '"referencePrice"',
        '"estimatedPriceYen"',
        '"estimationBasis"',
        '"note"',
      ]) {
        expect(singlePrompt).toContain(key);
        expect(batchPrompt).toContain(key);
      }

      expect(singlePrompt).toContain('「不明」');
      expect(singlePrompt).toContain('300〜500');
      expect(singlePrompt).toContain(`${SAKE_CATEGORIES.length}種類`);
      expect(singlePrompt).toContain('スパークリングワイン');
      expect(singlePrompt).toContain('梅酒・果実酒');
      expect(singlePrompt).toContain('その他');

      for (const cat of SAKE_CATEGORIES) {
        expect(singlePrompt).toContain(cat);
        for (const attrKey of Object.keys(CATEGORY_ATTRIBUTE_LABELS[cat])) {
          expect(singlePrompt).toContain(attrKey);
        }
      }

      // 単体モード (既定 allowBatch: false) は cropBox を含まず、一括モードのみ含むこと
      expect(singlePrompt).not.toContain('cropBox');
      expect(batchPrompt).toContain('cropBox');
      expect(batchPrompt).toContain(`最大${MAX_GEMINI_BATCH_SIZE}本`);
    });

    it('buildCategoryAttributesPromptGuide が固定12種の順序と CATEGORY_ATTRIBUTE_DEFS の全属性キーを過不足なく含み相談プロンプトへ組み込まれること', () => {
      const guide = buildCategoryAttributesPromptGuide();
      const lines = guide.split('\n');
      expect(lines).toHaveLength(SAKE_CATEGORIES.length);

      SAKE_CATEGORIES.forEach((cat, idx) => {
        const line = lines[idx]!;
        expect(line.startsWith(`- ${cat}: `)).toBe(true);
        const defs = CATEGORY_ATTRIBUTE_DEFS[cat];
        if (defs.length === 0) {
          expect(line).toContain('{}');
        } else {
          for (const def of defs) {
            expect(line).toContain(`${def.key}（${def.promptHint ?? def.label}）`);
          }
        }
      });

      const prompt = buildGeminiConsultationPrompt({ todayDate: '2026-11-09' });
      expect(prompt).toContain(guide);
    });

    it('特定種類ヒントおよび他種類の詳細記述軸がプロンプトに含まれないこと', () => {
      const prompt = buildGeminiConsultationPrompt();

      expect(prompt).not.toContain('お酒の種類ヒント');
      expect(prompt).not.toContain('の可能性が高いです');
      for (const cat of SAKE_CATEGORIES) {
        const axes = CATEGORY_DESCRIPTION_AXES[cat];
        expect(prompt).not.toContain(`【${cat}の解説（description）の記述軸】`);
        expect(prompt).not.toContain(axes.tasteAxis);
        expect(prompt).not.toContain(axes.backgroundAxis);
        expect(prompt).not.toContain(axes.servingAxis);
      }
    });

    it('見本 JSON にコメントが含まれず、そのまま JSON.parse・取り込み検証を警告0件で通過し fetchedDate が当日補完されること', () => {
      for (const prompt of [
        buildGeminiConsultationPrompt({ todayDate: '2026-11-19' }),
        buildGeminiConsultationPrompt({ todayDate: '2026-11-19', allowBatch: true }),
      ]) {
        const extracted = extractJsonFromText(prompt);
        expect(extracted).not.toContain('/*');
        expect(extracted).not.toContain('*/');
        expect(() => JSON.parse(extracted) as unknown).not.toThrow();

        const validated = parseAndValidateGeminiJson(extracted, { todayDate: '2026-11-19' });
        expect(validated.success).toBe(true);
        if (validated.success) {
          expect(validated.warnings).toHaveLength(0);
          expect(validated.data.referencePrice?.fetchedDate).toBe('2026-11-19');
          expect(validated.data.referencePrice?.estimationBasis).toBe('market');
        }

        expect(prompt).toContain('vintageYear');
        expect(prompt).toContain('sherryType');
      }
    });
  });

  describe('parseAndValidateGeminiJson', () => {
    const validJsonText = `
\`\`\`json
{
  "name": "純米大吟醸 鳳凰",
  "category": "日本酒",
  "abv": 16.0,
  "volumeMl": 720,
  "categoryAttributes": {
    "brewery": "鳳凰酒造",
    "ricePolishingRatio": "45%",
    "specificName": "純米大吟醸"
  },
  "description": {
    "summary": "山田錦を極限まで磨いた純米大吟醸。",
    "tasteProfile": "洋梨のような華やかな香りと透明感のある旨味。",
    "background": "伝統蔵が契約栽培米のみで醸す限定酒。",
    "servingSuggestion": "冷酒でワイングラスがおすすめ。"
  },
  "sources": [
    {
      "title": "公式サイト",
      "url": "https://example.com/houou"
    }
  ],
  "referencePrice": {
    "estimatedPriceYen": 3500,
    "fetchedDate": "2026-11-09",
    "note": "720ml 税込希望小売価格"
  }
}
\`\`\`
`;

    it('有効な Markdown コードブロック付き JSON を正しく抽出・パースできること', () => {
      const res = parseAndValidateGeminiJson(validJsonText);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.name).toBe('純米大吟醸 鳳凰');
        expect(res.data.category).toBe('日本酒');
        expect(res.data.abv).toBe(16.0);
        expect(res.data.volumeMl).toBe(720);
        expect(res.data.categoryAttributes['brewery']).toBe('鳳凰酒造');
        expect(res.data.description?.summary).toContain('純米大吟醸');
        expect(res.data.sources[0]?.url).toBe('https://example.com/houou');
        expect(res.data.referencePrice?.estimatedPriceYen).toBe(3500);
        expect(res.data.referencePrice?.fetchedDate).toBe('2026-11-09');
        expect(res.warnings).toHaveLength(0);
      }
    });

    it('前後に挨拶文があるテキストから JSON オブジェクト部分を抽出できること', () => {
      const textWithGreeting = `こんにちは！お酒の情報を抽出しました。\n{"name":"テスト酒","category":"ウイスキー"}\nご確認ください！`;
      const res = parseAndValidateGeminiJson(textWithGreeting);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.name).toBe('テスト酒');
        expect(res.data.category).toBe('ウイスキー');
      }
    });

    it('壊れた JSON 文字列はエラーとなり弾かれること', () => {
      const broken = '```json\n{ "name": "壊れたお酒", category: 不正なJSON\n```';
      const res = parseAndValidateGeminiJson(broken);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.errors[0]).toContain('JSONの形式が正しくありません');
      }
    });

    it('必須項目 name が欠落または空欄の場合はエラーとなること', () => {
      const noName = JSON.stringify({ category: '日本酒', abv: 15 });
      const res = parseAndValidateGeminiJson(noName);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.errors.some((e) => e.includes('名前（銘柄名）'))).toBe(true);
      }
    });

    it('未知の種類（固定12種以外）の場合はエラーとなること', () => {
      for (const invalidCat of ['テキーラ', '紹興酒', 'シャンパン']) {
        const unknownCat = JSON.stringify({ name: `テスト_${invalidCat}`, category: invalidCat });
        const res = parseAndValidateGeminiJson(unknownCat);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.errors.some((e) => e.includes(`種類「${invalidCat}」は未対応です`))).toBe(true);
        }
      }
    });

    it('新設種類（スパークリングワイン・梅酒・果実酒）の属性と年号検証が正しく動作すること', () => {
      const sparklingRes = parseAndValidateGeminiJson(
        JSON.stringify({
          name: 'ドン・ペリニヨン',
          category: 'スパークリングワイン',
          abv: 12.5,
          volumeMl: 750,
          categoryAttributes: {
            grapeVarieties: 'シャルドネ、ピノ・ノワール',
            region: 'フランス シャンパーニュ',
            sparklingType: '白・ブリュット（瓶内二次発酵）',
            vintageYear: 2013,
          },
        })
      );
      expect(sparklingRes.success).toBe(true);
      if (sparklingRes.success) {
        expect(sparklingRes.data.category).toBe('スパークリングワイン');
        expect(sparklingRes.data.categoryAttributes['sparklingType']).toBe('白・ブリュット（瓶内二次発酵）');
        expect(sparklingRes.data.categoryAttributes['vintageYear']).toBe(2013);
        expect(sparklingRes.warnings).toHaveLength(0);
      }

      const invalidYearSparkling = parseAndValidateGeminiJson(
        JSON.stringify({
          name: '不正年号スパークリング',
          category: 'スパークリングワイン',
          categoryAttributes: { vintageYear: 1700 },
        })
      );
      expect(invalidYearSparkling.success).toBe(true);
      if (invalidYearSparkling.success) {
        expect(invalidYearSparkling.data.categoryAttributes['vintageYear']).toBeNull();
        expect(
          invalidYearSparkling.warnings.some((w) => w.includes('スパークリングワインの年号（ヴィンテージ）'))
        ).toBe(true);
      }

      // 小数 vintageYear (例: 2020.5) は null に丸めて警告を出し、整数 2020 は受理すること
      const decimalYearWine = parseAndValidateGeminiJson(
        JSON.stringify({
          name: '小数ヴィンテージワイン',
          category: 'ワイン',
          categoryAttributes: { vintageYear: 2020.5 },
        })
      );
      expect(decimalYearWine.success).toBe(true);
      if (decimalYearWine.success) {
        expect(decimalYearWine.data.categoryAttributes['vintageYear']).toBeNull();
        expect(decimalYearWine.warnings.length).toBeGreaterThan(0);
      }

      const integerYearWine = parseAndValidateGeminiJson(
        JSON.stringify({
          name: '整数ヴィンテージワイン',
          category: 'ワイン',
          categoryAttributes: { vintageYear: 2020 },
        })
      );
      expect(integerYearWine.success).toBe(true);
      if (integerYearWine.success) {
        expect(integerYearWine.data.categoryAttributes['vintageYear']).toBe(2020);
        expect(integerYearWine.warnings).toHaveLength(0);
      }

      const fruitRes = parseAndValidateGeminiJson(
        JSON.stringify({
          name: '鶴梅 完熟',
          category: '梅酒・果実酒',
          abv: 10.0,
          volumeMl: 720,
          categoryAttributes: {
            fruit: '紀州南高梅',
            baseLiquor: '日本酒',
            producer: '平和酒造',
            brewery: '未定義キー警告確認用',
          },
        })
      );
      expect(fruitRes.success).toBe(true);
      if (fruitRes.success) {
        expect(fruitRes.data.category).toBe('梅酒・果実酒');
        expect(fruitRes.data.categoryAttributes['fruit']).toBe('紀州南高梅');
        expect(fruitRes.data.categoryAttributes['baseLiquor']).toBe('日本酒');
        expect(fruitRes.data.categoryAttributes['producer']).toBe('平和酒造');
        expect(fruitRes.data.categoryAttributes['brewery']).toBeUndefined();
        expect(fruitRes.warnings.some((w) => w.includes('梅酒・果実酒に未定義の属性キー「brewery」'))).toBe(true);
      }
    });

    it('度数や容量が不正な数値（範囲外・負数）の場合はエラーとなること', () => {
      const invalidNumbers = JSON.stringify({
        name: '不正数値酒',
        category: '焼酎',
        abv: 120, // 100超
        volumeMl: -500, // 負数
      });
      const res = parseAndValidateGeminiJson(invalidNumbers);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.errors.some((e) => e.includes('度数（abv）'))).toBe(true);
        expect(res.errors.some((e) => e.includes('容量（volumeMl）'))).toBe(true);
      }
    });

    it('度数・容量・相場目安の単一数値文字列を警告付きで正規化受理し、真偽値や曖昧文字列等は拒否すること', () => {
      const normalizedRes = parseAndValidateGeminiJson({
        name: '単位付き正規化テスト酒',
        category: '日本酒',
        abv: '15%',
        volumeMl: '720ml',
        referencePrice: {
          estimatedPriceYen: '¥3,500円',
          estimationBasis: 'market',
          note: '720ml 実売目安',
        },
      });
      expect(normalizedRes.success).toBe(true);
      if (normalizedRes.success) {
        expect(normalizedRes.data.abv).toBe(15);
        expect(normalizedRes.data.volumeMl).toBe(720);
        expect(normalizedRes.data.referencePrice?.estimatedPriceYen).toBe(3500);
        expect(normalizedRes.warnings.some((w) => w.includes('abv'))).toBe(true);
        expect(normalizedRes.warnings.some((w) => w.includes('volumeMl'))).toBe(true);
        expect(normalizedRes.warnings.some((w) => w.includes('estimatedPriceYen'))).toBe(true);
      }

      const normalizedCommaVol = parseAndValidateGeminiJson({
        name: '一升瓶テスト',
        category: '焼酎',
        abv: '25.0度',
        volumeMl: '1,800ML',
        referencePrice: {
          estimatedPriceYen: '2,400',
        },
      });
      expect(normalizedCommaVol.success).toBe(true);
      if (normalizedCommaVol.success) {
        expect(normalizedCommaVol.data.abv).toBe(25);
        expect(normalizedCommaVol.data.volumeMl).toBe(1800);
        expect(normalizedCommaVol.data.referencePrice?.estimatedPriceYen).toBe(2400);
      }

      // 厳格エラー拒否ケース: 真偽値・レンジ・外貨・別単位・曖昧文字・負数・範囲外
      const rejectedInputs = [
        { abv: true, volumeMl: false, estimatedPriceYen: true },
        { abv: '不明', volumeMl: 'abc', estimatedPriceYen: '約3500円' },
        { abv: '15-16%', volumeMl: '720-750ml', estimatedPriceYen: '3000〜4000' },
        { abv: '120%', volumeMl: '1.8L', estimatedPriceYen: '$50' },
        { abv: '-5%', volumeMl: '0.4ml', estimatedPriceYen: '-100' },
        { abv: '', volumeMl: '', estimatedPriceYen: '' },
      ];
      for (const bad of rejectedInputs) {
        const res = parseAndValidateGeminiJson({
          name: '厳格拒否テスト酒',
          category: '日本酒',
          abv: bad.abv,
          volumeMl: bad.volumeMl,
          referencePrice: {
            estimatedPriceYen: bad.estimatedPriceYen,
          },
        });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.errors.some((e) => e.includes('abv'))).toBe(true);
          expect(res.errors.some((e) => e.includes('volumeMl'))).toBe(true);
          expect(res.errors.some((e) => e.includes('estimatedPriceYen'))).toBe(true);
        }
      }

      const priceDirectOk = parseEstimatedPriceYen('3,500', { allowStringNormalization: true });
      expect(priceDirectOk.valid).toBe(true);
      if (priceDirectOk.valid) {
        expect(priceDirectOk.value).toBe(3500);
        expect(priceDirectOk.warning).toBeTruthy();
      }
      expect(parseEstimatedPriceYen('$50', { allowStringNormalization: true }).valid).toBe(false);
    });

    it('C-S2: 本文中の脚注 [1]・複数コードブロック・配列末尾脚注でも本体 JSON を正しく抽出できること', () => {
      const proseWithFootnote =
        '参照元 [1] をもとに確認しました。\n{\n  "name": "脚注混在テスト酒",\n  "category": "日本酒",\n  "sources": [{"title": "公式", "url": "https://example.com/1"}]\n}\n注記 [2]';
      const footnoteRes = parseAndValidateGeminiJson(proseWithFootnote);
      expect(footnoteRes.success).toBe(true);
      if (footnoteRes.success) {
        expect(footnoteRes.data.name).toBe('脚注混在テスト酒');
        expect(footnoteRes.data.sources).toHaveLength(1);
      }

      const multiBlocks = [
        '思考メモ:',
        '```text\n確認メモ: 表ラベルを参照\n```',
        '```json\n{"name": "複数ブロック酒", "category": "ワイン"}\n```',
      ].join('\n');
      const multiBlockRes = parseAndValidateGeminiJson(multiBlocks);
      expect(multiBlockRes.success).toBe(true);
      if (multiBlockRes.success) {
        expect(multiBlockRes.data.name).toBe('複数ブロック酒');
        expect(multiBlockRes.data.category).toBe('ワイン');
      }

      expect(extractJsonFromText('結果:\n[{"name":"A"}]\n出典 [1]')).toBe('[{"name":"A"}]');
      expect(extractJsonFromText('[]')).toBe('[]');
    });

    it('容量が正の小数であっても四捨五入後に1未満（0）になる場合はエラーとなり、1以上なら正の整数に丸められること', () => {
      const nearZeroVolume = JSON.stringify({
        name: '微小容量酒',
        category: 'その他',
        volumeMl: 0.4,
      });
      const res = parseAndValidateGeminiJson(nearZeroVolume);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.errors.some((e) => e.includes('容量（volumeMl）は正の数値または null'))).toBe(true);
      }

      // 0.5 以上の場合は 1 に丸められて受理されること
      const validSmallVolume = JSON.stringify({
        name: '最小容量酒',
        category: 'その他',
        volumeMl: 0.6,
      });
      const resValid = parseAndValidateGeminiJson(validSmallVolume);
      expect(resValid.success).toBe(true);
      if (resValid.success) {
        expect(resValid.data.volumeMl).toBe(1);
      }
    });

    it('容量に 1e309（JSON.parse で Infinity）・Infinity・-Infinity・NaN が渡された場合はエラー拒否されること', () => {
      const overflowJsonRes = parseAndValidateGeminiJson(
        '{"name":"オーバーフロー酒","category":"日本酒","volumeMl":1e309}'
      );
      expect(overflowJsonRes.success).toBe(false);
      if (!overflowJsonRes.success) {
        expect(overflowJsonRes.errors.some((e) => e.includes('volumeMl'))).toBe(true);
      }

      for (const nonFinite of [Infinity, -Infinity, NaN]) {
        const res = parseAndValidateGeminiJson({
          name: '非有限容量テスト酒',
          category: '日本酒',
          volumeMl: nonFinite,
        });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.errors.some((e) => e.includes('volumeMl'))).toBe(true);
        }
      }
    });

    it('種類に未定義の属性キーは除外され警告が出ること', () => {
      const unknownAttrs = JSON.stringify({
        name: '純米酒',
        category: '日本酒',
        categoryAttributes: {
          brewery: '山田蔵',
          distillery: '蒸留所キーは日本酒には存在しない',
        },
      });
      const res = parseAndValidateGeminiJson(unknownAttrs);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.categoryAttributes['brewery']).toBe('山田蔵');
        expect(res.data.categoryAttributes['distillery']).toBeUndefined();
        expect(res.warnings.some((w) => w.includes('未定義の属性キー'))).toBe(true);
      }
    });

    it('プロトタイプ由来の属性キー（constructor / toString / __proto__）は除外され警告が出ること', () => {
      const jsonWithProtoKeys =
        '{"name":"プロトタイプ検査酒","category":"日本酒","categoryAttributes":{"brewery":"山田蔵","constructor":"x","toString":"y","__proto__":"z"}}';
      const res = parseAndValidateGeminiJson(jsonWithProtoKeys);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(Object.keys(res.data.categoryAttributes)).toEqual(['brewery']);
        expect(res.warnings.some((w) => w.includes('constructor'))).toBe(true);
        expect(res.warnings.some((w) => w.includes('toString'))).toBe(true);
        expect(res.warnings.some((w) => w.includes('__proto__'))).toBe(true);
      }
    });

    it('不正な出典URLは除外され警告が出ること', () => {
      const invalidSources = JSON.stringify({
        name: 'ワイン',
        category: 'ワイン',
        sources: [
          { url: 'https://valid.com' },
          { url: 'not-a-valid-url' },
        ],
      });
      const res = parseAndValidateGeminiJson(invalidSources);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.sources).toHaveLength(1);
        expect(res.data.sources[0]?.url).toBe('https://valid.com');
        expect(res.warnings.some((w) => w.includes('不正な形式の出典URL'))).toBe(true);
      }
    });

    it('相場目安の取得日がない場合は警告なしで当日補完し、不正日付時は警告付きで当日補完すること', () => {
      const noFetchedDate = JSON.stringify({
        name: 'ウイスキー',
        category: 'ウイスキー',
        referencePrice: {
          estimatedPriceYen: 5000,
        },
      });
      const resOmitted = parseAndValidateGeminiJson(noFetchedDate, { todayDate: '2026-11-09' });
      expect(resOmitted.success).toBe(true);
      if (resOmitted.success) {
        expect(resOmitted.data.referencePrice?.estimatedPriceYen).toBe(5000);
        expect(resOmitted.data.referencePrice?.fetchedDate).toBe('2026-11-09');
        expect(resOmitted.warnings).toHaveLength(0);
      }

      const invalidFetchedDate = JSON.stringify({
        name: 'ウイスキー',
        category: 'ウイスキー',
        referencePrice: {
          estimatedPriceYen: 5000,
          fetchedDate: '2026-99-99',
        },
      });
      const resInvalid = parseAndValidateGeminiJson(invalidFetchedDate, { todayDate: '2026-11-09' });
      expect(resInvalid.success).toBe(true);
      if (resInvalid.success) {
        expect(resInvalid.data.referencePrice?.fetchedDate).toBe('2026-11-09');
        expect(resInvalid.warnings.some((w) => w.includes('2026-11-09'))).toBe(true);
      }
    });

    it('相場目安の根拠区分（estimationBasis）が仕様どおり検証・正規化されること', () => {
      // 1. market: 警告なし
      const marketRes = parseAndValidateGeminiJson({
        name: 'テスト酒A',
        category: '日本酒',
        referencePrice: {
          estimatedPriceYen: 3200,
          fetchedDate: '2026-11-29',
          estimationBasis: 'market',
          note: '720ml 国内酒販店の税込実売目安',
        },
      });
      expect(marketRes.success).toBe(true);
      if (marketRes.success) {
        expect(marketRes.data.referencePrice?.estimationBasis).toBe('market');
        expect(marketRes.warnings).toHaveLength(0);
      }

      // 2. inferred + 根拠メモあり: 警告なし
      const inferredRes = parseAndValidateGeminiJson({
        name: 'テスト酒B',
        category: '日本酒',
        referencePrice: {
          estimatedPriceYen: 3800,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
          note: '720ml メーカー希望小売価格（税込定価）から推測',
        },
      });
      expect(inferredRes.success).toBe(true);
      if (inferredRes.success) {
        expect(inferredRes.data.referencePrice?.estimationBasis).toBe('inferred');
        expect(inferredRes.data.referencePrice?.note).toBe('720ml メーカー希望小売価格（税込定価）から推測');
        expect(inferredRes.warnings).toHaveLength(0);
      }

      // 3. 大文字・前後空白の正規化
      const trimmedUpperRes = parseAndValidateGeminiJson({
        name: 'テスト酒C',
        category: 'ワイン',
        referencePrice: {
          estimatedPriceYen: 4500,
          fetchedDate: '2026-11-29',
          estimationBasis: '  INFERRED ',
          note: '同格の赤ワイン750ml相場から推測',
        },
      });
      expect(trimmedUpperRes.success).toBe(true);
      if (trimmedUpperRes.success) {
        expect(trimmedUpperRes.data.referencePrice?.estimationBasis).toBe('inferred');
        expect(trimmedUpperRes.warnings).toHaveLength(0);
      }

      // 4. inferred だが note が空欄の場合は警告付きで通す
      const inferredNoNoteRes = parseAndValidateGeminiJson({
        name: 'テスト酒D',
        category: '焼酎',
        referencePrice: {
          estimatedPriceYen: 2200,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
        },
      });
      expect(inferredNoNoteRes.success).toBe(true);
      if (inferredNoNoteRes.success) {
        expect(inferredNoNoteRes.data.referencePrice?.estimationBasis).toBe('inferred');
        expect(inferredNoNoteRes.warnings.some((w) => w.includes('推測根拠のメモ（note）が空欄'))).toBe(true);
      }

      // 5. 省略・null・空文字（旧フォーマット互換）は undefined で警告なし
      for (const emptyBasis of [undefined, null, '', '   ']) {
        const legacyRes = parseAndValidateGeminiJson({
          name: 'テスト酒E',
          category: '日本酒',
          referencePrice: {
            estimatedPriceYen: 3000,
            fetchedDate: '2026-11-29',
            ...(emptyBasis !== undefined ? { estimationBasis: emptyBasis } : {}),
          },
        });
        expect(legacyRes.success).toBe(true);
        if (legacyRes.success) {
          expect(legacyRes.data.referencePrice?.estimationBasis).toBeUndefined();
          expect(legacyRes.warnings).toHaveLength(0);
        }
      }

      // 6. 未知文字列・非文字列は警告付きで未指定フォールバック
      for (const invalidBasis of ['guess', 123]) {
        const fallbackRes = parseAndValidateGeminiJson({
          name: 'テスト酒F',
          category: 'ジン',
          referencePrice: {
            estimatedPriceYen: 4000,
            fetchedDate: '2026-11-29',
            estimationBasis: invalidBasis,
          },
        });
        expect(fallbackRes.success).toBe(true);
        if (fallbackRes.success) {
          expect(fallbackRes.data.referencePrice?.estimationBasis).toBeUndefined();
          expect(fallbackRes.warnings.some((w) => w.includes('根拠区分（estimationBasis）'))).toBe(true);
        }
      }

      // 7. estimatedPriceYen === null のとき非空 estimationBasis は除外され警告、null なら警告なし
      const nullPriceWithBasis = parseAndValidateGeminiJson({
        name: 'テスト酒G',
        category: 'ウイスキー',
        referencePrice: {
          estimatedPriceYen: null,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
        },
      });
      expect(nullPriceWithBasis.success).toBe(true);
      if (nullPriceWithBasis.success) {
        expect(nullPriceWithBasis.data.referencePrice?.estimatedPriceYen).toBeNull();
        expect(nullPriceWithBasis.data.referencePrice?.estimationBasis).toBeUndefined();
        expect(nullPriceWithBasis.warnings.some((w) => w.includes('金額が null のため根拠区分'))).toBe(true);
      }

      const nullPriceWithNullBasis = parseAndValidateGeminiJson({
        name: 'テスト酒H',
        category: 'ウイスキー',
        referencePrice: {
          estimatedPriceYen: null,
          fetchedDate: null,
          estimationBasis: null,
        },
      });
      expect(nullPriceWithNullBasis.success).toBe(true);
      if (nullPriceWithNullBasis.success) {
        expect(nullPriceWithNullBasis.data.referencePrice).toBeNull();
        expect(nullPriceWithNullBasis.warnings).toHaveLength(0);
      }
    });

    it('sources の URL 検証が isValidHttpUrl（ホスト名必須・不正ホスト拒否）と一致すること', () => {
      const res = parseAndValidateGeminiJson({
        name: 'テスト酒URL',
        category: '日本酒',
        sources: [
          { title: '有効', url: 'https://example.com/sake' },
          { title: 'ホストなし', url: 'https://' },
          { title: '不正ポートホスト', url: 'http://:8080/path' },
          { title: 'ホスト空白', url: 'https://exa mple.com/sake' },
        ],
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.sources).toEqual([{ title: '有効', url: 'https://example.com/sake' }]);
        expect(res.warnings).toHaveLength(3);
      }
    });
  });

  describe('mergeGeminiPayloadIntoBottle (userEditedFields 上書き防止)', () => {
    const existingBottle = createNewBottle({
      name: 'ユーザー編集した銘柄名',
      category: '日本酒',
      abv: 15.5,
      volumeMl: 720,
      categoryAttributes: {
        brewery: 'ユーザー指定の蔵元',
        specificName: '純米大吟醸',
      },
      purchaseInfo: {
        purchaseDate: '2026-10-01',
        purchasePlace: '地元の酒屋',
        purchasePriceYen: 3200,
      },
      description: {
        summary: 'ユーザーが書いた要約',
        tasteProfile: '',
        background: '',
        servingSuggestion: '',
      },
    });

    const geminiPayload: GeminiImportPayload = {
      name: 'AIが推定した銘柄名',
      category: '日本酒',
      abv: 16.0,
      volumeMl: 720,
      categoryAttributes: {
        brewery: 'AI推定蔵元',
        ricePolishingRatio: '50%',
        specificName: '純米吟醸',
      },
      description: {
        summary: 'AIが書いた要約',
        tasteProfile: '華やかな香り',
        background: '100年の歴史',
        servingSuggestion: '冷酒で',
      },
      sources: [{ url: 'https://ai-source.com' }],
      referencePrice: {
        estimatedPriceYen: 4000,
        fetchedDate: '2026-11-09',
      },
    };

    it('userEditedFields に指定された項目は上書きされず、未指定項目のみ更新されること', () => {
      // ユーザーが 'name', 'categoryAttributes.brewery', 'description.summary' を手編集したとする
      const userEditedFields = ['name', 'categoryAttributes.brewery', 'description.summary'];

      const { merged, skippedFields } = mergeGeminiPayloadIntoBottle(
        existingBottle,
        geminiPayload,
        userEditedFields
      );

      // 手編集項目は維持
      expect(merged.name).toBe('ユーザー編集した銘柄名');
      expect((merged.categoryAttributes as { brewery?: string }).brewery).toBe('ユーザー指定の蔵元');
      expect(merged.description?.summary).toBe('ユーザーが書いた要約');
      expect(skippedFields).toContain('name');
      expect(skippedFields).toContain('categoryAttributes.brewery');
      expect(skippedFields).toContain('description.summary');

      // 未編集項目は Gemini の値で更新
      expect(merged.abv).toBe(16.0);
      expect((merged.categoryAttributes as { ricePolishingRatio?: string }).ricePolishingRatio).toBe('50%');
      expect(merged.description?.tasteProfile).toBe('華やかな香り');
      expect(merged.description?.background).toBe('100年の歴史');
      expect(merged.sources).toHaveLength(1);
      expect(merged.referencePrice?.estimatedPriceYen).toBe(4000);

      // 購入価格と相場目安が混ざらないこと
      expect(merged.purchaseInfo.purchasePriceYen).toBe(3200);
      expect(merged.referencePrice?.estimatedPriceYen).toBe(4000);
    });

    it('userEditedFields に指定されている項目は現在値が空（空文字や null）でも保護され Gemini の値で上書きされないこと', () => {
      const bottleWithEmptyFields = {
        ...existingBottle,
        name: '',
        abv: null,
        volumeMl: null,
      };
      const { merged, skippedFields } = mergeGeminiPayloadIntoBottle(
        bottleWithEmptyFields,
        geminiPayload,
        ['name', 'abv', 'volumeMl']
      );

      // 空欄であっても手動編集項目なので保護される
      expect(merged.name).toBe('');
      expect(merged.abv).toBeNull();
      expect(merged.volumeMl).toBeNull();
      expect(skippedFields).toContain('name');
      expect(skippedFields).toContain('abv');
      expect(skippedFields).toContain('volumeMl');
    });

    it('未編集項目で Gemini の取り込み結果が null の場合、マージ結果も null / 空になり以前の値が残らないこと', () => {
      const bottleWithValues = {
        ...existingBottle,
        abv: 15.0,
        volumeMl: 720,
        referencePrice: {
          estimatedPriceYen: 3500,
          fetchedDate: '2026-11-01',
        },
      };

      const payloadWithNulls: GeminiImportPayload = {
        name: '銘柄名のみ判明した酒',
        category: '日本酒',
        abv: null,
        volumeMl: null,
        categoryAttributes: {},
        description: null,
        sources: [],
        referencePrice: null,
      };

      // 手編集項目なし
      const { merged, skippedFields } = mergeGeminiPayloadIntoBottle(
        bottleWithValues,
        payloadWithNulls,
        []
      );

      expect(merged.name).toBe('銘柄名のみ判明した酒');
      expect(merged.abv).toBeNull();
      expect(merged.volumeMl).toBeNull();
      expect(merged.referencePrice).toBeNull();
      expect(merged.description).toBeNull();
      expect(merged.sources).toEqual([]);
      expect(skippedFields).toHaveLength(0);
    });

    it('種類（category）が変更された場合、旧種類の属性は引き継がれず新種類の属性のみになること', () => {
      // 現在は日本酒（蔵元: 鳳凰酒造）
      const nihonshuBottle = createNewBottle({
        name: '謎のお酒',
        category: '日本酒',
        categoryAttributes: {
          brewery: '鳳凰酒造',
          specificName: '純米大吟醸',
        },
      });

      // Gemini がウイスキーと判定した場合
      const whiskyPayload: GeminiImportPayload = {
        name: '山崎 12年',
        category: 'ウイスキー',
        abv: 43.0,
        volumeMl: 700,
        categoryAttributes: {
          distillery: '山崎蒸溜所',
          ageStatement: '12年',
        },
        description: null,
        sources: [],
        referencePrice: null,
      };

      // ユーザーが旧種類の属性（brewery）を編集していたとしても、種類が変われば旧属性はクリアされる
      const { merged } = mergeGeminiPayloadIntoBottle(
        nihonshuBottle,
        whiskyPayload,
        ['categoryAttributes.brewery']
      );

      expect(merged.category).toBe('ウイスキー');
      const attrs = merged.categoryAttributes as Record<string, unknown>;
      expect(attrs['distillery']).toBe('山崎蒸溜所');
      expect(attrs['ageStatement']).toBe('12年');
      // 日本酒の旧属性が残っていないこと
      expect(attrs['brewery']).toBeUndefined();
      expect(attrs['specificName']).toBeUndefined();
    });
  });

  describe('findDuplicateBottles (重複検出)', () => {
    it('完全一致する銘柄（groupKey一致）と銘柄名一致を正しく検出し内訳を返すこと', () => {
      // SAMPLE_BOTTLES には「純米大吟醸 鳳凰」（720ml, opened）と（720ml, unopened）の2本が存在
      const res = findDuplicateBottles(SAMPLE_BOTTLES, {
        name: '純米大吟醸 鳳凰',
        category: '日本酒',
        volumeMl: 720,
      });

      expect(res.hasDuplicate).toBe(true);
      expect(res.nameMatches.length).toBeGreaterThanOrEqual(2);
      expect(res.exactMatches.length).toBeGreaterThanOrEqual(2);
      expect(res.breakdown.inventory).toBeGreaterThanOrEqual(2);
    });

    it('容量違いの同名銘柄の場合は nameMatches のみに含まれ exactMatches には含まれないこと', () => {
      const res = findDuplicateBottles(SAMPLE_BOTTLES, {
        name: '純米大吟醸 鳳凰',
        category: '日本酒',
        volumeMl: 1800, // サンプルには 720ml のみ存在
      });

      expect(res.hasDuplicate).toBe(true);
      expect(res.nameMatches.length).toBeGreaterThanOrEqual(2);
      expect(res.exactMatches).toHaveLength(0);
    });

    it('存在しない銘柄名の場合は hasDuplicate が false であること', () => {
      const res = findDuplicateBottles(SAMPLE_BOTTLES, {
        name: 'まったく新しい幻の酒 2026',
        category: '日本酒',
      });

      expect(res.hasDuplicate).toBe(false);
      expect(res.exactMatches).toHaveLength(0);
      expect(res.nameMatches).toHaveLength(0);
      expect(res.breakdown.inventory).toBe(0);
    });

    it('スパークリングワインのヴィンテージ違いは nameMatches のみ、同ヴィンテージは exactMatches に含まれること', () => {
      const diffYear = findDuplicateBottles(SAMPLE_BOTTLES, {
        name: 'シャンパーニュ・ミレジメ・ブリュット',
        category: 'スパークリングワイン',
        volumeMl: 750,
        vintageYear: 2020,
      });
      expect(diffYear.hasDuplicate).toBe(true);
      expect(diffYear.nameMatches).toHaveLength(2);
      expect(diffYear.exactMatches).toHaveLength(0);

      const sameYear = findDuplicateBottles(SAMPLE_BOTTLES, {
        name: 'シャンパーニュ・ミレジメ・ブリュット',
        category: 'スパークリングワイン',
        volumeMl: 750,
        vintageYear: 2018,
      });
      expect(sameYear.hasDuplicate).toBe(true);
      expect(sameYear.exactMatches).toHaveLength(1);
    });
  });

  describe('createReuseDraftFromBottle (既存銘柄からの流用)', () => {
    const sourceBottle = SAMPLE_BOTTLES[0]!;

    it('属性・解説・相場目安を引き継ぎつつ、写真IDは共有せず新しいUUIDが採番され対応表が返ること', () => {
      const { draft, photosToClone } = createReuseDraftFromBottle(sourceBottle, { copyPhotos: true });

      // 引き継がれる情報
      expect(draft.name).toBe(sourceBottle.name);
      expect(draft.category).toBe(sourceBottle.category);
      expect(draft.abv).toBe(sourceBottle.abv);
      expect(draft.volumeMl).toBe(sourceBottle.volumeMl);
      expect(draft.categoryAttributes).toEqual(sourceBottle.categoryAttributes);
      expect(draft.description).toEqual(sourceBottle.description);

      // 写真 ID は流用元と同一ではなく、新しい UUID が割り当てられていること
      expect(draft.photoIds).toHaveLength(sourceBottle.photoIds.length);
      expect(draft.photoIds).not.toEqual(sourceBottle.photoIds);
      expect(draft.primaryPhotoId).not.toBe(sourceBottle.primaryPhotoId);

      // photosToClone に元写真と新写真の対応が含まれること
      expect(photosToClone).toHaveLength(sourceBottle.photoIds.length);
      for (let i = 0; i < photosToClone.length; i++) {
        expect(photosToClone[i]?.sourcePhotoId).toBe(sourceBottle.photoIds[i]);
        expect(photosToClone[i]?.newPhotoId).toBe(draft.photoIds?.[i]);
      }

      // リセットされる情報
      expect(draft.status).toBe('unopened');
      expect(draft.openedDate).toBeNull();
      expect(draft.finishedDate).toBeNull();
      expect(draft.disposedDate).toBeNull();
      expect(draft.purchaseInfo?.purchaseDate).toBeNull();
      expect(draft.purchaseInfo?.purchasePlace).toBe('');
      expect(draft.purchaseInfo?.purchasePriceYen).toBeNull();
      expect(draft.tastingNote).toBe('');
      expect(draft.wantToBuyAgain).toBe(false);
      expect(draft.userEditedFields).toEqual([]);
    });

    it('copyPhotos: false の場合は写真配列および photosToClone が空になること', () => {
      const { draft, photosToClone } = createReuseDraftFromBottle(sourceBottle, { copyPhotos: false });
      expect(draft.photoIds).toEqual([]);
      expect(draft.primaryPhotoId).toBeNull();
      expect(photosToClone).toEqual([]);
    });
  });

  describe('createBottlesBatch (複数本一括生成)', () => {
    const input: CreateBottleInput<'ウイスキー'> = {
      name: '白州 12年',
      category: 'ウイスキー',
      volumeMl: 700,
      abv: 43.0,
      photoIds: ['photo-111', 'photo-222'],
      primaryPhotoId: 'photo-111',
    };

    it('指定本数分の独立した BottleRecord が生成され、それぞれ異なる UUID を持つこと', () => {
      const { bottles, photosToClone } = createBottlesBatch(input, 3);

      expect(bottles).toHaveLength(3);
      const idSet = new Set(bottles.map((b) => b.id));
      expect(idSet.size).toBe(3); // すべて異なる ID

      // 各ボトルの写真 ID もそれぞれ新しく採番され、元の写真は共有されないこと
      const allNewPhotoIds = bottles.flatMap((b) => b.photoIds);
      expect(new Set(allNewPhotoIds).size).toBe(6); // 3本 × 2枚 = 6枚

      // photosToClone に元写真と新写真の紐づけが記録されていること
      expect(photosToClone).toHaveLength(6);
      for (const ptc of photosToClone) {
        expect(['photo-111', 'photo-222']).toContain(ptc.sourcePhotoId);
        expect(allNewPhotoIds).toContain(ptc.newPhotoId);
        expect(idSet.has(ptc.bottleId)).toBe(true);
      }
    });

    it('本数指定が 1〜10 の範囲に安全に丸められること', () => {
      const res0 = createBottlesBatch(input, 0);
      expect(res0.bottles).toHaveLength(1);

      const res15 = createBottlesBatch(input, 15);
      expect(res15.bottles).toHaveLength(10);
    });
  });
});

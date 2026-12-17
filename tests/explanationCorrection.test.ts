import { describe, it, expect } from 'vitest';
import {
  MAX_CORRECTION_SOURCE_URLS,
  MAX_CORRECTION_NOTE_LENGTH,
  DESCRIPTION_MIN_GUIDELINE_CHARS,
  DESCRIPTION_MAX_GUIDELINE_CHARS,
  EXPLANATION_CORRECTION_ERROR_CODES,
  validateCorrectionUrl,
  validateCorrectionUrls,
  toExplanationCorrectionTarget,
  countDescriptionChars,
  buildExplanationCorrectionPrompt,
  mergeSubmittedUrlsIntoSources,
  parseAndValidateExplanationCorrectionJson,
  diffSakeDescriptions,
  applyExplanationCorrection,
  createInitialCorrectionFlowState,
  transitionCorrectionOnPromptGenerated,
  transitionCorrectionOnBackToUrlInput,
  transitionCorrectionOnJsonTextChange,
  transitionCorrectionOnValidateJson,
  transitionCorrectionOnBackToPasteJson,
} from '../src/domain/explanationCorrection';
import {
  CATEGORY_DESCRIPTION_AXES,
  extractJsonFromText,
  mergeGeminiPayloadIntoBottle,
  GeminiImportPayload,
} from '../src/domain/geminiPrompt';
import { createNewBottle } from '../src/domain/bottleUtils';
import { validateBottleRecord } from '../src/domain/validation';
import { mergeBottleCollections } from '../src/domain/syncMerge';
import { SAMPLE_BOTTLES } from '../src/data/sampleData';
import { BottleRecord, SAKE_CATEGORIES, SakeDescription } from '../src/types/sake';

describe('explanationCorrection ドメインロジックテスト', () => {
  const sampleSakeBottle = createNewBottle(
    {
      name: 'テスト純米大吟醸 朝日',
      category: '日本酒',
      status: 'opened',
      openedDate: '2026-10-01',
      volumeMl: 720,
      abv: 16.0,
      categoryAttributes: {
        brewery: '朝日酒造（誤記テスト）',
        ricePolishingRatio: '50%',
        specificName: '純米大吟醸',
      },
      description: {
        summary: '誤った銘柄の概要説明です。',
        tasteProfile: '誤った味わいの説明です。',
        background: '誤った蔵元背景の説明です。',
        servingSuggestion: '誤った飲み方の説明です。',
      },
      sources: [
        { title: '誤った参照元', url: 'https://wrong.example.com/item-a' },
      ],
      purchaseInfo: {
        purchaseDate: '2026-09-20',
        purchasePlace: '秘密の地元酒販店',
        purchasePriceYen: 4980,
      },
      referencePrice: {
        estimatedPriceYen: 4500,
        fetchedDate: '2026-09-20',
        note: '720ml 参考価格',
      },
      tastingNote: '個人的な感想メモ：とても香り高い',
      wantToBuyAgain: true,
      photoIds: ['11111111-1111-4111-8111-111111111111'],
      primaryPhotoId: '11111111-1111-4111-8111-111111111111',
      userEditedFields: ['name'],
    },
    { id: 'bbbbbbbb-0001-4000-8000-000000000001', nowIso: '2026-10-01T10:00:00.000Z' }
  );

  const sampleNoDescriptionBottle = createNewBottle(
    {
      name: 'テストシングルモルト 12年',
      category: 'ウイスキー',
      status: 'unopened',
      volumeMl: 700,
      abv: 43.0,
      categoryAttributes: {
        distillery: 'テスト蒸留所',
        ageStatement: '12年',
      },
      description: null,
      sources: [],
    },
    { id: 'bbbbbbbb-0002-4000-8000-000000000002', nowIso: '2026-10-05T10:00:00.000Z' }
  );

  describe('1. URL バリデーション (validateCorrectionUrl / validateCorrectionUrls)', () => {
    it('公開 https / http URL を受理し前後空白をトリムすること', () => {
      const res1 = validateCorrectionUrl('  https://kuramoto.example.jp/products/asahi?vol=720  ');
      expect(res1.valid).toBe(true);
      expect(res1.normalizedUrl).toBe('https://kuramoto.example.jp/products/asahi?vol=720');

      const res2 = validateCorrectionUrl('http://winery.example.com/日本語パス');
      expect(res2.valid).toBe(true);
      expect(res2.normalizedUrl).toBe('http://winery.example.com/日本語パス');
    });

    it('空文字・スキーム欠落・危険なスキーム・ホスト欠落を拒否すること', () => {
      const invalidCases = [
        '',
        '   ',
        'kuramoto.example.jp/sake',
        'javascript:alert(1)',
        'data:text/html,<h1>test</h1>',
        'file:///etc/passwd',
        'ftp://example.com/sake',
        'https://',
      ];
      for (const raw of invalidCases) {
        const res = validateCorrectionUrl(raw);
        expect(res.valid).toBe(false);
        expect(res.normalizedUrl).toBeNull();
        expect(res.error).toBeTruthy();
      }
    });

    it('ローカル・プライベートネットワーク URL を拒否すること', () => {
      const localUrls = [
        'http://localhost:3000/sake',
        'https://sub.localhost/test',
        'http://127.0.0.1/test',
        'http://127.0.0.2:8080/',
        'http://0.0.0.0/',
        'http://10.0.0.1/internal',
        'http://172.16.5.10/',
        'http://192.168.1.1/sake',
        'http://169.254.169.254/latest/meta-data',
        'http://[::1]/',
        'http://[::ffff:127.0.0.1]/',
        'http://myhost.local/',
        'http://service.internal/',
      ];
      for (const raw of localUrls) {
        const res = validateCorrectionUrl(raw);
        expect(res.valid).toBe(false);
        expect(res.normalizedUrl).toBeNull();
      }
    });

    it('複数 URL の重複排除、0件拒否、上限（3件）超過拒否を行うこと', () => {
      // 0件（空配列・空文字のみ）
      expect(validateCorrectionUrls([]).valid).toBe(false);
      expect(validateCorrectionUrls(['', '   ']).valid).toBe(false);

      // 重複排除付きで 1〜3 件を受理
      const dedupRes = validateCorrectionUrls([
        'https://example.com/a',
        '  https://example.com/a  ',
        'https://example.com/b',
        '',
        'https://example.com/c',
      ]);
      expect(dedupRes.valid).toBe(true);
      expect(dedupRes.normalizedUrls).toEqual([
        'https://example.com/a',
        'https://example.com/b',
        'https://example.com/c',
      ]);

      // 4件以上は拒否
      expect(MAX_CORRECTION_SOURCE_URLS).toBe(3);
      const overLimitRes = validateCorrectionUrls([
        'https://example.com/1',
        'https://example.com/2',
        'https://example.com/3',
        'https://example.com/4',
      ]);
      expect(overLimitRes.valid).toBe(false);
      expect(overLimitRes.errors[0]).toContain('最大3件');
    });
  });

  describe('2. プロンプト生成 (buildExplanationCorrectionPrompt / toExplanationCorrectionTarget)', () => {
    it('公開情報・記述軸・文字数目安・不明明記・4エラーコード・必須JSONキーを含み、既存解説を送信せず1350字以下に軽量化されること', () => {
      const target = toExplanationCorrectionTarget(sampleSakeBottle);
      const basePrompt = buildExplanationCorrectionPrompt(target, {
        sourceUrls: ['https://official.example.jp/asahi'],
      });
      expect(basePrompt.length).toBeLessThanOrEqual(1350);

      const prompt = buildExplanationCorrectionPrompt(target, {
        sourceUrls: [
          'https://official.example.jp/asahi',
          'https://importer.example.jp/asahi-info',
        ],
        correctionNote: '同名の別蔵元と混同されているため修正したい',
      });

      expect(prompt).toContain('テスト純米大吟醸 朝日');
      expect(prompt).toContain('日本酒');
      expect(prompt).toContain('720ml');
      expect(prompt).toContain('16%');
      expect(prompt).toContain('蔵元: 朝日酒造（誤記テスト）');
      expect(prompt).toContain('同名の別蔵元と混同されているため修正したい');
      expect(prompt).toContain('https://official.example.jp/asahi');
      expect(prompt).toContain('https://importer.example.jp/asahi-info');

      // 登録時と同一の記述軸
      const axes = CATEGORY_DESCRIPTION_AXES['日本酒'];
      expect(prompt).toContain(axes.tasteAxis);
      expect(prompt).toContain(axes.backgroundAxis);
      expect(prompt).toContain(axes.servingAxis);

      // 正確さの不変条件・目安・全エラーコード・必須JSONキー
      expect(prompt).toContain(`${DESCRIPTION_MIN_GUIDELINE_CHARS}〜${DESCRIPTION_MAX_GUIDELINE_CHARS}`);
      expect(prompt).toContain('「不明」');
      for (const code of EXPLANATION_CORRECTION_ERROR_CODES) {
        expect(prompt).toContain(`"${code}"`);
      }
      for (const key of [
        '"status"',
        '"description"',
        '"summary"',
        '"tasteProfile"',
        '"background"',
        '"servingSuggestion"',
        '"sources"',
      ]) {
        expect(prompt).toContain(key);
      }

      // アンカリング防止: 既存の誤解説文や「流用禁止」セクションを一切含まないこと
      expect(prompt).not.toContain('誤った銘柄の概要説明です。');
      expect(prompt).not.toContain('誤った味わいの説明です。');
      expect(prompt).not.toContain('誤った蔵元背景の説明です。');
      expect(prompt).not.toContain('誤った飲み方の説明です。');
      expect(prompt).not.toContain('【現在の解説');
      expect(prompt).not.toContain('流用禁止');

      // 成功時見本 JSON がそのままパース＆バリデーションを警告0件で通過すること
      const sampleJson = extractJsonFromText(prompt);
      const parsedSample = parseAndValidateExplanationCorrectionJson(sampleJson, {
        submittedUrls: ['https://official.example.jp/asahi'],
      });
      expect(parsedSample.success).toBe(true);
      if (parsedSample.success) {
        expect(parsedSample.proposal.warnings).toHaveLength(0);
        expect(parsedSample.proposal.sources).toEqual([
          { url: 'https://official.example.jp/asahi' },
        ]);
      }
    });

    it('購入情報・感想メモなどの個人情報がプロンプトに含まれないこと', () => {
      const target = toExplanationCorrectionTarget(sampleSakeBottle);
      const prompt = buildExplanationCorrectionPrompt(target, {
        sourceUrls: ['https://official.example.jp/asahi'],
      });

      expect(prompt).not.toContain('秘密の地元酒販店');
      expect(prompt).not.toContain('4980');
      expect(prompt).not.toContain('2026-09-20');
      expect(prompt).not.toContain('個人的な感想メモ');
      expect(prompt).not.toContain('修正ポイント:');
    });

    it('現在の説明が null のボトルおよび全カテゴリで破綻なく生成でき、未登録4行ダンプを含まないこと', () => {
      const noDescPrompt = buildExplanationCorrectionPrompt(
        toExplanationCorrectionTarget(sampleNoDescriptionBottle),
        { sourceUrls: ['https://distillery.example.com/12y'] }
      );
      expect(noDescPrompt.length).toBeLessThanOrEqual(1350);
      expect(noDescPrompt).not.toContain('未登録\n');
      expect(noDescPrompt).not.toContain('①ひとことで: 未登録');
      expect(noDescPrompt).toContain(CATEGORY_DESCRIPTION_AXES['ウイスキー'].tasteAxis);

      for (const category of SAKE_CATEGORIES) {
        const prompt = buildExplanationCorrectionPrompt(
          {
            name: `テスト_${category}`,
            category,
            abv: null,
            volumeMl: null,
            categoryAttributes: {},
            description: null,
            sources: [],
          },
          { sourceUrls: ['https://example.com/item'] }
        );
        expect(prompt).toContain(CATEGORY_DESCRIPTION_AXES[category].tasteAxis);
        expect(prompt).toContain(CATEGORY_DESCRIPTION_AXES[category].backgroundAxis);
        expect(prompt).toContain(CATEGORY_DESCRIPTION_AXES[category].servingAxis);
      }

      const sparklingPrompt = buildExplanationCorrectionPrompt(
        {
          name: 'テスト・ブリュット',
          category: 'スパークリングワイン',
          abv: 12.5,
          volumeMl: 750,
          categoryAttributes: {
            grapeVarieties: 'シャルドネ',
            region: 'シャンパーニュ',
            sparklingType: '白・ブリュット',
            vintageYear: 2018,
          },
          description: null,
          sources: [],
        },
        { sourceUrls: ['https://example.com/sparkling'] }
      );
      expect(sparklingPrompt).toContain('タイプ・製法: 白・ブリュット');
      expect(sparklingPrompt).toContain('年（ヴィンテージ）: 2018');
      expect(sparklingPrompt).toContain(CATEGORY_DESCRIPTION_AXES['スパークリングワイン'].tasteAxis);

      const umeshuPrompt = buildExplanationCorrectionPrompt(
        {
          name: 'テスト梅酒',
          category: '梅酒・果実酒',
          abv: 14,
          volumeMl: 720,
          categoryAttributes: {
            fruit: '紀州南高梅',
            baseLiquor: '日本酒',
            producer: '紀伊国酒造',
          },
          description: null,
          sources: [],
        },
        { sourceUrls: ['https://example.com/umeshu'] }
      );
      expect(umeshuPrompt).toContain('主な果実: 紀州南高梅');
      expect(umeshuPrompt).toContain('ベース酒: 日本酒');
      expect(umeshuPrompt).toContain('生産者・蔵元: 紀伊国酒造');
      expect(umeshuPrompt).toContain(CATEGORY_DESCRIPTION_AXES['梅酒・果実酒'].tasteAxis);
    });

    it('修正メモが最大長を超える場合は安全に切り詰められ、sourceUrls が空なら例外となること', () => {
      const longNote = 'あ'.repeat(MAX_CORRECTION_NOTE_LENGTH + 50);
      const prompt = buildExplanationCorrectionPrompt(
        toExplanationCorrectionTarget(sampleSakeBottle),
        {
          sourceUrls: ['https://example.com/item'],
          correctionNote: longNote,
        }
      );
      expect(prompt).toContain('あ'.repeat(MAX_CORRECTION_NOTE_LENGTH));
      expect(prompt).not.toContain('あ'.repeat(MAX_CORRECTION_NOTE_LENGTH + 1));

      expect(() =>
        buildExplanationCorrectionPrompt(toExplanationCorrectionTarget(sampleSakeBottle), {
          sourceUrls: [],
        })
      ).toThrow();
    });
  });

  describe('3. 正常 JSON の検証と出典 URL 記録保証', () => {
    const validDescription: SakeDescription = {
      summary: '指定URLに基づき作り直した概要。落ち着いた吟醸香と透明感のあるキレが特徴です。',
      tasteProfile: '穏やかな果実香と米由来の柔らかな旨味、後口はすっきりとした辛口で調和します。',
      background: '新潟県長岡市の蔵元が五百万石を用いて低温長期発酵で仕込んだ純米大吟醸です。',
      servingSuggestion: '10℃前後の花冷えから常温が適温。白身魚の刺身や出汁料理と合います。',
    };

    it('コードブロック付き／なし／status省略の正常 JSON を受理し文字数を算出すること', () => {
      const rawWithFence = `前置きテキスト
\`\`\`json
{
  "status": "ok",
  "description": ${JSON.stringify(validDescription)},
  "sources": [
    { "title": "蔵元公式ページ", "url": "https://official.example.jp/asahi" }
  ],
  "name": "無視されるべき別名",
  "purchaseInfo": { "purchasePriceYen": 99999 }
}
\`\`\`
補足テキスト`;

      const res = parseAndValidateExplanationCorrectionJson(rawWithFence, {
        submittedUrls: ['https://official.example.jp/asahi'],
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.proposal.description).toEqual(validDescription);
        expect(res.proposal.sources).toEqual([
          { title: '蔵元公式ページ', url: 'https://official.example.jp/asahi' },
        ]);
        expect(res.proposal.characterCount).toBe(countDescriptionChars(validDescription));
        expect(res.proposal.warnings).toHaveLength(0);
      }
    });

    it('Gemini が sources を空や別 URL にしても渡された URL が必ず先頭に記録されること', () => {
      const rawMissingSubmitted = JSON.stringify({
        description: validDescription,
        sources: [
          { title: '補足酒販店', url: 'https://shop.example.jp/asahi' },
          { title: '不正URL', url: 'javascript:alert(1)' },
        ],
      });

      const res = parseAndValidateExplanationCorrectionJson(rawMissingSubmitted, {
        submittedUrls: [
          'https://official.example.jp',
          '  https://official.example.jp/  ',
        ],
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.proposal.sources).toEqual([
          { url: 'https://official.example.jp' },
          { title: '補足酒販店', url: 'https://shop.example.jp/asahi' },
        ]);
        expect(res.proposal.warnings.some((w) => w.includes('不正な形式の出典URL'))).toBe(true);
      }

      // sources 自体が欠落している場合
      const mergedDirect = mergeSubmittedUrlsIntoSources(
        ['https://official.example.jp/a', 'https://official.example.jp/b'],
        undefined
      );
      expect(mergedDirect.sources).toEqual([
        { url: 'https://official.example.jp/a' },
        { url: 'https://official.example.jp/b' },
      ]);
    });

    it('4部の一部が空欄・合計500字超過は警告付きで受理し、300字未満は警告なしで受理すること', () => {
      const shortWithEmpty = JSON.stringify({
        status: 'ok',
        description: {
          summary: '短い概要（不明項目あり）。',
          tasteProfile: '不明',
          background: '',
          servingSuggestion: '冷酒が推奨。',
        },
        sources: [],
      });
      const shortRes = parseAndValidateExplanationCorrectionJson(shortWithEmpty, {
        submittedUrls: ['https://official.example.jp/item'],
      });
      expect(shortRes.success).toBe(true);
      if (shortRes.success) {
        expect(shortRes.proposal.warnings).toContain(
          '解説の4部のうち一部が空欄です（不明な項目は「不明」と記載することを推奨します）。'
        );
        expect(shortRes.proposal.warnings.some((w) => w.includes('超えています'))).toBe(false);
      }

      // 300字未満でも4部すべて埋まっていれば警告なし
      const shortComplete = JSON.stringify({
        status: 'ok',
        description: {
          summary: '概要。',
          tasteProfile: '不明。',
          background: '不明。',
          servingSuggestion: '常温。',
        },
        sources: [{ url: 'https://official.example.jp/item' }],
      });
      const shortCompleteRes = parseAndValidateExplanationCorrectionJson(shortComplete, {
        submittedUrls: ['https://official.example.jp/item'],
      });
      expect(shortCompleteRes.success).toBe(true);
      if (shortCompleteRes.success) {
        expect(shortCompleteRes.proposal.warnings).toHaveLength(0);
      }

      // 500字超過時は警告
      const longPart = 'あ'.repeat(140);
      const longRes = parseAndValidateExplanationCorrectionJson(
        JSON.stringify({
          status: 'ok',
          description: {
            summary: longPart,
            tasteProfile: longPart,
            background: longPart,
            servingSuggestion: longPart,
          },
          sources: [],
        }),
        { submittedUrls: ['https://official.example.jp/item'] }
      );
      expect(longRes.success).toBe(true);
      if (longRes.success) {
        expect(longRes.proposal.characterCount).toBe(560);
        expect(longRes.proposal.warnings.some((w) => w.includes('560字'))).toBe(true);
      }
    });
  });

  describe('4. 失敗・URL 取得不可時の検証 (fail-closed)', () => {
    it('明示的エラー JSON（4種コードおよび未知コード）を理由・ヒント付きで失敗扱いすること', () => {
      const codes = [
        'URL_FETCH_FAILED',
        'CONTENT_MISMATCH',
        'INSUFFICIENT_INFO',
        'GENERATION_FAILED',
      ] as const;

      for (const code of codes) {
        const res = parseAndValidateExplanationCorrectionJson(
          JSON.stringify({
            status: 'error',
            errorCode: code,
            reason: `詳細理由(${code})`,
          }),
          { submittedUrls: ['https://example.com/item'] }
        );
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.failure.kind).toBe('gemini_reported');
          expect(res.failure.errorCode).toBe(code);
          expect(res.failure.reasons).toEqual([`詳細理由(${code})`]);
          expect(res.failure.title.length).toBeGreaterThan(0);
          expect(res.failure.hint.length).toBeGreaterThan(0);
        }
      }

      // 未知 errorCode や status:"error" + 中途半端な description の混在でも必ず失敗になること
      const mixedError = parseAndValidateExplanationCorrectionJson(
        JSON.stringify({
          status: 'error',
          errorCode: 'UNKNOWN_REASON',
          reason: '403 Forbidden で読み込めませんでした',
          description: {
            summary: '推測で作った不完全な説明',
            tasteProfile: '',
            background: '',
            servingSuggestion: '',
          },
        }),
        { submittedUrls: ['https://example.com/item'] }
      );
      expect(mixedError.success).toBe(false);
      if (!mixedError.success) {
        expect(mixedError.failure.kind).toBe('gemini_reported');
        expect(mixedError.failure.errorCode).toBe('GENERATION_FAILED');
        expect(mixedError.failure.reasons[0]).toContain('403 Forbidden');
      }
    });

    it('4部の一部が null またはキー欠落の場合は空文字＋警告付きで救済受理し、全4部 null/空や非文字列型は invalid_schema とすること', () => {
      const partialNullJson = JSON.stringify({
        status: 'ok',
        description: {
          summary: '概要テキスト',
          tasteProfile: null,
          background: '蔵元背景テキスト',
          // servingSuggestion はキー欠落
        },
        sources: [],
      });
      const partialRes = parseAndValidateExplanationCorrectionJson(partialNullJson, {
        submittedUrls: ['https://official.example.jp/item'],
      });
      expect(partialRes.success).toBe(true);
      if (partialRes.success) {
        expect(partialRes.proposal.description).toEqual({
          summary: '概要テキスト',
          tasteProfile: '',
          background: '蔵元背景テキスト',
          servingSuggestion: '',
        });
        expect(partialRes.proposal.warnings.length).toBeGreaterThan(0);
      }

      const allNullJson = JSON.stringify({
        status: 'ok',
        description: {
          summary: null,
          tasteProfile: null,
          background: null,
          servingSuggestion: null,
        },
      });
      const allNullRes = parseAndValidateExplanationCorrectionJson(allNullJson, {
        submittedUrls: ['https://official.example.jp/item'],
      });
      expect(allNullRes.success).toBe(false);
      if (!allNullRes.success) {
        expect(allNullRes.failure.kind).toBe('invalid_schema');
      }

      const emptyDescObjRes = parseAndValidateExplanationCorrectionJson(
        JSON.stringify({ status: 'ok', description: {} }),
        { submittedUrls: ['https://official.example.jp/item'] }
      );
      expect(emptyDescObjRes.success).toBe(false);
      if (!emptyDescObjRes.success) {
        expect(emptyDescObjRes.failure.kind).toBe('invalid_schema');
      }
    });

    it('空文字・壊れた JSON・自然文のみ・配列・description 欠落／非文字列／全空欄を失敗扱いすること', () => {
      const invalidInputs: unknown[] = [
        '',
        '指定されたURLにはアクセスできませんでした。ページを確認してください。',
        '{"status": "ok", "description": ',
        '[{"description": {}}]',
        JSON.stringify({ status: 'unknown_status', description: {} }),
        JSON.stringify({ status: 'ok' }),
        JSON.stringify({
          status: 'ok',
          description: {
            summary: 'ok',
            tasteProfile: 123,
            background: 'ok',
            servingSuggestion: 'ok',
          },
        }),
        JSON.stringify({
          status: 'ok',
          description: {
            summary: '  ',
            tasteProfile: '',
            background: '',
            servingSuggestion: '',
          },
        }),
      ];

      for (const input of invalidInputs) {
        const res = parseAndValidateExplanationCorrectionJson(input, {
          submittedUrls: ['https://example.com/item'],
        });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.failure.title.length).toBeGreaterThan(0);
          expect(res.failure.reasons.length).toBeGreaterThan(0);
          expect(res.failure.hint.length).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('5. 差分判定 (diffSakeDescriptions)', () => {
    it('変更なし・一部変更・出典のみ変更・現在 null からの作成を正確に判定すること', () => {
      const baseDesc: SakeDescription = {
        summary: 'A',
        tasteProfile: 'B',
        background: 'C',
        servingSuggestion: 'D',
      };
      const baseSources = [{ title: '公式', url: 'https://example.com/1' }];

      const noDiff = diffSakeDescriptions(
        { description: baseDesc, sources: baseSources },
        { description: { ...baseDesc }, sources: [{ ...baseSources[0]! }] }
      );
      expect(noDiff.changedFields).toEqual([]);
      expect(noDiff.hasDescriptionChange).toBe(false);
      expect(noDiff.hasSourcesChange).toBe(false);
      expect(noDiff.hasAnyChange).toBe(false);

      const partialDiff = diffSakeDescriptions(
        { description: baseDesc, sources: baseSources },
        {
          description: { ...baseDesc, background: 'C2', servingSuggestion: 'D2' },
          sources: baseSources,
        }
      );
      expect(partialDiff.changedFields).toEqual(['background', 'servingSuggestion']);
      expect(partialDiff.hasDescriptionChange).toBe(true);
      expect(partialDiff.hasSourcesChange).toBe(false);
      expect(partialDiff.hasAnyChange).toBe(true);

      const sourceOnlyDiff = diffSakeDescriptions(
        { description: baseDesc, sources: baseSources },
        {
          description: baseDesc,
          sources: [{ url: 'https://example.com/2' }],
        }
      );
      expect(sourceOnlyDiff.changedFields).toEqual([]);
      expect(sourceOnlyDiff.hasDescriptionChange).toBe(false);
      expect(sourceOnlyDiff.hasSourcesChange).toBe(true);
      expect(sourceOnlyDiff.hasAnyChange).toBe(true);

      const fromNullDiff = diffSakeDescriptions(
        { description: null, sources: [] },
        { description: baseDesc, sources: baseSources }
      );
      expect(fromNullDiff.changedFields).toEqual([
        'summary',
        'tasteProfile',
        'background',
        'servingSuggestion',
      ]);
      expect(fromNullDiff.hasDescriptionChange).toBe(true);
      expect(fromNullDiff.hasAnyChange).toBe(true);
    });
  });

  describe('6. レコード適用・スキーマ検証・同期・上書き保護との整合性', () => {
    const correctedProposal = {
      description: {
        summary: '正しい蔵元の純米大吟醸です。',
        tasteProfile: '上品な吟醸香と滑らかな旨味があります。',
        background: '正しい所在地・製法の情報に更新しました。',
        servingSuggestion: '冷酒から花冷えがおすすめです。',
      },
      sources: [
        { title: '蔵元公式', url: 'https://official.example.jp/correct' },
      ],
    };

    it('description / sources / userEditedFields / updatedAt のみをイミュータブルに更新し他項目を保護すること', () => {
      const snapshotBefore = JSON.stringify(sampleSakeBottle);
      const updated = applyExplanationCorrection(sampleSakeBottle, correctedProposal, {
        nowIso: '2026-11-29T12:00:00.000Z',
      });

      // 元オブジェクトは非破壊
      expect(JSON.stringify(sampleSakeBottle)).toBe(snapshotBefore);

      // 更新フィールド
      expect(updated.description).toEqual(correctedProposal.description);
      expect(updated.sources).toEqual(correctedProposal.sources);
      expect(updated.updatedAt).toBe('2026-11-29T12:00:00.000Z');
      expect(updated.userEditedFields).toEqual([
        'name',
        'description.summary',
        'description.tasteProfile',
        'description.background',
        'description.servingSuggestion',
        'sources',
      ]);

      // 非対象フィールドは完全保持
      expect(updated.id).toBe(sampleSakeBottle.id);
      expect(updated.name).toBe(sampleSakeBottle.name);
      expect(updated.category).toBe(sampleSakeBottle.category);
      expect(updated.status).toBe(sampleSakeBottle.status);
      expect(updated.openedDate).toBe(sampleSakeBottle.openedDate);
      expect(updated.categoryAttributes).toEqual(sampleSakeBottle.categoryAttributes);
      expect(updated.purchaseInfo).toEqual(sampleSakeBottle.purchaseInfo);
      expect(updated.referencePrice).toEqual(sampleSakeBottle.referencePrice);
      expect(updated.tastingNote).toBe(sampleSakeBottle.tastingNote);
      expect(updated.wantToBuyAgain).toBe(sampleSakeBottle.wantToBuyAgain);
      expect(updated.photoIds).toEqual(sampleSakeBottle.photoIds);
      expect(updated.primaryPhotoId).toBe(sampleSakeBottle.primaryPhotoId);

      // 既存スキーマ検証をパスすること
      const validationRes = validateBottleRecord(updated);
      expect(validationRes.success).toBe(true);
    });

    it('userEditedFields の重複追加を防ぎ、汎用 Gemini 再取り込みから保護され、LWW 同期で勝つこと', () => {
      const sample0 = SAMPLE_BOTTLES[0] as BottleRecord;
      const firstApply = applyExplanationCorrection(sample0, correctedProposal, {
        nowIso: '2026-11-29T12:00:00.000Z',
      });
      const secondApply = applyExplanationCorrection(firstApply, correctedProposal, {
        nowIso: '2026-11-29T12:05:00.000Z',
      });

      // userEditedFields に重複がないこと
      expect(new Set(secondApply.userEditedFields).size).toBe(
        secondApply.userEditedFields.length
      );

      // 既存の汎用 Gemini 再取り込みマージでも修正済み説明と出典が保護されること
      const genericPayload: GeminiImportPayload = {
        name: '別名で上書きしようとする名前',
        category: secondApply.category,
        abv: 15,
        volumeMl: 720,
        categoryAttributes: {},
        description: {
          summary: '古い汎用取り込みの上書き',
          tasteProfile: '上書き',
          background: '上書き',
          servingSuggestion: '上書き',
        },
        sources: [{ url: 'https://overwrite.example.com' }],
        referencePrice: null,
      };
      const mergedGeneric = mergeGeminiPayloadIntoBottle(
        secondApply,
        genericPayload,
        secondApply.userEditedFields
      );
      expect(mergedGeneric.merged.description).toEqual(correctedProposal.description);
      expect(mergedGeneric.merged.sources).toEqual(correctedProposal.sources);
      expect(mergedGeneric.skippedFields).toContain('description.summary');
      expect(mergedGeneric.skippedFields).toContain('sources');

      // 既存の LWW 同期マージで修正版が他端末の旧レコードに勝つこと
      const mergedSync = mergeBottleCollections({
        localBottles: [secondApply],
        remoteBottles: [sample0],
      });
      expect(mergedSync).toHaveLength(1);
      expect(mergedSync[0]?.description).toEqual(correctedProposal.description);
      expect(mergedSync[0]?.sources).toEqual(correctedProposal.sources);
    });
  });

  describe('7. 3ステップ状態遷移とプロンプト再生成時の古い JSON 消去（回帰テスト）', () => {
    const jsonForUrlA = JSON.stringify({
      status: 'ok',
      description: {
        summary: 'URL-A に基づく古い概要',
        tasteProfile: 'URL-A の味わい',
        background: 'URL-A の背景',
        servingSuggestion: 'URL-A の飲み方',
      },
      sources: [{ title: '古い出典A', url: 'https://a.example.com/item' }],
    });

    it('URL入力に戻って別URLでプロンプトを再生成した場合、古い jsonText・proposal・parseFailure が消去されること', () => {
      // 1. URL-A でプロンプト生成
      let state = createInitialCorrectionFlowState();
      expect(state.step).toBe('input_url');
      state = transitionCorrectionOnPromptGenerated({
        submittedUrls: ['https://a.example.com/item'],
        generatedPrompt: 'PROMPT_A',
      });
      expect(state.step).toBe('paste_json');
      expect(state.jsonText).toBe('');

      // 2. URL-A の JSON を貼り付けて比較画面へ進む
      state = transitionCorrectionOnJsonTextChange(state, jsonForUrlA);
      state = transitionCorrectionOnValidateJson(state);
      expect(state.step).toBe('compare');
      expect(state.proposal?.description.summary).toBe('URL-A に基づく古い概要');

      // 3. 「JSON貼り付けに戻る」では jsonText が保持されること（同一URL内の修正）
      state = transitionCorrectionOnBackToPasteJson(state);
      expect(state.step).toBe('paste_json');
      expect(state.jsonText).toBe(jsonForUrlA);

      // 4. 「URL入力に戻る」で jsonText・proposal・parseFailure がクリアされること
      state = transitionCorrectionOnBackToUrlInput(state);
      expect(state.step).toBe('input_url');
      expect(state.jsonText).toBe('');
      expect(state.proposal).toBeNull();
      expect(state.parseFailure).toBeNull();

      // 5. URL-B でプロンプトを再生成後、新しい JSON を貼らずに検証しても古い JSON-A が通過しないこと
      state = transitionCorrectionOnPromptGenerated({
        submittedUrls: ['https://b.example.com/official'],
        generatedPrompt: 'PROMPT_B',
      });
      expect(state.step).toBe('paste_json');
      expect(state.submittedUrls).toEqual(['https://b.example.com/official']);
      expect(state.jsonText).toBe('');

      const validatedEmpty = transitionCorrectionOnValidateJson(state);
      expect(validatedEmpty.step).toBe('paste_json');
      expect(validatedEmpty.proposal).toBeNull();
      expect(validatedEmpty.parseFailure?.kind).toBe('invalid_json');
    });

    it('失敗JSON入力後にプロンプト再生成を直接実行しても、古い jsonText と parseFailure が残留しないこと', () => {
      let state = transitionCorrectionOnPromptGenerated({
        submittedUrls: ['https://a.example.com/item'],
        generatedPrompt: 'PROMPT_A',
      });
      state = transitionCorrectionOnJsonTextChange(
        state,
        '{"status":"error","errorCode":"URL_FETCH_FAILED","reason":"404"}'
      );
      state = transitionCorrectionOnValidateJson(state);
      expect(state.step).toBe('paste_json');
      expect(state.parseFailure?.errorCode).toBe('URL_FETCH_FAILED');

      // 戻る操作を経由せずプロンプト再生成が呼ばれても必ずクリーンな状態になること
      state = transitionCorrectionOnPromptGenerated({
        submittedUrls: ['https://b.example.com/official'],
        generatedPrompt: 'PROMPT_B',
      });
      expect(state.step).toBe('paste_json');
      expect(state.submittedUrls).toEqual(['https://b.example.com/official']);
      expect(state.generatedPrompt).toBe('PROMPT_B');
      expect(state.jsonText).toBe('');
      expect(state.parseFailure).toBeNull();
      expect(state.proposal).toBeNull();
    });
  });
});

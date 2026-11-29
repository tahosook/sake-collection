import { describe, it, expect } from 'vitest';
import {
  toReferencePriceEstimateTarget,
  buildReferencePriceEstimatePrompt,
  parseAndValidateReferencePriceEstimateJson,
  applyReferencePriceEstimate,
  createInitialReferencePriceEstimateFlowState,
  advanceToPasteJsonStep,
  updateReferencePriceJsonText,
  applyJsonParseResultToFlowState,
  returnToPromptStep,
  returnToPasteJsonStep,
} from '../src/domain/referencePriceEstimate';
import {
  REFERENCE_PRICE_PROMPT_RULES,
  mergeGeminiPayloadIntoBottle,
  GeminiImportPayload,
} from '../src/domain/geminiPrompt';
import { createNewBottle } from '../src/domain/bottleUtils';
import { validateBottleRecord } from '../src/domain/validation';
import { mergeBottleCollections } from '../src/domain/syncMerge';

describe('referencePriceEstimate ドメインロジックテスト', () => {
  const sampleBottleWithPrice = createNewBottle(
    {
      name: 'テスト純米大吟醸 朝日',
      category: '日本酒',
      status: 'opened',
      openedDate: '2026-10-01',
      volumeMl: 720,
      abv: 16.0,
      categoryAttributes: {
        brewery: '朝日酒造',
        ricePolishingRatio: '45%',
        specificName: '純米大吟醸',
      },
      description: {
        summary: '契約栽培の山田錦で醸した純米大吟醸。',
        tasteProfile: '華やかな吟醸香と透明感のある旨味。',
        background: '1850年創業の蔵元が低温長期発酵で仕込む限定酒。',
        servingSuggestion: '10℃前後の冷酒でワイングラスがおすすめ。',
      },
      sources: [{ title: '朝日酒造 公式', url: 'https://example.com/asahi' }],
      purchaseInfo: {
        purchaseDate: '2026-09-20',
        purchasePlace: '秘密の地元酒販店',
        purchasePriceYen: 4987,
      },
      referencePrice: {
        estimatedPriceYen: 4567,
        fetchedDate: '2026-09-20',
        estimationBasis: 'market',
        note: '720ml 旧市場目安',
      },
      tastingNote: '個人的な感想メモ：とても香り高い',
      wantToBuyAgain: true,
      photoIds: ['11111111-1111-4111-8111-111111111111'],
      primaryPhotoId: '11111111-1111-4111-8111-111111111111',
      userEditedFields: ['name'],
    },
    { id: 'cccccccc-0001-4000-8000-000000000001', nowIso: '2026-10-01T10:00:00.000Z' }
  );

  const sampleBottleWithoutVolumeOrPrice = createNewBottle(
    {
      name: 'テスト限定モルト',
      category: 'ウイスキー',
      status: 'unopened',
      volumeMl: null,
      abv: 48.0,
      categoryAttributes: {
        distillery: 'テスト蒸留所',
      },
      referencePrice: null,
    },
    { id: 'cccccccc-0002-4000-8000-000000000002', nowIso: '2026-10-05T10:00:00.000Z' }
  );

  describe('1. 公開情報スナップショットとプロンプト生成（プライバシー・アンカリング遮断）', () => {
    it('対象ボトルの公開情報と共通相場目安ルールを含み、購入情報・感想メモ・既存推定金額を一切含まないこと', () => {
      const target = toReferencePriceEstimateTarget(sampleBottleWithPrice);
      const prompt = buildReferencePriceEstimatePrompt(target, {
        todayDate: '2026-11-29',
      });

      // 公開情報と共通ルールが含まれること
      expect(prompt).toContain('テスト純米大吟醸 朝日');
      expect(prompt).toContain('日本酒');
      expect(prompt).toContain('720ml');
      expect(prompt).toContain('16%');
      expect(prompt).toContain('蔵元: 朝日酒造');
      expect(prompt).toContain('精米歩合: 45%');
      expect(prompt).toContain(REFERENCE_PRICE_PROMPT_RULES);
      expect(prompt).toContain('2026-11-29');
      expect(prompt).toContain('INSUFFICIENT_INFO');
      expect(prompt).toContain('ESTIMATION_FAILED');

      // 購入情報・感想メモ・既存推定金額（アンカリング防止）が含まれないこと
      expect(prompt).not.toContain('秘密の地元酒販店');
      expect(prompt).not.toContain('4987');
      expect(prompt).not.toContain('2026-09-20');
      expect(prompt).not.toContain('個人的な感想メモ');
      expect(prompt).not.toContain('4567');
      expect(prompt).not.toContain('720ml 旧市場目安');
    });

    it('volumeMl が null のボトルでも破綻なくプロンプト生成され、容量未登録時の注意指示が含まれること', () => {
      const target = toReferencePriceEstimateTarget(sampleBottleWithoutVolumeOrPrice);
      const prompt = buildReferencePriceEstimatePrompt(target, {
        todayDate: '2026-11-29',
      });

      expect(prompt).toContain('テスト限定モルト');
      expect(prompt).toContain('容量: 未登録');
      expect(prompt).toContain('note に容量を明記');
      expect(prompt).toContain('estimatedPriceYen を null');
    });
  });

  describe('2. JSON 検証と正規化（parseAndValidateReferencePriceEstimateJson）', () => {
    it('正常 JSON（market / inferred＋根拠 note）が正しく検証・正規化されること', () => {
      const marketJson = `\`\`\`json
      {
        "status": "ok",
        "referencePrice": {
          "estimatedPriceYen": 3980.4,
          "fetchedDate": "2026-11-29",
          "estimationBasis": "market",
          "note": "720ml 国内酒販店の税込実売目安"
        }
      }
      \`\`\``;
      const resMarket = parseAndValidateReferencePriceEstimateJson(marketJson, {
        todayDate: '2026-11-29',
      });
      expect(resMarket.success).toBe(true);
      if (resMarket.success) {
        expect(resMarket.proposal.referencePrice).toEqual({
          estimatedPriceYen: 3980,
          fetchedDate: '2026-11-29',
          estimationBasis: 'market',
          note: '720ml 国内酒販店の税込実売目安',
        });
        expect(resMarket.proposal.warnings).toHaveLength(0);
      }

      const inferredJson = JSON.stringify({
        status: 'ok',
        referencePrice: {
          estimatedPriceYen: 4400,
          fetchedDate: '2026-11-29',
          estimationBasis: '  INFERRED ',
          note: '720ml メーカー希望小売価格（税込定価）から推測',
        },
      });
      const resInferred = parseAndValidateReferencePriceEstimateJson(inferredJson, {
        todayDate: '2026-11-29',
      });
      expect(resInferred.success).toBe(true);
      if (resInferred.success) {
        expect(resInferred.proposal.referencePrice).toEqual({
          estimatedPriceYen: 4400,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
          note: '720ml メーカー希望小売価格（税込定価）から推測',
        });
        expect(resInferred.proposal.warnings).toHaveLength(0);
      }
    });

    it('登録用 JSON 形式（name や description 等が混在）を貼り付けても referencePrice のみ抽出し他フィールドを無視すること', () => {
      const registrationStyleJson = JSON.stringify({
        name: '別名になっていても無視',
        category: 'ワイン',
        description: { summary: '無視される解説' },
        referencePrice: {
          estimatedPriceYen: 5200,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
          note: '同格720ml相場から推測',
        },
      });
      const res = parseAndValidateReferencePriceEstimateJson(registrationStyleJson, {
        todayDate: '2026-11-29',
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.proposal.referencePrice.estimatedPriceYen).toBe(5200);
        expect(res.proposal.referencePrice.estimationBasis).toBe('inferred');
      }
    });

    it('fetchedDate 欠落時の当日補完・inferred の note 空欄・未知 estimationBasis で警告付き正規化されること', () => {
      const res = parseAndValidateReferencePriceEstimateJson(
        {
          referencePrice: {
            estimatedPriceYen: 3600,
            estimationBasis: 'guess',
          },
        },
        { todayDate: '2026-11-29' }
      );
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.proposal.referencePrice.fetchedDate).toBe('2026-11-29');
        expect(res.proposal.referencePrice.estimationBasis).toBeUndefined();
        expect(res.proposal.warnings.some((w) => w.includes('2026-11-29'))).toBe(true);
        expect(res.proposal.warnings.some((w) => w.includes('estimationBasis'))).toBe(true);
      }

      const resInferredEmptyNote = parseAndValidateReferencePriceEstimateJson(
        {
          referencePrice: {
            estimatedPriceYen: 3600,
            fetchedDate: '2026-11-29',
            estimationBasis: 'inferred',
          },
        },
        { todayDate: '2026-11-29' }
      );
      expect(resInferredEmptyNote.success).toBe(true);
      if (resInferredEmptyNote.success) {
        expect(
          resInferredEmptyNote.proposal.warnings.some((w) => w.includes('推測根拠のメモ'))
        ).toBe(true);
      }
    });

    it('estimatedPriceYen: null のときは unestimable_null となり現在値を消さない安全失敗になること', () => {
      const resWithNote = parseAndValidateReferencePriceEstimateJson({
        status: 'ok',
        referencePrice: {
          estimatedPriceYen: null,
          fetchedDate: '2026-11-29',
          note: 'プライベートボトルのため基準相場なし',
        },
      });
      expect(resWithNote.success).toBe(false);
      if (!resWithNote.success) {
        expect(resWithNote.failure.kind).toBe('unestimable_null');
        expect(resWithNote.failure.reasons[0]).toBe('プライベートボトルのため基準相場なし');
      }

      const resNoNote = parseAndValidateReferencePriceEstimateJson({
        referencePrice: {
          estimatedPriceYen: null,
        },
      });
      expect(resNoNote.success).toBe(false);
      if (!resNoNote.success) {
        expect(resNoNote.failure.kind).toBe('unestimable_null');
        expect(resNoNote.failure.title).toContain('根拠が見つからず');
      }
    });

    it('明示エラー JSON（INSUFFICIENT_INFO / ESTIMATION_FAILED / 未知コード / fail-closed）が gemini_reported になること', () => {
      const resInsufficient = parseAndValidateReferencePriceEstimateJson({
        status: 'error',
        errorCode: 'INSUFFICIENT_INFO',
        reason: '容量と銘柄が特定できませんでした',
      });
      expect(resInsufficient.success).toBe(false);
      if (!resInsufficient.success) {
        expect(resInsufficient.failure.kind).toBe('gemini_reported');
        expect(resInsufficient.failure.errorCode).toBe('INSUFFICIENT_INFO');
        expect(resInsufficient.failure.reasons).toEqual(['容量と銘柄が特定できませんでした']);
      }

      // fail-closed: referencePrice が同居していても status: error を優先
      const resFailClosed = parseAndValidateReferencePriceEstimateJson({
        status: 'error',
        errorCode: 'UNKNOWN_ERROR_CODE',
        referencePrice: { estimatedPriceYen: 3000 },
      });
      expect(resFailClosed.success).toBe(false);
      if (!resFailClosed.success) {
        expect(resFailClosed.failure.kind).toBe('gemini_reported');
        expect(resFailClosed.failure.errorCode).toBe('ESTIMATION_FAILED');
      }
    });

    it('空文字・壊れた JSON・自然文のみ・JSON 配列・負数・文字列価格が invalid_json / invalid_schema として弾かれること', () => {
      const emptyRes = parseAndValidateReferencePriceEstimateJson('   ');
      expect(emptyRes.success).toBe(false);
      if (!emptyRes.success) expect(emptyRes.failure.kind).toBe('invalid_json');

      const brokenRes = parseAndValidateReferencePriceEstimateJson('{ "status": "ok", ');
      expect(brokenRes.success).toBe(false);
      if (!brokenRes.success) expect(brokenRes.failure.kind).toBe('invalid_json');

      const proseRes = parseAndValidateReferencePriceEstimateJson('価格情報を確認できませんでした。');
      expect(proseRes.success).toBe(false);
      if (!proseRes.success) expect(proseRes.failure.kind).toBe('invalid_json');

      const arrayRes = parseAndValidateReferencePriceEstimateJson('[{"referencePrice": {"estimatedPriceYen": 3000}}]');
      expect(arrayRes.success).toBe(false);
      if (!arrayRes.success) expect(arrayRes.failure.kind).toBe('invalid_schema');

      const missingRefRes = parseAndValidateReferencePriceEstimateJson({ status: 'ok' });
      expect(missingRefRes.success).toBe(false);
      if (!missingRefRes.success) expect(missingRefRes.failure.kind).toBe('invalid_schema');

      const negativeRes = parseAndValidateReferencePriceEstimateJson({
        referencePrice: { estimatedPriceYen: -100 },
      });
      expect(negativeRes.success).toBe(false);
      if (!negativeRes.success) expect(negativeRes.failure.kind).toBe('invalid_schema');

      const stringPriceRes = parseAndValidateReferencePriceEstimateJson({
        referencePrice: { estimatedPriceYen: '3500' },
      });
      expect(stringPriceRes.success).toBe(false);
      if (!stringPriceRes.success) expect(stringPriceRes.failure.kind).toBe('invalid_schema');
    });

    it('estimatedPriceYen キーが欠落または undefined の場合は unestimable_null ではなく invalid_schema となること', () => {
      for (const payload of [
        { status: 'ok', referencePrice: {} },
        { status: 'ok', referencePrice: { fetchedDate: '2026-11-29', note: 'メモのみ' } },
        { status: 'ok', referencePrice: { estimatedPriceYen: undefined, note: 'undefined値' } },
      ]) {
        const res = parseAndValidateReferencePriceEstimateJson(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.failure.kind).toBe('invalid_schema');
          expect(res.failure.title).toContain('estimatedPriceYen');
        }
      }
    });
  });

  describe('3. レコード適用・非破壊・スキーマ検証・同期マージ整合（applyReferencePriceEstimate）', () => {
    it('referencePrice / userEditedFields / updatedAt のみをイミュータブル更新し、他フィールドを変更しないこと', () => {
      const originalSnapshot = JSON.stringify(sampleBottleWithPrice);
      const updated = applyReferencePriceEstimate(
        sampleBottleWithPrice,
        {
          referencePrice: {
            estimatedPriceYen: 5200,
            fetchedDate: '2026-11-29',
            estimationBasis: 'inferred',
            note: '720ml メーカー希望小売価格（税込定価）から推測',
          },
        },
        { nowIso: '2026-11-29T12:00:00.000Z' }
      );

      // イミュータブル性（元オブジェクト不変）
      expect(JSON.stringify(sampleBottleWithPrice)).toBe(originalSnapshot);

      // 更新対象のみ反映
      expect(updated.referencePrice).toEqual({
        estimatedPriceYen: 5200,
        fetchedDate: '2026-11-29',
        estimationBasis: 'inferred',
        note: '720ml メーカー希望小売価格（税込定価）から推測',
      });
      expect(updated.userEditedFields).toEqual(['name', 'referencePrice']);
      expect(updated.updatedAt).toBe('2026-11-29T12:00:00.000Z');

      // 他フィールドは完全一致
      expect(updated.description).toEqual(sampleBottleWithPrice.description);
      expect(updated.sources).toEqual(sampleBottleWithPrice.sources);
      expect(updated.purchaseInfo).toEqual(sampleBottleWithPrice.purchaseInfo);
      expect(updated.tastingNote).toBe(sampleBottleWithPrice.tastingNote);
      expect(updated.status).toBe(sampleBottleWithPrice.status);
      expect(updated.openedDate).toBe(sampleBottleWithPrice.openedDate);
      expect(updated.photoIds).toEqual(sampleBottleWithPrice.photoIds);
      expect(updated.categoryAttributes).toEqual(sampleBottleWithPrice.categoryAttributes);

      // userEditedFields に重複追加しないこと
      const updatedTwice = applyReferencePriceEstimate(
        updated,
        {
          referencePrice: {
            estimatedPriceYen: 5300,
            fetchedDate: '2026-11-30',
            estimationBasis: 'market',
          },
        },
        { nowIso: '2026-11-30T12:00:00.000Z' }
      );
      expect(updatedTwice.userEditedFields).toEqual(['name', 'referencePrice']);

      // スキーマ検証（validateBottleRecord）通過
      expect(validateBottleRecord(updated).success).toBe(true);

      // 同期 LWW マージで新値が勝つこと
      const merged = mergeBottleCollections({
        localBottles: [updated],
        remoteBottles: [sampleBottleWithPrice],
      });
      expect(merged).toHaveLength(1);
      expect(merged[0]!.referencePrice).toEqual(updated.referencePrice);

      // 汎用 Gemini 再取り込みを行っても userEditedFields により保護されること
      const reimportPayload: GeminiImportPayload = {
        name: '別名',
        category: '日本酒',
        abv: 15.0,
        volumeMl: 720,
        categoryAttributes: {},
        description: null,
        sources: [],
        referencePrice: {
          estimatedPriceYen: 1000,
          fetchedDate: '2026-12-01',
          estimationBasis: 'market',
        },
      };
      const reimported = mergeGeminiPayloadIntoBottle(
        updated,
        reimportPayload,
        updated.userEditedFields
      );
      expect(reimported.skippedFields).toContain('referencePrice');
      expect(reimported.merged.referencePrice).toEqual(updated.referencePrice);
    });
  });

  describe('4. フロー状態遷移純粋関数', () => {
    it('進む・検証失敗・再検証成功・戻る操作で古いエラーや提案が残留しないこと', () => {
      const prompt = 'PROMPT_TEXT';
      const s1 = createInitialReferencePriceEstimateFlowState(prompt);
      expect(s1.step).toBe('prompt');

      const s2 = advanceToPasteJsonStep(s1);
      expect(s2.step).toBe('paste_json');
      expect(s2.generatedPrompt).toBe(prompt);
      expect(s2.jsonText).toBe('');

      const s2Invalid = applyJsonParseResultToFlowState(
        updateReferencePriceJsonText(s2, '{ broken'),
        { todayDate: '2026-11-29' }
      );
      expect(s2Invalid.step).toBe('paste_json');
      expect(s2Invalid.parseFailure?.kind).toBe('invalid_json');
      expect(s2Invalid.proposal).toBeNull();

      const validJson = JSON.stringify({
        status: 'ok',
        referencePrice: {
          estimatedPriceYen: 4200,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
          note: '720ml メーカー希望小売価格（税込定価）から推測',
        },
      });
      const s3 = applyJsonParseResultToFlowState(
        updateReferencePriceJsonText(s2Invalid, validJson),
        { todayDate: '2026-11-29' }
      );
      expect(s3.step).toBe('compare');
      expect(s3.parseFailure).toBeNull();
      expect(s3.proposal?.referencePrice.estimatedPriceYen).toBe(4200);

      // Step 2 へ戻った際は jsonText を保持し parseFailure をクリア
      const backToPaste = returnToPasteJsonStep(s3);
      expect(backToPaste.step).toBe('paste_json');
      expect(backToPaste.jsonText).toBe(validJson);
      expect(backToPaste.parseFailure).toBeNull();

      // Step 1 へ戻った際は jsonText / parseFailure / proposal が完全クリアされること
      const backToPrompt = returnToPromptStep(s3);
      expect(backToPrompt.step).toBe('prompt');
      expect(backToPrompt.jsonText).toBe('');
      expect(backToPrompt.parseFailure).toBeNull();
      expect(backToPrompt.proposal).toBeNull();
    });
  });
});

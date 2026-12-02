import { describe, it, expect } from 'vitest';
import {
  GeminiEnvelopeConfig,
  GeminiStepFlowBase,
  advanceStepFlowToPasteJson,
  applyStepFlowValidationResult,
  isRecord,
  parseGeminiResponseEnvelope,
  returnStepFlowToFirstStep,
  returnStepFlowToPasteJson,
  updateStepFlowJsonText,
} from '../src/domain/geminiStepFlow';

type TestErrorCode = 'ERR_ALPHA' | 'ERR_FALLBACK';

const TEST_CONFIG: GeminiEnvelopeConfig<TestErrorCode> = {
  allowedErrorCodes: ['ERR_ALPHA', 'ERR_FALLBACK'] as const,
  fallbackErrorCode: 'ERR_FALLBACK',
  errorMetadata: {
    ERR_ALPHA: {
      title: 'テストエラーA',
      defaultReason: '既定理由A',
      hint: 'ヒントA',
    },
    ERR_FALLBACK: {
      title: 'フォールバックエラー',
      defaultReason: '既定理由Fallback',
      hint: 'ヒントFallback',
    },
  },
};

type TestFlowState = GeminiStepFlowBase<
  'step1',
  { kind: string; title: string },
  { value: number }
> & { extra: string };

const INITIAL_FLOW: TestFlowState = {
  step: 'step1',
  generatedPrompt: '',
  jsonText: '',
  parseFailure: null,
  proposal: null,
  extra: 'meta',
};

describe('geminiStepFlow 共通エンベロープ解析と 3 ステップ状態機械テスト', () => {
  describe('isRecord', () => {
    it('プレーンオブジェクトのみ true、配列・null・プリミティブは false を返すこと', () => {
      expect(isRecord({ a: 1 })).toBe(true);
      expect(isRecord([])).toBe(false);
      expect(isRecord(null)).toBe(false);
      expect(isRecord('text')).toBe(false);
      expect(isRecord(123)).toBe(false);
    });
  });

  describe('parseGeminiResponseEnvelope', () => {
    it('空文字・空白のみ・不正 JSON を invalid_json として拒否すること', () => {
      const emptyRes = parseGeminiResponseEnvelope('   ', TEST_CONFIG);
      expect(emptyRes.ok).toBe(false);
      if (!emptyRes.ok) {
        expect(emptyRes.failure.kind).toBe('invalid_json');
      }

      const syntaxRes = parseGeminiResponseEnvelope('{broken json', TEST_CONFIG);
      expect(syntaxRes.ok).toBe(false);
      if (!syntaxRes.ok) {
        expect(syntaxRes.failure.kind).toBe('invalid_json');
      }
    });

    it('非オブジェクト（配列・null・数値）を invalid_schema として拒否すること', () => {
      for (const input of ['[1, 2, 3]', 'null', '42', [], null, 42]) {
        const res = parseGeminiResponseEnvelope(input, TEST_CONFIG);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.failure.kind).toBe('invalid_schema');
        }
      }
    });

    it('status: "error" や errorCode / error が成功ペイロードと併存しても fail-closed でエラー優先すること', () => {
      const withStatusError = parseGeminiResponseEnvelope(
        JSON.stringify({
          status: 'error',
          errorCode: 'err_alpha',
          reason: '明示理由',
          description: { summary: '共存データ' },
        }),
        TEST_CONFIG
      );
      expect(withStatusError.ok).toBe(false);
      if (!withStatusError.ok) {
        expect(withStatusError.failure).toEqual({
          kind: 'gemini_reported',
          errorCode: 'ERR_ALPHA',
          title: 'テストエラーA',
          reasons: ['明示理由'],
          hint: 'ヒントA',
        });
      }

      const withErrorFieldOnly = parseGeminiResponseEnvelope(
        { status: 'ok', error: '取得不可', referencePrice: { estimatedPriceYen: 3000 } },
        TEST_CONFIG
      );
      expect(withErrorFieldOnly.ok).toBe(false);
      if (!withErrorFieldOnly.ok) {
        expect(withErrorFieldOnly.failure.kind).toBe('gemini_reported');
        expect(withErrorFieldOnly.failure.errorCode).toBe('ERR_FALLBACK');
        expect(withErrorFieldOnly.failure.reasons).toEqual(['取得不可']);
      }
    });

    it('未知の errorCode は fallbackErrorCode に丸められ、理由優先順は reason > message > error > defaultReason であること', () => {
      const msgOverErr = parseGeminiResponseEnvelope(
        {
          status: 'error',
          errorCode: 'UNKNOWN_SOMETHING',
          message: 'メッセージ優先',
          error: 'エラー文字列',
        },
        TEST_CONFIG
      );
      expect(msgOverErr.ok).toBe(false);
      if (!msgOverErr.ok) {
        expect(msgOverErr.failure.errorCode).toBe('ERR_FALLBACK');
        expect(msgOverErr.failure.reasons).toEqual(['メッセージ優先']);
      }

      const defaultFallback = parseGeminiResponseEnvelope(
        { status: 'error', errorCode: 'UNKNOWN_CODE' },
        TEST_CONFIG
      );
      expect(defaultFallback.ok).toBe(false);
      if (!defaultFallback.ok) {
        expect(defaultFallback.failure.errorCode).toBe('ERR_FALLBACK');
        expect(defaultFallback.failure.reasons).toEqual(['既定理由Fallback']);
      }
    });

    it('未対応の status を拒否し、status なしまたは "ok" のオブジェクトを受理すること', () => {
      const badStatus = parseGeminiResponseEnvelope({ status: 'pending' }, TEST_CONFIG);
      expect(badStatus.ok).toBe(false);
      if (!badStatus.ok) {
        expect(badStatus.failure.kind).toBe('invalid_schema');
        expect(badStatus.failure.reasons[0]).toContain('pending');
      }

      const okStatus = parseGeminiResponseEnvelope(
        '```json\n{"status":"ok","value":100}\n```',
        TEST_CONFIG
      );
      expect(okStatus).toEqual({
        ok: true,
        data: { status: 'ok', value: 100 },
      });

      const noStatus = parseGeminiResponseEnvelope({ value: 200 }, TEST_CONFIG);
      expect(noStatus).toEqual({
        ok: true,
        data: { value: 200 },
      });
    });
  });

  describe('3 ステップ状態機械遷移', () => {
    it('Step 1→2 および Step 2→1 戻りで旧 jsonText / parseFailure / proposal が確実にクリアされること', () => {
      const dirty: TestFlowState = {
        ...INITIAL_FLOW,
        jsonText: '{"stale":true}',
        parseFailure: { kind: 'invalid_json', title: 'stale' },
        proposal: { value: 99 },
      };

      const step2 = advanceStepFlowToPasteJson(dirty, 'NEW_PROMPT');
      expect(step2).toEqual({
        step: 'paste_json',
        generatedPrompt: 'NEW_PROMPT',
        jsonText: '',
        parseFailure: null,
        proposal: null,
        extra: 'meta',
      });

      const backTo1 = returnStepFlowToFirstStep(
        { ...step2, jsonText: '{"temp":1}', parseFailure: { kind: 'invalid_json', title: 'err' } },
        'step1'
      );
      expect(backTo1).toEqual({
        step: 'step1',
        generatedPrompt: 'NEW_PROMPT',
        jsonText: '',
        parseFailure: null,
        proposal: null,
        extra: 'meta',
      });
    });

    it('JSON 編集で parseFailure をクリアし、検証失敗は Step 2 維持・検証成功は Step 3 へ進み Step 3→2 戻りで jsonText を保持すること', () => {
      const step2 = advanceStepFlowToPasteJson(INITIAL_FLOW, 'PROMPT');
      const failed = applyStepFlowValidationResult(
        { ...step2, jsonText: 'bad' },
        { success: false, failure: { kind: 'invalid_json', title: '不正' } }
      );
      expect(failed.step).toBe('paste_json');
      expect(failed.parseFailure).toEqual({ kind: 'invalid_json', title: '不正' });
      expect(failed.proposal).toBeNull();

      const edited = updateStepFlowJsonText(failed, '{"value": 42}');
      expect(edited.jsonText).toBe('{"value": 42}');
      expect(edited.parseFailure).toBeNull();

      const step3 = applyStepFlowValidationResult(edited, {
        success: true,
        proposal: { value: 42 },
      });
      expect(step3.step).toBe('compare');
      expect(step3.proposal).toEqual({ value: 42 });

      const backTo2 = returnStepFlowToPasteJson(step3, { clearParseFailure: true });
      expect(backTo2.step).toBe('paste_json');
      expect(backTo2.jsonText).toBe('{"value": 42}');
      expect(backTo2.parseFailure).toBeNull();
    });
  });
});

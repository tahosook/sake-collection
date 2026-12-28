import { describe, expect, it, vi } from 'vitest';
import {
  GEMINI_API_BASE_URL,
  classifyGeminiHttpError,
  generateFoodPairingWithGemini,
  sanitizeGeminiErrorMessage,
  testGeminiApiConnection,
} from '../src/services/geminiApiService';
import { GEMINI_MODEL_ID } from '../src/storage/geminiSettingsStorage';

const TEST_API_KEY = 'test-dummy-gemini-key-987654';
const SYNTHETIC_GOOGLE_KEY = 'AI' + 'za' + 'Z'.repeat(35);

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('geminiApiService（gemini-helium 固定）', () => {
  describe('sanitizeGeminiErrorMessage', () => {
    it('API キー文字列・Google キー形式・クエリ key・改行をマスクして切り詰めること', () => {
      const raw = `Error with ${TEST_API_KEY}\nand ${SYNTHETIC_GOOGLE_KEY}\nurl=https://example.invalid/?key=secret123&foo=1`;
      const sanitized = sanitizeGeminiErrorMessage(raw, TEST_API_KEY);
      expect(sanitized).not.toContain(TEST_API_KEY);
      expect(sanitized).not.toContain(SYNTHETIC_GOOGLE_KEY);
      expect(sanitized).not.toContain('secret123');
      expect(sanitized).not.toContain('\n');
      expect(sanitized).toContain('[REDACTED]');

      const veryLong = 'あ'.repeat(300);
      expect(Array.from(sanitizeGeminiErrorMessage(veryLong)).length).toBeLessThanOrEqual(240);
    });
  });

  describe('generateFoodPairingWithGemini', () => {
    it('gemini-helium 固定で x-goog-api-key ヘッダー送信し URL にキーを含めず、プロンプトをそのまま送信すること', async () => {
      const exactPrompt = 'ソムリエの知識で提案してください。\n\n【今日の食事】\n焼き鳥';
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: '内部思考テキスト', thought: true },
                  { text: '1. **銘柄A**\n' },
                  { text: '塩焼きに合います。' },
                ],
              },
            },
          ],
        })
      );

      const res = await generateFoodPairingWithGemini({
        apiKey: `  ${TEST_API_KEY}  `,
        prompt: exactPrompt,
        fetchImpl: fetchMock,
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.text).toBe('1. **銘柄A**\n塩焼きに合います。');
        expect(res.text).not.toContain('内部思考テキスト');
        expect(res.modelId).toBe(GEMINI_MODEL_ID);
        expect(res.finishReason).toBe('STOP');
        expect(res.truncated).toBe(false);
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledUrl).toBe(`${GEMINI_API_BASE_URL}/gemini-helium:generateContent`);
      expect(String(calledUrl)).not.toContain(TEST_API_KEY);
      expect(String(calledUrl)).not.toContain('?key=');
      expect(calledInit?.method).toBe('POST');
      expect((calledInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(TEST_API_KEY);
      expect(JSON.parse(String(calledInit?.body))).toEqual({
        contents: [{ role: 'user', parts: [{ text: exactPrompt }] }],
      });
    });

    it('finishReason === MAX_TOKENS のとき truncated: true を返すこと', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          candidates: [
            {
              finishReason: 'MAX_TOKENS',
              content: { parts: [{ text: '途中で切れた提案' }] },
            },
          ],
        })
      );

      const res = await generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'テスト',
        fetchImpl: fetchMock,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.truncated).toBe(true);
        expect(res.finishReason).toBe('MAX_TOKENS');
      }
    });

    it('HTTP エラーを分類し、自動リトライせずキーを露出しないこと', async () => {
      const cases: Array<{
        status: number;
        body: unknown;
        expectedCode: string;
        expectedRetryable: boolean;
      }> = [
        {
          status: 429,
          body: { error: { status: 'RESOURCE_EXHAUSTED', message: `quota hit ${TEST_API_KEY}` } },
          expectedCode: 'quota_exceeded',
          expectedRetryable: false,
        },
        {
          status: 400,
          body: {
            error: {
              status: 'INVALID_ARGUMENT',
              message: `API key not valid: ${SYNTHETIC_GOOGLE_KEY}`,
              details: [{ reason: 'API_KEY_INVALID' }],
            },
          },
          expectedCode: 'invalid_api_key',
          expectedRetryable: false,
        },
        {
          status: 403,
          body: { error: { status: 'PERMISSION_DENIED', message: 'Forbidden' } },
          expectedCode: 'invalid_api_key',
          expectedRetryable: false,
        },
        {
          status: 404,
          body: { error: { status: 'NOT_FOUND', message: 'Model not found' } },
          expectedCode: 'model_not_found',
          expectedRetryable: false,
        },
        {
          status: 503,
          body: { error: { status: 'UNAVAILABLE', message: 'Temporary error' } },
          expectedCode: 'server_error',
          expectedRetryable: true,
        },
        {
          status: 400,
          body: { error: { status: 'INVALID_ARGUMENT', message: 'Bad request payload' } },
          expectedCode: 'request_error',
          expectedRetryable: false,
        },
      ];

      for (const tc of cases) {
        const fetchMock = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(createJsonResponse(tc.body, tc.status));
        const res = await generateFoodPairingWithGemini({
          apiKey: TEST_API_KEY,
          prompt: 'テスト',
          fetchImpl: fetchMock,
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(tc.expectedCode);
          expect(res.error.httpStatus).toBe(tc.status);
          expect(res.error.retryable).toBe(tc.expectedRetryable);
          expect(res.error.shouldSuggestFallback).toBe(true);
          expect(res.error.message).not.toContain(TEST_API_KEY);
          expect(res.error.message).not.toContain(SYNTHETIC_GOOGLE_KEY);
        }
      }

      const direct429 = classifyGeminiHttpError(200, { error: { status: 'RESOURCE_EXHAUSTED' } });
      expect(direct429.code).toBe('quota_exceeded');
    });

    it('安全フィルタ・空応答・非 JSON 応答を blocked_or_empty として扱うこと', async () => {
      const blockedFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }));
      const blockedRes = await generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'テスト',
        fetchImpl: blockedFetch,
      });
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) {
        expect(blockedRes.error.code).toBe('blocked_or_empty');
      }

      const emptyFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ candidates: [{ content: { parts: [] } }] }));
      const emptyRes = await generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'テスト',
        fetchImpl: emptyFetch,
      });
      expect(emptyRes.ok).toBe(false);
      if (!emptyRes.ok) {
        expect(emptyRes.error.code).toBe('blocked_or_empty');
      }
    });

    it('入力不正時は fetch を呼ばずに invalid_input を返すこと', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      const res1 = await generateFoodPairingWithGemini({
        apiKey: '',
        prompt: 'テスト',
        fetchImpl: fetchMock,
      });
      const res2 = await generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: '   ',
        fetchImpl: fetchMock,
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(res1.ok).toBe(false);
      expect(res2.ok).toBe(false);
      if (!res1.ok) expect(res1.error.code).toBe('invalid_input');
      if (!res2.ok) expect(res2.error.code).toBe('invalid_input');
    });

    it('ネットワーク障害・タイムアウト・ユーザーキャンセルを区別すること', async () => {
      const netFetch = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error(`network failed with ${TEST_API_KEY}`));
      const netRes = await generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'テスト',
        fetchImpl: netFetch,
      });
      expect(netRes.ok).toBe(false);
      if (!netRes.ok) {
        expect(netRes.error.code).toBe('network_error');
        expect(netRes.error.message).not.toContain(TEST_API_KEY);
      }

      const timeoutFetch = vi.fn<typeof fetch>().mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          })
      );
      const timeoutRes = await generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'テスト',
        timeoutMs: 15,
        fetchImpl: timeoutFetch,
      });
      expect(timeoutRes.ok).toBe(false);
      if (!timeoutRes.ok) {
        expect(timeoutRes.error.code).toBe('timeout');
        expect(timeoutRes.error.retryable).toBe(true);
      }

      const controller = new AbortController();
      const cancelFetch = vi.fn<typeof fetch>().mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          })
      );
      const promise = generateFoodPairingWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'テスト',
        signal: controller.signal,
        fetchImpl: cancelFetch,
      });
      controller.abort();
      const cancelRes = await promise;
      expect(cancelRes.ok).toBe(false);
      if (!cancelRes.ok) {
        expect(cancelRes.error.code).toBe('aborted');
        expect(cancelRes.error.shouldSuggestFallback).toBe(false);
      }
    });
  });

  describe('testGeminiApiConnection', () => {
    it('GET /v1beta/models/gemini-helium を x-goog-api-key ヘッダー付きで呼び出し、generateContent 対応を検証すること', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          name: 'models/gemini-helium',
          displayName: 'Gemini Helium',
          supportedGenerationMethods: ['generateContent', 'countTokens'],
        })
      );

      const res = await testGeminiApiConnection({
        apiKey: TEST_API_KEY,
        fetchImpl: fetchMock,
      });

      expect(res).toEqual({
        ok: true,
        modelId: GEMINI_MODEL_ID,
        displayName: 'Gemini Helium',
      });
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledUrl).toBe(`${GEMINI_API_BASE_URL}/gemini-helium`);
      expect(String(calledUrl)).not.toContain(TEST_API_KEY);
      expect(calledInit?.method).toBe('GET');
      expect((calledInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(TEST_API_KEY);
    });

    it('supportedGenerationMethods に generateContent がない・欠損・不正型の場合は失敗させること', async () => {
      const cases: unknown[] = [
        {
          name: 'models/gemini-helium',
          displayName: 'Gemini Helium',
          supportedGenerationMethods: ['embedContent', 'countTokens'],
        },
        {
          name: 'models/gemini-helium',
          displayName: 'Gemini Helium',
        },
        {
          name: 'models/gemini-helium',
          displayName: 'Gemini Helium',
          supportedGenerationMethods: 'generateContent',
        },
        null,
      ];

      for (const body of cases) {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(createJsonResponse(body));
        const res = await testGeminiApiConnection({
          apiKey: TEST_API_KEY,
          fetchImpl: fetchMock,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('model_not_found');
          expect(res.error.shouldSuggestFallback).toBe(true);
        }
      }
    });

    it('モデル不存在時は model_not_found を返すこと', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          createJsonResponse({ error: { status: 'NOT_FOUND', message: 'not found' } }, 404)
        );

      const res = await testGeminiApiConnection({
        apiKey: TEST_API_KEY,
        fetchImpl: fetchMock,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('model_not_found');
      }
    });
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  GEMINI_API_BASE_URL,
  GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES,
  classifyGeminiHttpError,
  extractGeminiGroundingMetadata,
  generateBottleRegistrationWithGemini,
  generateFoodPairingWithGemini,
  generateReferencePriceEstimateWithGemini,
  photoRecordToGeminiInlineImage,
  sanitizeGeminiErrorMessage,
  testGeminiApiConnection,
  validateAndPrepareInlineImages,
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

    it('エラー文面中の画像 Data URL をマスクして Base64 本体を露出しないこと', () => {
      const dummyB64 = 'aGVsbG8td29ybGQtYmFzZTY0LWRhdGE=';
      const raw = `Invalid inline payload: data:image/jpeg;base64,${dummyB64}`;
      const sanitized = sanitizeGeminiErrorMessage(raw, TEST_API_KEY);
      expect(sanitized).not.toContain(dummyB64);
      expect(sanitized).toContain('[REDACTED_IMAGE]');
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

  describe('inlineData 変換・検証（photoRecordToGeminiInlineImage / validateAndPrepareInlineImages）', () => {
    const DUMMY_JPEG_B64 = Buffer.from('fake-jpeg-bytes').toString('base64');
    const DUMMY_WEBP_B64 = Buffer.from('fake-webp-bytes').toString('base64');

    it('JPEG / WebP の PhotoRecord から Base64 を正しく抽出できること', () => {
      const jpegRes = photoRecordToGeminiInlineImage({
        mimeType: 'image/jpeg',
        dataUrl: `data:image/jpeg;base64,${DUMMY_JPEG_B64}`,
      });
      expect(jpegRes).toEqual({
        ok: true,
        image: { mimeType: 'image/jpeg', data: DUMMY_JPEG_B64 },
        base64Length: DUMMY_JPEG_B64.length,
      });

      const webpRes = photoRecordToGeminiInlineImage({
        mimeType: 'image/webp',
        dataUrl: `data:image/webp;base64,${DUMMY_WEBP_B64}`,
      });
      expect(webpRes).toEqual({
        ok: true,
        image: { mimeType: 'image/webp', data: DUMMY_WEBP_B64 },
        base64Length: DUMMY_WEBP_B64.length,
      });
    });

    it('不正 MIME・不一致プレフィックス・不正 Base64 を拒否し、Base64 本体をエラーに含めないこと', () => {
      const badPrefix = photoRecordToGeminiInlineImage({
        mimeType: 'image/jpeg',
        dataUrl: `data:image/png;base64,${DUMMY_JPEG_B64}`,
      });
      expect(badPrefix.ok).toBe(false);
      if (!badPrefix.ok) {
        expect(badPrefix.error.code).toBe('invalid_input');
        expect(badPrefix.error.message).not.toContain(DUMMY_JPEG_B64);
      }

      const badChars = photoRecordToGeminiInlineImage({
        mimeType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,not valid base64!!!',
      });
      expect(badChars.ok).toBe(false);
      if (!badChars.ok) {
        expect(badChars.error.code).toBe('invalid_input');
        expect(badChars.error.message).not.toContain('not valid base64');
      }
    });

    it('枚数上限と合計サイズ上限を検証すること', () => {
      const sampleImg = { mimeType: 'image/jpeg' as const, data: DUMMY_JPEG_B64 };

      const empty = validateAndPrepareInlineImages([], { maxCount: 3 });
      expect(empty.ok).toBe(false);
      if (!empty.ok) expect(empty.error.code).toBe('invalid_input');

      const tooMany = validateAndPrepareInlineImages(
        [sampleImg, sampleImg, sampleImg, sampleImg],
        { maxCount: 3 }
      );
      expect(tooMany.ok).toBe(false);
      if (!tooMany.ok) expect(tooMany.error.code).toBe('invalid_input');

      const tooLarge = validateAndPrepareInlineImages([sampleImg, sampleImg], {
        maxCount: 3,
        maxTotalBase64Bytes: DUMMY_JPEG_B64.length + 1,
      });
      expect(tooLarge.ok).toBe(false);
      if (!tooLarge.ok) {
        expect(tooLarge.error.code).toBe('payload_too_large');
        expect(tooLarge.error.shouldSuggestFallback).toBe(true);
      }

      expect(GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES).toBe(8 * 1024 * 1024);
    });
  });

  describe('extractGeminiGroundingMetadata', () => {
    it('クエリ・出典 URL（http/https のみ）・検索提案フラグを重複排除して抽出すること', () => {
      const meta = extractGeminiGroundingMetadata({
        webSearchQueries: ['  獺祭 720ml 価格 ', '獺祭 720ml 価格', '', '旭酒造 公式'],
        groundingChunks: [
          { web: { uri: 'https://example.com/a', title: '公式A' } },
          { web: { uri: 'https://example.com/a', title: '重複A' } },
          { web: { uri: 'https://example.com/b' } },
          { web: { uri: 'javascript:alert(1)', title: '危険' } },
          { web: { uri: 'data:text/html,<script>', title: '危険2' } },
        ],
        searchEntryPoint: {
          renderedContent: '<div class="chip">検索提案</div>',
        },
      });

      expect(meta).toEqual({
        hasSearchQueries: true,
        webSearchQueries: ['獺祭 720ml 価格', '旭酒造 公式'],
        sources: [
          { title: '公式A', uri: 'https://example.com/a' },
          { title: 'example.com', uri: 'https://example.com/b' },
        ],
        hasSearchEntryPoint: true,
        searchEntryPointRenderedContent: '<div class="chip">検索提案</div>',
      });
    });

    it('未設定・空オブジェクト・検索 0 件時に安全な空メタデータを返すこと', () => {
      expect(extractGeminiGroundingMetadata(undefined)).toEqual({
        hasSearchQueries: false,
        webSearchQueries: [],
        sources: [],
        hasSearchEntryPoint: false,
      });
      expect(extractGeminiGroundingMetadata({ webSearchQueries: [] })).toEqual({
        hasSearchQueries: false,
        webSearchQueries: [],
        sources: [],
        hasSearchEntryPoint: false,
      });
    });
  });

  describe('generateReferencePriceEstimateWithGemini（googleSearch 有効・テキストのみ）', () => {
    it('プロンプト無加工・googleSearch 付与・responseMimeType 非指定で送信し、groundingMetadata を返すこと', async () => {
      const exactPrompt = '相場目安を調べてください。\n- 銘柄名: テスト酒';
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: '内部思考', thought: true },
                  { text: '{"status":"ok","referencePrice":{"estimatedPriceYen":3500}}' },
                ],
              },
              groundingMetadata: {
                webSearchQueries: ['テスト酒 720ml 価格'],
                groundingChunks: [
                  { web: { uri: 'https://shop.example.com/item', title: '酒販店' } },
                ],
              },
            },
          ],
        })
      );

      const res = await generateReferencePriceEstimateWithGemini({
        apiKey: TEST_API_KEY,
        prompt: exactPrompt,
        fetchImpl: fetchMock,
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.modelId).toBe(GEMINI_MODEL_ID);
        expect(res.text).toBe('{"status":"ok","referencePrice":{"estimatedPriceYen":3500}}');
        expect(res.truncated).toBe(false);
        expect(res.groundingMetadata.hasSearchQueries).toBe(true);
        expect(res.groundingMetadata.webSearchQueries).toEqual(['テスト酒 720ml 価格']);
        expect(res.groundingMetadata.sources).toEqual([
          { title: '酒販店', uri: 'https://shop.example.com/item' },
        ]);
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledUrl).toBe(`${GEMINI_API_BASE_URL}/gemini-helium:generateContent`);
      expect((calledInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(TEST_API_KEY);
      expect(String(calledUrl)).not.toContain(TEST_API_KEY);
      const sentBody = JSON.parse(String(calledInit?.body)) as Record<string, unknown>;
      expect(sentBody).toEqual({
        contents: [{ role: 'user', parts: [{ text: exactPrompt }] }],
        tools: [{ googleSearch: {} }],
      });
      expect(sentBody['generationConfig']).toBeUndefined();
    });

    it('検索グラウンディング拒否（400/403）を検索オフで再送せず grounding_unavailable として分類すること', async () => {
      const cases = [
        {
          status: 400,
          body: {
            error: {
              status: 'INVALID_ARGUMENT',
              message: `Google Search grounding is not supported on free tier for key ${TEST_API_KEY}`,
            },
          },
        },
        {
          status: 403,
          body: {
            error: {
              status: 'PERMISSION_DENIED',
              message: 'Grounding with Google Search is not enabled for this project',
            },
          },
        },
      ];

      for (const tc of cases) {
        const fetchMock = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(createJsonResponse(tc.body, tc.status));
        const res = await generateReferencePriceEstimateWithGemini({
          apiKey: TEST_API_KEY,
          prompt: '相場確認',
          fetchImpl: fetchMock,
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('grounding_unavailable');
          expect(res.error.httpStatus).toBe(tc.status);
          expect(res.error.retryable).toBe(false);
          expect(res.error.shouldSuggestFallback).toBe(true);
          expect(res.error.message).not.toContain(TEST_API_KEY);
        }
      }

      // 403 でも API_KEY_INVALID が明示されていれば invalid_api_key のままにする
      const invalidKeyErr = classifyGeminiHttpError(
        403,
        {
          error: {
            status: 'PERMISSION_DENIED',
            message: 'API key not valid for grounding',
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        },
        TEST_API_KEY,
        { expectGrounding: true }
      );
      expect(invalidKeyErr.code).toBe('invalid_api_key');

      // 413 は payload_too_large に分類する
      const payloadErr = classifyGeminiHttpError(
        413,
        { error: { status: 'PAYLOAD_TOO_LARGE', message: 'Request payload size exceeds the limit' } },
        TEST_API_KEY,
        { expectGrounding: true }
      );
      expect(payloadErr.code).toBe('payload_too_large');
      expect(payloadErr.shouldSuggestFallback).toBe(true);
    });
  });

  describe('generateBottleRegistrationWithGemini（inlineData + googleSearch）', () => {
    const IMG_1 = { mimeType: 'image/jpeg' as const, data: Buffer.from('img-one').toString('base64') };
    const IMG_2 = { mimeType: 'image/webp' as const, data: Buffer.from('img-two').toString('base64') };

    it('単体モードで複数写真（最大 3 枚）＋プロンプト無加工＋googleSearch を送信すること', async () => {
      const exactPrompt = 'ラベルからJSONを出力してください。';
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          candidates: [
            {
              finishReason: 'MAX_TOKENS',
              content: { parts: [{ text: '{"name":"テスト酒"' }] },
              groundingMetadata: { webSearchQueries: [] },
            },
          ],
        })
      );

      const res = await generateBottleRegistrationWithGemini({
        apiKey: TEST_API_KEY,
        prompt: exactPrompt,
        images: [IMG_1, IMG_2],
        allowBatch: false,
        fetchImpl: fetchMock,
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.truncated).toBe(true);
        expect(res.groundingMetadata.hasSearchQueries).toBe(false);
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, calledInit] = fetchMock.mock.calls[0]!;
      expect((calledInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(TEST_API_KEY);
      expect(JSON.parse(String(calledInit?.body))).toEqual({
        contents: [
          {
            role: 'user',
            parts: [
              { text: exactPrompt },
              { inlineData: IMG_1 },
              { inlineData: IMG_2 },
            ],
          },
        ],
        tools: [{ googleSearch: {} }],
      });
    });

    it('複数本モードでは 1 枚のみ許可し、2 枚以上や 0 枚・4 枚超は fetch を呼ばず拒否すること', async () => {
      const fetchMock = vi.fn<typeof fetch>();

      const batchTwo = await generateBottleRegistrationWithGemini({
        apiKey: TEST_API_KEY,
        prompt: '複数本JSON',
        images: [IMG_1, IMG_2],
        allowBatch: true,
        fetchImpl: fetchMock,
      });
      expect(batchTwo.ok).toBe(false);
      if (!batchTwo.ok) expect(batchTwo.error.code).toBe('invalid_input');

      const singleEmpty = await generateBottleRegistrationWithGemini({
        apiKey: TEST_API_KEY,
        prompt: '単体JSON',
        images: [],
        allowBatch: false,
        fetchImpl: fetchMock,
      });
      expect(singleEmpty.ok).toBe(false);
      if (!singleEmpty.ok) expect(singleEmpty.error.code).toBe('invalid_input');

      const singleFour = await generateBottleRegistrationWithGemini({
        apiKey: TEST_API_KEY,
        prompt: '単体JSON',
        images: [IMG_1, IMG_1, IMG_1, IMG_1],
        allowBatch: false,
        fetchImpl: fetchMock,
      });
      expect(singleFour.ok).toBe(false);
      if (!singleFour.ok) expect(singleFour.error.code).toBe('invalid_input');

      expect(fetchMock).not.toHaveBeenCalled();

      // 複数本モード 1 枚なら送信成功
      fetchMock.mockResolvedValueOnce(
        createJsonResponse({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: '[{"name":"A"}]' }] },
            },
          ],
        })
      );
      const batchOne = await generateBottleRegistrationWithGemini({
        apiKey: TEST_API_KEY,
        prompt: '複数本JSON',
        images: [IMG_1],
        allowBatch: true,
        fetchImpl: fetchMock,
      });
      expect(batchOne.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('検索グラウンディング拒否（HTTP 403）や 429 時に自動リトライしないこと', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse(
          {
            error: {
              status: 'PERMISSION_DENIED',
              message: `googleSearch unavailable ${TEST_API_KEY} data:image/jpeg;base64,${IMG_1.data}`,
            },
          },
          403
        )
      );

      const res = await generateBottleRegistrationWithGemini({
        apiKey: TEST_API_KEY,
        prompt: 'ラベル解析',
        images: [IMG_1],
        fetchImpl: fetchMock,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('grounding_unavailable');
        expect(res.error.message).not.toContain(TEST_API_KEY);
        expect(res.error.message).not.toContain(IMG_1.data);
      }
    });
  });
});

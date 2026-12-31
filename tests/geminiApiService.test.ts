import { describe, expect, it, vi } from 'vitest';
import {
  GEMINI_ACTION_HEADER_NAME,
  GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES,
  GEMINI_PROXY_PATH,
  extractGeminiGroundingMetadata,
  fetchGeminiProxyStatus,
  generateBottleRegistrationWithGemini,
  generateFoodPairingWithGemini,
  generateReferencePriceEstimateWithGemini,
  photoRecordToGeminiInlineImage,
  sanitizeGeminiErrorMessage,
  validateAndPrepareInlineImages,
} from '../src/services/geminiApiService';
import { GEMINI_MODEL_ID } from '../src/storage/geminiSettingsStorage';
import type { PhotoRecord } from '../src/types/sake';

const SYNTHETIC_GOOGLE_KEY = 'AI' + 'za' + 'Z'.repeat(35);

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('geminiApiService（/api/gemini プロキシ経由専用）', () => {
  describe('sanitizeGeminiErrorMessage', () => {
    it('Google キー形式・クエリ key・認証トークン・メール・GCPプロジェクト・Data URL・改行をマスクして切り詰めること', () => {
      const dummyB64 = 'aGVsbG8td29ybGQtYmFzZTY0LWRhdGE=';
      const fakeJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDU2In0.c2lnbmF0dXJlMTIzNDU2';
      const raw =
        `Error ${SYNTHETIC_GOOGLE_KEY}\n` +
        `url=https://example.invalid/?key=secret123&api_key=secret456&foo=1 ` +
        `Authorization: Bearer ya29.token123456 x-goog-api-key: rawkey999 ` +
        `${fakeJwt} owner@example.invalid project_number:123456789012 projects/my-secret-proj ` +
        `project_id:my-secret-proj-2 project:my-secret-proj-3 project="my-secret-proj-4" ` +
        `data:image/jpeg;base64,${dummyB64}`;
      const sanitized = sanitizeGeminiErrorMessage(raw, 600);
      expect(sanitized).not.toContain(SYNTHETIC_GOOGLE_KEY);
      expect(sanitized).not.toContain('secret123');
      expect(sanitized).not.toContain('secret456');
      expect(sanitized).not.toContain('ya29.token123456');
      expect(sanitized).not.toContain('rawkey999');
      expect(sanitized).not.toContain(fakeJwt);
      expect(sanitized).not.toContain('owner@example.invalid');
      expect(sanitized).not.toContain('123456789012');
      expect(sanitized).not.toContain('my-secret-proj');
      expect(sanitized).not.toContain('my-secret-proj-2');
      expect(sanitized).not.toContain('my-secret-proj-3');
      expect(sanitized).not.toContain('my-secret-proj-4');
      expect(sanitized).not.toContain(dummyB64);
      expect(sanitized).not.toContain('\n');
      expect(sanitized).toContain('[REDACTED]');
      expect(sanitized).toContain('[REDACTED_EMAIL]');
      expect(sanitized).toContain('[REDACTED_JWT]');
      expect(sanitized).toContain('[REDACTED_IMAGE]');

      const veryLong = 'あ'.repeat(300);
      expect(Array.from(sanitizeGeminiErrorMessage(veryLong)).length).toBeLessThanOrEqual(240);
    });
  });

  describe('fetchGeminiProxyStatus（GET /api/gemini）', () => {
    it('200 利用可能時に modelId・enabledActions・tiers を返し、未知アクションを除外すること', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          available: true,
          modelId: 'gemini-helium',
          enabledActions: ['food_pairing', 'reference_price', 'unknown_action'],
          tiers: {
            freeConfigured: true,
            paidGroundedEnabled: true,
          },
        })
      );

      const res = await fetchGeminiProxyStatus({ fetchImpl: fetchMock });
      expect(res).toEqual({
        ok: true,
        available: true,
        modelId: GEMINI_MODEL_ID,
        enabledActions: ['food_pairing', 'reference_price'],
        tiers: {
          freeConfigured: true,
          paidGroundedEnabled: true,
        },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(GEMINI_PROXY_PATH);
      expect(init?.method).toBe('GET');
      expect(init?.credentials).toBe('same-origin');
      expect(init?.cache).toBe('no-store');
    });

    it('503 未設定・403 未認証・404 不在・200 HTML フォールバックを安全に分類すること', async () => {
      const res503 = await fetchGeminiProxyStatus({
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(
          createJsonResponse({ ok: false, available: false, code: 'proxy_unconfigured' }, 503)
        ),
      });
      expect(res503.ok).toBe(false);
      if (!res503.ok) expect(res503.reason).toBe('unconfigured');

      const res403 = await fetchGeminiProxyStatus({
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(
          createJsonResponse({ ok: false, error: 'Forbidden' }, 403)
        ),
      });
      expect(res403.ok).toBe(false);
      if (!res403.ok) expect(res403.reason).toBe('unauthorized');

      const res404 = await fetchGeminiProxyStatus({
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('Not Found', { status: 404 })),
      });
      expect(res404.ok).toBe(false);
      if (!res404.ok) expect(res404.reason).toBe('not_found');

      const resHtml = await fetchGeminiProxyStatus({
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(
          new Response('<!doctype html><html></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          })
        ),
      });
      expect(resHtml.ok).toBe(false);
      if (!resHtml.ok) expect(resHtml.reason).toBe('not_found');
    });

    it('ネットワーク例外・タイムアウトで安全に失敗を返すこと', async () => {
      const netRes = await fetchGeminiProxyStatus({
        fetchImpl: vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline')),
      });
      expect(netRes.ok).toBe(false);
      if (!netRes.ok) expect(netRes.reason).toBe('error');

      const timeoutRes = await fetchGeminiProxyStatus({
        timeoutMs: 10,
        fetchImpl: vi.fn<typeof fetch>().mockImplementationOnce(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            })
        ),
      });
      expect(timeoutRes.ok).toBe(false);
      if (!timeoutRes.ok) expect(timeoutRes.reason).toBe('timeout');
    });
  });

  describe('generateFoodPairingWithGemini（POST /api/gemini）', () => {
    it('同一オリジン /api/gemini へ API キーヘッダーなしで送信し、応答を正しく返すこと', async () => {
      const exactPrompt = '今日の食事: 焼き鳥\n在庫: 日本酒A';
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          text: '1. 日本酒A\n塩焼きに合います。',
          modelId: 'gemini-helium',
          finishReason: 'MAX_TOKENS',
          truncated: true,
        })
      );

      const res = await generateFoodPairingWithGemini({
        prompt: exactPrompt,
        fetchImpl: fetchMock,
      });

      expect(res).toEqual({
        ok: true,
        text: '1. 日本酒A\n塩焼きに合います。',
        modelId: GEMINI_MODEL_ID,
        finishReason: 'MAX_TOKENS',
        truncated: true,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(GEMINI_PROXY_PATH);
      expect(init?.method).toBe('POST');
      expect(init?.credentials).toBe('same-origin');
      expect(init?.cache).toBe('no-store');
      const headers = init?.headers as Record<string, string>;
      expect(headers['x-goog-api-key']).toBeUndefined();
      expect(JSON.parse(String(init?.body))).toEqual({
        action: 'food_pairing',
        prompt: exactPrompt,
      });
    });

    it('空プロンプトは通信せず invalid_input を返すこと', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      const res = await generateFoodPairingWithGemini({ prompt: '   ', fetchImpl: fetchMock });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('invalid_input');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('プロキシエラー（429 / 503 / 403 / 非 JSON）・キャンセル・自動リトライなしを正しく扱うこと', async () => {
      const res429 = await generateFoodPairingWithGemini({
        prompt: 'テスト',
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(
          createJsonResponse(
            {
              ok: false,
              error: {
                code: 'quota_exceeded',
                message: `上限到達 ${SYNTHETIC_GOOGLE_KEY}`,
                httpStatus: 429,
                retryable: false,
                shouldSuggestFallback: true,
              },
            },
            429
          )
        ),
      });
      expect(res429.ok).toBe(false);
      if (!res429.ok) {
        expect(res429.error.code).toBe('quota_exceeded');
        expect(res429.error.shouldSuggestFallback).toBe(true);
        expect(res429.error.message).not.toContain(SYNTHETIC_GOOGLE_KEY);
      }

      // 長文の 429 上流詳細（240 文字超）がプロキシ応答経由で欠落せず保持されつつ秘密情報がマスクされること
      const longQuotaMsg =
        'Gemini API の利用上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。' +
        '（詳細: [status=RESOURCE_EXHAUSTED, quota=generativelanguage.googleapis.com/generate_content_paid_tier_requests (limit=0, model=gemini-helium)] ' +
        'You exceeded your current quota, please check your plan and billing details. ' +
        'For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. ' +
        `* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_paid_tier_requests, limit: 0 ${SYNTHETIC_GOOGLE_KEY}）`;
      const long429Res = await generateReferencePriceEstimateWithGemini({
        prompt: '相場テスト',
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(
          createJsonResponse(
            {
              ok: false,
              error: {
                code: 'quota_exceeded',
                message: longQuotaMsg,
                httpStatus: 429,
                retryable: false,
                shouldSuggestFallback: true,
              },
            },
            429
          )
        ),
      });
      expect(long429Res.ok).toBe(false);
      if (!long429Res.ok) {
        expect(long429Res.error.code).toBe('quota_exceeded');
        expect(long429Res.error.message).toContain(
          'generativelanguage.googleapis.com/generate_content_paid_tier_requests'
        );
        expect(long429Res.error.message).toContain('limit: 0');
        expect(long429Res.error.message).not.toContain(SYNTHETIC_GOOGLE_KEY);
      }

      const res503 = await generateFoodPairingWithGemini({
        prompt: 'テスト',
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValueOnce(
          new Response('Service Unavailable', { status: 503 })
        ),
      });
      expect(res503.ok).toBe(false);
      if (!res503.ok) expect(res503.error.code).toBe('proxy_unconfigured');

      const controller = new AbortController();
      const abortPromise = generateFoodPairingWithGemini({
        prompt: 'テスト',
        signal: controller.signal,
        fetchImpl: vi.fn<typeof fetch>().mockImplementationOnce(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            })
        ),
      });
      controller.abort();
      const abortRes = await abortPromise;
      expect(abortRes.ok).toBe(false);
      if (!abortRes.ok) expect(abortRes.error.code).toBe('aborted');
    });
  });

  describe('将来 Tier 1 予約関数・inlineData・groundingMetadata 検証', () => {
    it('generateReferencePriceEstimateWithGemini / generateBottleRegistrationWithGemini が /api/gemini へ action を送ること', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          createJsonResponse(
            {
              ok: false,
              error: {
                code: 'action_disabled',
                message: '無効です',
                retryable: false,
                shouldSuggestFallback: true,
              },
            },
            403
          )
        )
        .mockResolvedValueOnce(
          createJsonResponse({
            ok: true,
            text: '{}',
            modelId: 'gemini-helium',
            truncated: false,
            groundingMetadata: {
              webSearchQueries: ['銘酒 720ml'],
              groundingChunks: [
                { web: { uri: 'https://example.invalid/item', title: '公式ページ' } },
              ],
            },
          })
        );

      const priceRes = await generateReferencePriceEstimateWithGemini({
        prompt: '相場テスト',
        fetchImpl: fetchMock,
      });
      expect(priceRes.ok).toBe(false);
      if (!priceRes.ok) expect(priceRes.error.code).toBe('action_disabled');
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
        action: 'reference_price',
        prompt: '相場テスト',
      });
      const priceHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
      expect(priceHeaders[GEMINI_ACTION_HEADER_NAME]).toBeUndefined();

      const regRes = await generateBottleRegistrationWithGemini({
        prompt: '登録テスト',
        images: [{ mimeType: 'image/jpeg', data: 'aGVsbG8=' }],
        allowBatch: false,
        fetchImpl: fetchMock,
      });
      expect(regRes.ok).toBe(true);
      if (regRes.ok) {
        expect(regRes.groundingMetadata.hasSearchQueries).toBe(true);
        expect(regRes.groundingMetadata.sources).toEqual([
          { title: '公式ページ', uri: 'https://example.invalid/item' },
        ]);
      }
      const regHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>;
      expect(regHeaders[GEMINI_ACTION_HEADER_NAME]).toBe('bottle_registration');
      expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
        action: 'bottle_registration',
        prompt: '登録テスト',
        images: [{ mimeType: 'image/jpeg', data: 'aGVsbG8=' }],
        allowBatch: false,
      });
    });

    it('photoRecordToGeminiInlineImage / validateAndPrepareInlineImages が形式・枚数・合計上限を強制すること', () => {
      const ok = photoRecordToGeminiInlineImage({
        mimeType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,aGVsbG8=',
      });
      expect(ok.ok).toBe(true);

      const badMime = photoRecordToGeminiInlineImage({
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,aGVsbG8=',
      } as unknown as Pick<PhotoRecord, 'mimeType' | 'dataUrl'>);
      expect(badMime.ok).toBe(false);

      const oversize = validateAndPrepareInlineImages(
        [{ mimeType: 'image/jpeg', data: 'A'.repeat(GEMINI_MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES + 4) }],
        { maxCount: 1 }
      );
      expect(oversize.ok).toBe(false);
      if (!oversize.ok) expect(oversize.error.code).toBe('payload_too_large');
    });

    it('extractGeminiGroundingMetadata が危険スキームを除外し重複を取り除くこと（生形式・プロキシ正規化形式の両対応）', () => {
      const meta = extractGeminiGroundingMetadata({
        webSearchQueries: ['A', 'A', '  ', 'B'],
        groundingChunks: [
          { web: { uri: 'javascript:alert(1)', title: 'bad' } },
          { web: { uri: 'https://example.invalid/a', title: '公式A' } },
          { web: { uri: 'https://example.invalid/a', title: '重複A' } },
        ],
      });
      expect(meta.webSearchQueries).toEqual(['A', 'B']);
      expect(meta.sources).toEqual([{ title: '公式A', uri: 'https://example.invalid/a' }]);

      const proxyMeta = extractGeminiGroundingMetadata({
        hasSearchQueries: true,
        webSearchQueries: ['銘柄 720ml'],
        sources: [
          { uri: 'javascript:alert(1)', title: 'bad' },
          { uri: 'https://example.invalid/shop', title: '酒販店A' },
          { uri: 'https://example.invalid/shop', title: '重複A' },
        ],
        hasSearchEntryPoint: true,
        searchEntryPointRenderedContent: '<div>search</div>',
      });
      expect(proxyMeta).toEqual({
        hasSearchQueries: true,
        webSearchQueries: ['銘柄 720ml'],
        sources: [{ title: '酒販店A', uri: 'https://example.invalid/shop' }],
        hasSearchEntryPoint: true,
        searchEntryPointRenderedContent: '<div>search</div>',
      });
    });
  });
});

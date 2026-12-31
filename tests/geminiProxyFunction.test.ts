import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TEST_TEAM_DOMAIN = 'mock-team.cloudflareaccess.invalid';
const TEST_AUD = 'mock-aud-tag-proxy-0001';
const TEST_GEMINI_KEY = 'test-dummy-free-gemini-key-0001';
const TEST_PAID_GEMINI_KEY = 'test-dummy-paid-gemini-key-0002';
const SYNTHETIC_GOOGLE_KEY = 'AI' + 'za' + 'Z'.repeat(35);
const GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent';

interface MockEnv {
  SAKE_ACCESS_TEAM_DOMAIN?: string;
  SAKE_ACCESS_AUD?: string;
  SAKE_GEMINI_API_KEY?: string;
  SAKE_GEMINI_PAID_API_KEY?: string;
  SAKE_GEMINI_ENABLE_GROUNDING?: string;
}

interface SignedKeyPair {
  kid: string;
  privateKey: webcrypto.CryptoKey;
  publicJwk: webcrypto.JsonWebKey & { kid: string; alg: string; use: string };
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function jsonToBase64Url(value: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function createTempRsaKeyPair(kid: string): Promise<SignedKeyPair> {
  const keyPair = await webcrypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );

  const exported = await webcrypto.subtle.exportKey('jwk', keyPair.publicKey);
  return {
    kid,
    privateKey: keyPair.privateKey,
    publicJwk: { ...exported, kid, alg: 'RS256', use: 'sig' },
  };
}

async function signJwt(
  keyPair: SignedKeyPair,
  payloadOverrides: Record<string, unknown> = {}
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = jsonToBase64Url({ alg: 'RS256', typ: 'JWT', kid: keyPair.kid });
  const payloadB64 = jsonToBase64Url({
    iss: `https://${TEST_TEAM_DOMAIN}`,
    aud: [TEST_AUD],
    exp: nowSec + 300,
    nbf: nowSec - 60,
    sub: 'mock-user-sub',
    ...payloadOverrides,
  });
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigBuffer = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, signingInput);
  return `${headerB64}.${payloadB64}.${toBase64Url(new Uint8Array(sigBuffer))}`;
}

function createValidEnv(overrides: Partial<MockEnv> = {}): MockEnv {
  return {
    SAKE_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    SAKE_ACCESS_AUD: TEST_AUD,
    SAKE_GEMINI_API_KEY: TEST_GEMINI_KEY,
    ...overrides,
  };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function invokeGet(env: MockEnv, jwt?: string): Promise<Response> {
  const { onRequestGet } = await import('../functions/api/gemini');
  const headers = new Headers();
  if (jwt !== undefined) {
    headers.set('Cf-Access-Jwt-Assertion', jwt);
  }
  const request = new Request('https://sake-preview.invalid/api/gemini', {
    method: 'GET',
    headers,
  });
  return onRequestGet({
    request,
    functionPath: '/api/gemini',
    waitUntil: () => undefined,
    next: async () => new Response('unused', { status: 404 }),
    env,
    params: {},
    data: {},
  });
}

async function invokePost(
  env: MockEnv,
  body: unknown,
  options: {
    jwt?: string;
    contentType?: string;
    origin?: string;
    rawBody?: string;
    contentLength?: string;
    actionHeader?: string;
  } = {}
): Promise<Response> {
  const { onRequestPost } = await import('../functions/api/gemini');
  const headers = new Headers();
  headers.set('Content-Type', options.contentType ?? 'application/json');
  if (options.jwt !== undefined) {
    headers.set('Cf-Access-Jwt-Assertion', options.jwt);
  }
  if (options.origin !== undefined) {
    headers.set('Origin', options.origin);
  }
  if (options.contentLength !== undefined) {
    headers.set('Content-Length', options.contentLength);
  }
  if (options.actionHeader !== undefined) {
    headers.set('X-Sake-Gemini-Action', options.actionHeader);
  }
  const request = new Request('https://sake-preview.invalid/api/gemini', {
    method: 'POST',
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
  return onRequestPost({
    request,
    functionPath: '/api/gemini',
    waitUntil: () => undefined,
    next: async () => new Response('unused', { status: 404 }),
    env,
    params: {},
    data: {},
  });
}

async function invokePostWithRequest(
  env: MockEnv,
  request: Request
): Promise<Response> {
  const { onRequestPost } = await import('../functions/api/gemini');
  return onRequestPost({
    request,
    functionPath: '/api/gemini',
    waitUntil: () => undefined,
    next: async () => new Response('unused', { status: 404 }),
    env,
    params: {},
    data: {},
  });
}

function createStreamingPostRequest(
  body: ReadableStream<Uint8Array>,
  options: { jwt: string; contentLength?: string }
): Request {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cf-Access-Jwt-Assertion': options.jwt,
  });
  if (options.contentLength !== undefined) {
    headers.set('Content-Length', options.contentLength);
  }
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers,
    body,
    duplex: 'half',
  };
  return new Request('https://sake-preview.invalid/api/gemini', init);
}

describe('functions/api/gemini プロキシ（Access JWT・no-store・food_pairing 限定）', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('GET /api/gemini（稼働確認）', () => {
    it('認証通過かつ Secret 設定済みで 200 / no-store / food_pairing のみを返し上流 Gemini を呼ばないこと', async () => {
      const key = await createTempRsaKeyPair('proxy-kid-1');
      const jwt = await signJwt(key);
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );
      globalThis.fetch = fetchMock;

      const res = await invokeGet(createValidEnv(), jwt);
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = await res.json();
      expect(body).toEqual({
        ok: true,
        available: true,
        modelId: 'gemini-helium',
        enabledActions: ['food_pairing'],
        tiers: {
          freeConfigured: true,
          paidGroundedEnabled: false,
        },
      });
      // JWKS 取得のみ（上流 Gemini への呼び出しは 0）
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/cdn-cgi/access/certs');
    });

    it('SAKE_GEMINI_API_KEY 未設定（Preview 相当）は 503 / proxy_unconfigured / no-store で fail-closed になること', async () => {
      const key = await createTempRsaKeyPair('proxy-kid-unconf');
      const jwt = await signJwt(key);
      globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );

      const res = await invokeGet(createValidEnv({ SAKE_GEMINI_API_KEY: '' }), jwt);
      expect(res.status).toBe(503);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = (await res.json()) as { ok: boolean; available: boolean; code: string };
      expect(body.ok).toBe(false);
      expect(body.available).toBe(false);
      expect(body.code).toBe('proxy_unconfigured');
    });

    it('JWT 欠損・不正・Access 環境変数欠損はすべて fail-closed（no-store）で遮断すること', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      globalThis.fetch = fetchMock;

      const noEnvRes = await invokeGet({ SAKE_GEMINI_API_KEY: TEST_GEMINI_KEY }, 'dummy');
      expect(noEnvRes.status).toBe(500);
      expect(noEnvRes.headers.get('Cache-Control')).toBe('no-store');

      const noJwtRes = await invokeGet(createValidEnv());
      expect(noJwtRes.status).toBe(403);
      expect(noJwtRes.headers.get('Cache-Control')).toBe('no-store');
      expect(fetchMock).not.toHaveBeenCalled();

      const key = await createTempRsaKeyPair('proxy-kid-exp');
      const expiredJwt = await signJwt(key, { exp: Math.floor(Date.now() / 1000) - 10 });
      const expRes = await invokeGet(createValidEnv(), expiredJwt);
      expect(expRes.status).toBe(403);
      expect(expRes.headers.get('Cache-Control')).toBe('no-store');
    });
  });

  describe('POST /api/gemini（生成プロキシ・制限・サニタイズ）', () => {
    it('food_pairing 正常系: モデル固定・x-goog-api-key ヘッダー送信・thought 除外・tools 非付与・no-store を満たすこと', async () => {
      const key = await createTempRsaKeyPair('proxy-post-ok');
      const jwt = await signJwt(key);
      const exactPrompt = '今日の食事: 焼き鳥\n在庫: 日本酒A';

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }))
        .mockResolvedValueOnce(
          createJsonResponse({
            candidates: [
              {
                finishReason: 'MAX_TOKENS',
                content: {
                  parts: [
                    { text: '内部思考は返さない', thought: true },
                    { text: '1. 日本酒A\n' },
                    { text: '塩焼きに合います。' },
                  ],
                },
              },
            ],
          })
        );
      globalThis.fetch = fetchMock;

      // クライアントが model / tools / generationConfig を混ぜてもサーバー側で無視する
      const res = await invokePost(
        createValidEnv(),
        {
          action: 'food_pairing',
          prompt: exactPrompt,
          model: 'gemini-unauthorized',
          tools: [{ googleSearch: {} }],
          generationConfig: { responseMimeType: 'application/json' },
        },
        { jwt, origin: 'https://sake-preview.invalid' }
      );

      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = await res.json();
      expect(body).toEqual({
        ok: true,
        text: '1. 日本酒A\n塩焼きに合います。',
        modelId: 'gemini-helium',
        finishReason: 'MAX_TOKENS',
        truncated: true,
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [upstreamUrl, upstreamInit] = fetchMock.mock.calls[1]!;
      expect(upstreamUrl).toBe(GEMINI_ENDPOINT);
      expect(String(upstreamUrl)).not.toContain(TEST_GEMINI_KEY);
      expect((upstreamInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        TEST_GEMINI_KEY
      );
      expect(JSON.parse(String(upstreamInit?.body))).toEqual({
        contents: [{ role: 'user', parts: [{ text: exactPrompt }] }],
      });
    });

    it('案 B（有料フラグ無効時）では reference_price / bottle_registration を 403 action_disabled で拒否すること', async () => {
      const key = await createTempRsaKeyPair('proxy-disabled');
      const jwt = await signJwt(key);
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );
      globalThis.fetch = fetchMock;

      for (const action of ['reference_price', 'bottle_registration']) {
        const res = await invokePost(
          createValidEnv({ SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY }),
          { action, prompt: 'テスト' },
          { jwt }
        );
        expect(res.status).toBe(403);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const body = (await res.json()) as { ok: false; error: { code: string } };
        expect(body.error.code).toBe('action_disabled');
      }
      // JWKS 取得の 1 回のみ（上流 Gemini は 0 回）
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('2 キー分離: 無料/有料の相互フォールバック禁止・同一キー誤設定 fail-closed・GET tiers 動的返却を満たすこと', async () => {
      const key = await createTempRsaKeyPair('proxy-2key');
      const jwt = await signJwt(key);
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );
      globalThis.fetch = fetchMock;

      // 1. 両キー設定 + 有効フラグ true
      const bothEnv = createValidEnv({
        SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      });
      const bothRes = await invokeGet(bothEnv, jwt);
      expect(bothRes.status).toBe(200);
      expect(await bothRes.json()).toEqual({
        ok: true,
        available: true,
        modelId: 'gemini-helium',
        enabledActions: ['food_pairing', 'reference_price', 'bottle_registration'],
        tiers: { freeConfigured: true, paidGroundedEnabled: true },
      });

      // 2. 有料キーのみ設定（無料キー未設定）→ food_pairing は有料キーへフォールバックせず 503
      const paidOnlyEnv: MockEnv = {
        SAKE_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
        SAKE_ACCESS_AUD: TEST_AUD,
        SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      };
      const paidOnlyGet = await invokeGet(paidOnlyEnv, jwt);
      expect(paidOnlyGet.status).toBe(200);
      expect(await paidOnlyGet.json()).toEqual({
        ok: true,
        available: true,
        modelId: 'gemini-helium',
        enabledActions: ['reference_price', 'bottle_registration'],
        tiers: { freeConfigured: false, paidGroundedEnabled: true },
      });
      const freeMissingPost = await invokePost(
        paidOnlyEnv,
        { action: 'food_pairing', prompt: '焼き鳥' },
        { jwt }
      );
      expect(freeMissingPost.status).toBe(503);
      expect(((await freeMissingPost.json()) as { error: { code: string } }).error.code).toBe(
        'proxy_unconfigured'
      );

      // 3. 無料キーのみ + フラグ true → 有料は無料キーへフォールバックせず 503 paid_proxy_unconfigured
      const freeOnlyFlagEnv = createValidEnv({ SAKE_GEMINI_ENABLE_GROUNDING: 'true' });
      const freeOnlyGet = await invokeGet(freeOnlyFlagEnv, jwt);
      expect(await freeOnlyGet.json()).toEqual({
        ok: true,
        available: true,
        modelId: 'gemini-helium',
        enabledActions: ['food_pairing'],
        tiers: { freeConfigured: true, paidGroundedEnabled: false },
      });
      const paidMissingPost = await invokePost(
        freeOnlyFlagEnv,
        { action: 'reference_price', prompt: '銘酒 720ml' },
        { jwt }
      );
      expect(paidMissingPost.status).toBe(503);
      expect(((await paidMissingPost.json()) as { error: { code: string } }).error.code).toBe(
        'paid_proxy_unconfigured'
      );

      // 4. 無料キーと有料キーが同一文字列 → fail-closed で有料を停止
      const sameKeyEnv = createValidEnv({
        SAKE_GEMINI_PAID_API_KEY: TEST_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      });
      const sameKeyGet = await invokeGet(sameKeyEnv, jwt);
      expect(await sameKeyGet.json()).toEqual({
        ok: true,
        available: true,
        modelId: 'gemini-helium',
        enabledActions: ['food_pairing'],
        tiers: { freeConfigured: true, paidGroundedEnabled: false },
      });
      const sameKeyPost = await invokePost(
        sameKeyEnv,
        { action: 'reference_price', prompt: '銘酒 720ml' },
        { jwt }
      );
      expect(sameKeyPost.status).toBe(503);
      expect(((await sameKeyPost.json()) as { error: { code: string } }).error.code).toBe(
        'paid_proxy_unconfigured'
      );

      // JWKS 取得の 1 回のみ（上流 Gemini 呼び出しは 0 回）
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('有料 reference_price: 有料キー・googleSearch・maxOutputTokens・groundingMetadata 正規化・画像拒否を満たすこと', async () => {
      const key = await createTempRsaKeyPair('proxy-refprice');
      const jwt = await signJwt(key);
      const paidEnv = createValidEnv({
        SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      });

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }))
        .mockResolvedValueOnce(
          createJsonResponse({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    { text: '内部思考', thought: true },
                    { text: '{"status":"ok","referencePrice":{"estimatedPriceYen":4200}}' },
                  ],
                },
                groundingMetadata: {
                  webSearchQueries: ['銘酒 720ml 価格', '銘酒 720ml 価格', '  '],
                  groundingChunks: [
                    { web: { uri: 'javascript:alert(1)', title: 'bad' } },
                    { web: { uri: 'https://example.invalid/shop', title: '酒販店A' } },
                    { web: { uri: 'https://example.invalid/shop', title: '重複A' } },
                  ],
                },
              },
            ],
          })
        );
      globalThis.fetch = fetchMock;

      // images 指定は 400 で拒否
      const withImgRes = await invokePost(
        paidEnv,
        {
          action: 'reference_price',
          prompt: '銘酒 720ml',
          images: [{ mimeType: 'image/jpeg', data: 'aGVsbG8=' }],
        },
        { jwt }
      );
      expect(withImgRes.status).toBe(400);

      // 正常実行
      const res = await invokePost(
        paidEnv,
        {
          action: 'reference_price',
          prompt: '銘酒 720ml',
          tools: [],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 999999 },
        },
        { jwt }
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(await res.json()).toEqual({
        ok: true,
        text: '{"status":"ok","referencePrice":{"estimatedPriceYen":4200}}',
        modelId: 'gemini-helium',
        finishReason: 'STOP',
        truncated: false,
        groundingMetadata: {
          hasSearchQueries: true,
          webSearchQueries: ['銘酒 720ml 価格'],
          sources: [{ title: '酒販店A', uri: 'https://example.invalid/shop' }],
          hasSearchEntryPoint: false,
        },
      });

      const [, upstreamInit] = fetchMock.mock.calls[1]!;
      expect((upstreamInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        TEST_PAID_GEMINI_KEY
      );
      expect(JSON.parse(String(upstreamInit?.body))).toEqual({
        contents: [{ role: 'user', parts: [{ text: '銘酒 720ml' }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: { maxOutputTokens: 4096 },
      });
    });

    it('有料 bottle_registration: ヘッダー付き大容量画像・inlineData・一括1枚固定・ヘッダー偽装拒否を満たすこと', async () => {
      const key = await createTempRsaKeyPair('proxy-reg');
      const jwt = await signJwt(key);
      const paidEnv = createValidEnv({
        SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      });
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }))
        .mockResolvedValueOnce(
          createJsonResponse({
            candidates: [
              {
                finishReason: 'STOP',
                content: { parts: [{ text: '{"name":"テスト銘酒","category":"日本酒"}' }] },
              },
            ],
          })
        );
      globalThis.fetch = fetchMock;

      // ヘッダー偽装で food_pairing に 300KB を送った場合は 413
      const spoofRes = await invokePost(
        paidEnv,
        {},
        {
          jwt,
          actionHeader: 'bottle_registration',
          rawBody: JSON.stringify({ action: 'food_pairing', prompt: 'a'.repeat(300_000) }),
        }
      );
      expect(spoofRes.status).toBe(413);

      // 一括モードで 2 枚指定は 400
      const batchTwoRes = await invokePost(
        paidEnv,
        {
          action: 'bottle_registration',
          prompt: '解析してください',
          allowBatch: true,
          images: [
            { mimeType: 'image/jpeg', data: 'aGVsbG8=' },
            { mimeType: 'image/jpeg', data: 'aGVsbG8=' },
          ],
        },
        { jwt, actionHeader: 'bottle_registration' }
      );
      expect(batchTwoRes.status).toBe(400);

      // 単体で 256 KiB 超の有効 Base64 画像（400 KiB）はヘッダー付きで受理されること
      const largeBase64 = 'A'.repeat(400 * 1024);
      const okRes = await invokePost(
        paidEnv,
        {
          action: 'bottle_registration',
          prompt: 'ラベルを解析',
          allowBatch: false,
          images: [{ mimeType: 'image/jpeg', data: largeBase64 }],
        },
        { jwt, actionHeader: 'bottle_registration' }
      );
      expect(okRes.status).toBe(200);
      const [, upstreamInit] = fetchMock.mock.calls[1]!;
      expect((upstreamInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        TEST_PAID_GEMINI_KEY
      );
      expect(JSON.parse(String(upstreamInit?.body))).toEqual({
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'ラベルを解析' },
              { inlineData: { mimeType: 'image/jpeg', data: largeBase64 } },
            ],
          },
        ],
        tools: [{ googleSearch: {} }],
        generationConfig: { maxOutputTokens: 8192 },
      });
    });

    it('有料 grounding_unavailable 分類（検索なし再送なし）・無料/有料キー両方マスク・有料バースト抑止（無料は非干渉）を満たすこと', async () => {
      const key = await createTempRsaKeyPair('proxy-paid-guards');
      const jwt = await signJwt(key);
      const paidEnv = createValidEnv({
        SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      });

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }))
        .mockResolvedValueOnce(
          createJsonResponse(
            {
              error: {
                status: 'PERMISSION_DENIED',
                message: `Google Search grounding unavailable for ${TEST_PAID_GEMINI_KEY} / ${TEST_GEMINI_KEY}`,
              },
            },
            403
          )
        );
      // 残り 5 回成功 → 7 回目が Isolate バースト制限 429
      for (let i = 0; i < 5; i += 1) {
        fetchMock.mockResolvedValueOnce(
          createJsonResponse({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }],
          })
        );
      }
      // 無料 food_pairing 1 回
      fetchMock.mockResolvedValueOnce(
        createJsonResponse({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'free-ok' }] } }],
        })
      );
      globalThis.fetch = fetchMock;

      // 1 回目: grounding_unavailable（自動再送なし・両キーマスク）
      const groundingRes = await invokePost(
        paidEnv,
        { action: 'reference_price', prompt: '銘柄A' },
        { jwt }
      );
      expect(groundingRes.status).toBe(502);
      const groundingBody = (await groundingRes.json()) as {
        error: { code: string; message: string; retryable: boolean; shouldSuggestFallback: boolean };
      };
      expect(groundingBody.error.code).toBe('grounding_unavailable');
      expect(groundingBody.error.retryable).toBe(false);
      expect(groundingBody.error.shouldSuggestFallback).toBe(true);
      expect(groundingBody.error.message).not.toContain(TEST_PAID_GEMINI_KEY);
      expect(groundingBody.error.message).not.toContain(TEST_GEMINI_KEY);

      // 2〜6 回目: 通過
      for (let i = 0; i < 5; i += 1) {
        const res = await invokePost(
          paidEnv,
          { action: 'reference_price', prompt: `銘柄${i}` },
          { jwt }
        );
        expect(res.status).toBe(200);
      }

      // 7 回目: Isolate バースト抑止 429（上流を呼ばない）
      const burstRes = await invokePost(
        paidEnv,
        { action: 'reference_price', prompt: '銘柄over' },
        { jwt }
      );
      expect(burstRes.status).toBe(429);
      expect(((await burstRes.json()) as { error: { code: string } }).error.code).toBe(
        'quota_exceeded'
      );

      // 無料 food_pairing は有料バースト制限の影響を受けず無料キーで成功
      const freeRes = await invokePost(
        paidEnv,
        { action: 'food_pairing', prompt: '焼き魚' },
        { jwt }
      );
      expect(freeRes.status).toBe(200);
      expect(((await freeRes.json()) as { text: string }).text).toBe('free-ok');
      const lastUpstreamInit = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]?.[1];
      expect((lastUpstreamInit?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        TEST_GEMINI_KEY
      );
      // JWKS 1 + groundingErr 1 + paidOk 5 + freeOk 1 = 8（バースト7回目は上流未呼出）
      expect(fetchMock).toHaveBeenCalledTimes(8);
    });

    it('Origin 不一致（CSRF）・不正 Content-Type・サイズ超過・未許可アクション・空プロンプトを拒否すること', async () => {
      const key = await createTempRsaKeyPair('proxy-validation');
      const jwt = await signJwt(key);
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );
      globalThis.fetch = fetchMock;

      const csrfRes = await invokePost(
        createValidEnv(),
        { action: 'food_pairing', prompt: 'テスト' },
        { jwt, origin: 'https://evil.invalid' }
      );
      expect(csrfRes.status).toBe(403);
      expect(csrfRes.headers.get('Cache-Control')).toBe('no-store');

      const ctRes = await invokePost(
        createValidEnv(),
        { action: 'food_pairing', prompt: 'テスト' },
        { jwt, contentType: 'text/plain' }
      );
      expect(ctRes.status).toBe(400);

      const bigRes = await invokePost(
        createValidEnv(),
        {},
        { jwt, rawBody: JSON.stringify({ action: 'food_pairing', prompt: 'a'.repeat(300_000) }) }
      );
      expect(bigRes.status).toBe(413);

      const unknownActionRes = await invokePost(
        createValidEnv(),
        { action: 'explanation_correction', prompt: 'テスト' },
        { jwt }
      );
      expect(unknownActionRes.status).toBe(400);

      const emptyPromptRes = await invokePost(
        createValidEnv(),
        { action: 'food_pairing', prompt: '   ' },
        { jwt }
      );
      expect(emptyPromptRes.status).toBe(400);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('chunked ストリーム（Content-Length なし・偽装小値）が上限 256 KiB を超えた時点で reader を cancel し 413 を返すこと', async () => {
      const key = await createTempRsaKeyPair('proxy-stream-limit');
      const jwt = await signJwt(key);
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );
      globalThis.fetch = fetchMock;

      for (const contentLength of [undefined, '100']) {
        let pulledChunks = 0;
        let canceled = false;
        const totalChunks = 20; // 20 * 64 KiB = 1.28 MiB
        const chunk = new Uint8Array(64 * 1024).fill(0x61);
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulledChunks >= totalChunks) {
              controller.close();
              return;
            }
            pulledChunks += 1;
            controller.enqueue(chunk);
          },
          cancel() {
            canceled = true;
          },
        });

        const req = createStreamingPostRequest(stream, {
          jwt,
          ...(contentLength !== undefined ? { contentLength } : {}),
        });
        const res = await invokePostWithRequest(createValidEnv(), req);

        expect(res.status).toBe(413);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const body = (await res.json()) as { ok: false; error: { code: string } };
        expect(body.error.code).toBe('payload_too_large');
        expect(canceled).toBe(true);
        // 256 KiB = 4 * 64 KiB のため、5 チャンク目（320 KiB）超過時点で中断（highWaterMark 先読み +1 を許容）
        expect(pulledChunks).toBeLessThanOrEqual(6);
        expect(pulledChunks).toBeLessThan(totalChunks);
      }

      // JWKS 取得の 1 回のみ（上流 Gemini は 0 回）
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('マルチバイト UTF-8 文字がチャンク境界を跨いでも正しく結合・デコードされて処理されること', async () => {
      const key = await createTempRsaKeyPair('proxy-stream-utf8');
      const jwt = await signJwt(key);
      const exactPrompt = '純米大吟醸に合う刺身盛り合わせ';
      const encoded = new TextEncoder().encode(
        JSON.stringify({ action: 'food_pairing', prompt: exactPrompt })
      );
      // 意図的に日本語バイト列の途中で 3 チャンクに分割
      const splitA = encoded.slice(0, 42);
      const splitB = encoded.slice(42, 47);
      const splitC = encoded.slice(47);
      const chunks = [splitA, splitB, splitC];
      let idx = 0;

      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (idx >= chunks.length) {
            controller.close();
            return;
          }
          controller.enqueue(chunks[idx++]!);
        },
      });

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }))
        .mockResolvedValueOnce(
          createJsonResponse({
            candidates: [
              {
                finishReason: 'STOP',
                content: { parts: [{ text: '白身魚の刺身が合います。' }] },
              },
            ],
          })
        );
      globalThis.fetch = fetchMock;

      const req = createStreamingPostRequest(stream, { jwt });
      const res = await invokePostWithRequest(createValidEnv(), req);

      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const [, upstreamInit] = fetchMock.mock.calls[1]!;
      expect(JSON.parse(String(upstreamInit?.body))).toEqual({
        contents: [{ role: 'user', parts: [{ text: exactPrompt }] }],
      });
    });

    it('リクエスト本文が null（空）の場合は 400 / invalid_input / no-store を返すこと', async () => {
      const key = await createTempRsaKeyPair('proxy-empty-body');
      const jwt = await signJwt(key);
      globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({ keys: [key.publicJwk] })
      );

      const req = new Request('https://sake-preview.invalid/api/gemini', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': jwt,
        },
      });
      const res = await invokePostWithRequest(createValidEnv(), req);
      expect(res.status).toBe(400);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = (await res.json()) as { ok: false; error: { code: string } };
      expect(body.error.code).toBe('invalid_input');
    });

    it('上流エラー（429 / 403 / 503 / ブロック / ネットワーク例外）で自動リトライせず API キーを完全マスクすること', async () => {
      const cases: Array<{
        upstream: Response | Error;
        expectedStatus: number;
        expectedCode: string;
        expectedRetryable: boolean;
      }> = [
        {
          upstream: createJsonResponse(
            {
              error: {
                status: 'RESOURCE_EXHAUSTED',
                message: `Quota hit for ${TEST_GEMINI_KEY} and ${SYNTHETIC_GOOGLE_KEY}`,
              },
            },
            429
          ),
          expectedStatus: 429,
          expectedCode: 'quota_exceeded',
          expectedRetryable: false,
        },
        {
          upstream: createJsonResponse(
            {
              error: {
                status: 'PERMISSION_DENIED',
                message: `API key not valid: ${SYNTHETIC_GOOGLE_KEY} ?key=secret999 data:image/jpeg;base64,aGVsbG8=`,
                details: [{ reason: 'API_KEY_INVALID' }],
              },
            },
            403
          ),
          expectedStatus: 502,
          expectedCode: 'invalid_api_key',
          expectedRetryable: false,
        },
        {
          upstream: createJsonResponse(
            { error: { status: 'UNAVAILABLE', message: 'Upstream down' } },
            503
          ),
          expectedStatus: 502,
          expectedCode: 'server_error',
          expectedRetryable: true,
        },
        {
          upstream: createJsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }, 200),
          expectedStatus: 502,
          expectedCode: 'blocked_or_empty',
          expectedRetryable: false,
        },
        {
          upstream: new Error(`fetch failed with ${TEST_GEMINI_KEY}`),
          expectedStatus: 502,
          expectedCode: 'network_error',
          expectedRetryable: true,
        },
      ];

      for (const tc of cases) {
        vi.resetModules();
        const key = await createTempRsaKeyPair('proxy-err');
        const jwt = await signJwt(key);
        const fetchMock = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }));
        if (tc.upstream instanceof Error) {
          fetchMock.mockRejectedValueOnce(tc.upstream);
        } else {
          fetchMock.mockResolvedValueOnce(tc.upstream);
        }
        globalThis.fetch = fetchMock;

        const res = await invokePost(
          createValidEnv(),
          { action: 'food_pairing', prompt: '相談テスト' },
          { jwt }
        );

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(res.status).toBe(tc.expectedStatus);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const body = (await res.json()) as {
          ok: false;
          error: { code: string; message: string; retryable: boolean; shouldSuggestFallback: boolean };
        };
        expect(body.error.code).toBe(tc.expectedCode);
        expect(body.error.retryable).toBe(tc.expectedRetryable);
        expect(body.error.shouldSuggestFallback).toBe(true);
        expect(body.error.message).not.toContain(TEST_GEMINI_KEY);
        expect(body.error.message).not.toContain(SYNTHETIC_GOOGLE_KEY);
        expect(body.error.message).not.toContain('secret999');
        expect(body.error.message).not.toContain('aGVsbG8=');
        if (tc.expectedCode === 'quota_exceeded') {
          expect(body.error.message).toBe(
            'Gemini API の利用上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。'
          );
        }
      }
    });

    it('上流 429（RESOURCE_EXHAUSTED）で長文メッセージ・QuotaFailure・ErrorInfo・RetryInfo・Retry-After を詳細表示しつつ秘密情報を完全マスクすること', async () => {
      const key = await createTempRsaKeyPair('proxy-429-detail');
      const jwt = await signJwt(key);
      const paidEnv = createValidEnv({
        SAKE_GEMINI_PAID_API_KEY: TEST_PAID_GEMINI_KEY,
        SAKE_GEMINI_ENABLE_GROUNDING: 'true',
      });
      const fakeJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDU2In0.c2lnbmF0dXJlMTIzNDU2';
      const longUpstreamMessage =
        'You exceeded your current quota, please check your plan and billing details. ' +
        'For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. ' +
        'To monitor your current usage, head to: https://ai.dev/rate-limit.\n' +
        '* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, ' +
        'limit: 0, model: gemini-helium ' +
        `(consumer project_number:123456789012 projects/my-secret-proj-1 ` +
        `project_id:my-secret-proj-2 project:my-secret-proj-3 project="my-secret-proj-4" ` +
        `owner@example.invalid ${TEST_PAID_GEMINI_KEY} ${TEST_GEMINI_KEY} ${SYNTHETIC_GOOGLE_KEY} ` +
        `?api_key=leakQuery99 Authorization: Bearer ya29.secretToken999 ` +
        `x-goog-api-key: rawHeaderSecret ${fakeJwt} data:image/jpeg;base64,aGVsbG8=)`;

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(createJsonResponse({ keys: [key.publicJwk] }))
        // 1. JSON 429（長文 + QuotaFailure + ErrorInfo + RetryInfo）
        .mockResolvedValueOnce(
          createJsonResponse(
            {
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: longUpstreamMessage,
                details: [
                  {
                    '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                    violations: [
                      {
                        subject: 'project_number:999888777666',
                        quotaMetric:
                          'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                        quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
                        quotaValue: '0',
                        quotaDimensions: {
                          location: 'global',
                          model: 'gemini-helium',
                        },
                      },
                    ],
                  },
                  {
                    '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
                    reason: 'RATE_LIMIT_EXCEEDED',
                  },
                  {
                    '@type': 'type.googleapis.com/google.rpc.RetryInfo',
                    retryDelay: '54s',
                  },
                ],
              },
            },
            429
          )
        )
        // 2. 非 JSON プレーンテキスト 429 + Retry-After ヘッダー
        .mockResolvedValueOnce(
          new Response(`Too Many Requests for ${TEST_PAID_GEMINI_KEY}`, {
            status: 429,
            headers: {
              'Content-Type': 'text/plain',
              'Retry-After': '30',
            },
          })
        )
        // 3. HTML 429 は生 HTML を出さず HTTP 429 のみ詳細に含める
        .mockResolvedValueOnce(
          new Response('<!doctype html><html><body>Too Many Requests</body></html>', {
            status: 429,
            headers: { 'Content-Type': 'text/html' },
          })
        );
      globalThis.fetch = fetchMock;

      // ケース 1: 構造化詳細 + 長文メッセージ（240 文字超でも原因のメトリクス・limit が切れない）
      const resJson = await invokePost(
        paidEnv,
        { action: 'reference_price', prompt: '銘酒 720ml' },
        { jwt }
      );
      expect(resJson.status).toBe(429);
      expect(resJson.headers.get('Cache-Control')).toBe('no-store');
      const bodyJson = (await resJson.json()) as {
        ok: false;
        error: { code: string; message: string; retryable: boolean; shouldSuggestFallback: boolean };
      };
      expect(bodyJson.error.code).toBe('quota_exceeded');
      expect(bodyJson.error.retryable).toBe(false);
      expect(bodyJson.error.shouldSuggestFallback).toBe(true);
      expect(bodyJson.error.message).toContain('詳細:');
      expect(bodyJson.error.message).toContain('status=RESOURCE_EXHAUSTED');
      expect(bodyJson.error.message).toContain('reason=RATE_LIMIT_EXCEEDED');
      expect(bodyJson.error.message).toContain(
        'generativelanguage.googleapis.com/generate_content_free_tier_requests'
      );
      expect(bodyJson.error.message).toContain(
        'id=GenerateRequestsPerDayPerProjectPerModel-FreeTier'
      );
      expect(bodyJson.error.message).toContain('limit=0');
      expect(bodyJson.error.message).toContain('model=gemini-helium');
      expect(bodyJson.error.message).toContain('retryAfter=54s');
      // 秘密情報・個人識別情報は一切含まれないこと
      for (const secret of [
        TEST_PAID_GEMINI_KEY,
        TEST_GEMINI_KEY,
        SYNTHETIC_GOOGLE_KEY,
        'leakQuery99',
        'ya29.secretToken999',
        'rawHeaderSecret',
        fakeJwt,
        'aGVsbG8=',
        'owner@example.invalid',
        '123456789012',
        '999888777666',
        'my-secret-proj-1',
        'my-secret-proj-2',
        'my-secret-proj-3',
        'my-secret-proj-4',
      ]) {
        expect(bodyJson.error.message).not.toContain(secret);
      }

      // ケース 2: 非 JSON プレーンテキスト 429
      const resText = await invokePost(
        paidEnv,
        { action: 'reference_price', prompt: '銘酒 720ml' },
        { jwt }
      );
      expect(resText.status).toBe(429);
      const bodyText = (await resText.json()) as { ok: false; error: { message: string } };
      expect(bodyText.error.message).toContain('HTTP 429');
      expect(bodyText.error.message).toContain('retryAfter=30');
      expect(bodyText.error.message).toContain('Too Many Requests');
      expect(bodyText.error.message).not.toContain(TEST_PAID_GEMINI_KEY);

      // ケース 3: HTML 429（生 HTML を露出しない）
      const resHtml = await invokePost(
        paidEnv,
        { action: 'reference_price', prompt: '銘酒 720ml' },
        { jwt }
      );
      expect(resHtml.status).toBe(429);
      const bodyHtml = (await resHtml.json()) as { ok: false; error: { message: string } };
      expect(bodyHtml.error.message).toContain('HTTP 429');
      expect(bodyHtml.error.message).not.toContain('<html');
      expect(bodyHtml.error.message).not.toContain('<body');
    });

    it('未対応 HTTP メソッドは 405 / Allow: GET, POST / no-store を返すこと', async () => {
      const mod = await import('../functions/api/gemini');
      const dummyCtx = {
        request: new Request('https://sake-preview.invalid/api/gemini', { method: 'PUT' }),
        functionPath: '/api/gemini',
        waitUntil: () => undefined,
        next: async () => new Response('unused', { status: 404 }),
        env: createValidEnv(),
        params: {},
        data: {},
      };
      for (const handler of [
        mod.onRequestPut,
        mod.onRequestDelete,
        mod.onRequestPatch,
        mod.onRequestHead,
        mod.onRequestOptions,
      ]) {
        const res = await handler(dummyCtx);
        expect(res.status).toBe(405);
        expect(res.headers.get('Allow')).toBe('GET, POST');
        expect(res.headers.get('Cache-Control')).toBe('no-store');
      }
    });
  });
});

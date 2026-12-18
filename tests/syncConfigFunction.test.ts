import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TEST_TEAM_DOMAIN = 'mock-team.cloudflareaccess.invalid';
const TEST_AUD = 'mock-aud-tag-0001';
const TEST_GAS_URL = 'https://mock-gas.invalid/exec';
const TEST_PASSPHRASE = 'mock-passphrase-for-unit-test';

interface MockEnv {
  SAKE_GAS_URL?: string;
  SAKE_GAS_PASSPHRASE?: string;
  SAKE_ACCESS_TEAM_DOMAIN?: string;
  SAKE_ACCESS_AUD?: string;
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

  const exported = (await webcrypto.subtle.exportKey('jwk', keyPair.publicKey)) as webcrypto.JsonWebKey;
  return {
    kid,
    privateKey: keyPair.privateKey,
    publicJwk: {
      ...exported,
      kid,
      alg: 'RS256',
      use: 'sig',
    },
  };
}

async function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: webcrypto.CryptoKey
): Promise<string> {
  const headerPart = jsonToBase64Url(header);
  const payloadPart = jsonToBase64Url(payload);
  const signingInput = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const signature = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, signingInput);
  return `${headerPart}.${payloadPart}.${toBase64Url(new Uint8Array(signature))}`;
}

async function invokeSyncConfig(
  headers: Record<string, string>,
  env: MockEnv
): Promise<Response> {
  const { onRequestGet } = await import('../functions/api/sync-config');
  const request = new Request('https://sake-preview.invalid/api/sync-config', {
    method: 'GET',
    headers,
  });

  return onRequestGet({
    request,
    functionPath: '/api/sync-config',
    waitUntil: () => {},
    next: async () => new Response('Not found', { status: 404 }),
    env,
    params: {},
    data: {},
  });
}

function buildValidEnv(overrides: Partial<MockEnv> = {}): MockEnv {
  return {
    SAKE_GAS_URL: TEST_GAS_URL,
    SAKE_GAS_PASSPHRASE: TEST_PASSPHRASE,
    SAKE_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    SAKE_ACCESS_AUD: TEST_AUD,
    ...overrides,
  };
}

function buildValidPayload(nowSec: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: `https://${TEST_TEAM_DOMAIN}`,
    aud: [TEST_AUD],
    exp: nowSec + 300,
    nbf: nowSec - 60,
    sub: 'mock-user-id',
    ...overrides,
  };
}

describe('functions/api/sync-config Access JWT 検証', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('必須環境変数が1つでも欠損または空白のみの場合は fail-closed (500 / no-store) を返し JWKS を取得しないこと', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const requiredKeys: Array<keyof MockEnv> = [
      'SAKE_GAS_URL',
      'SAKE_GAS_PASSPHRASE',
      'SAKE_ACCESS_TEAM_DOMAIN',
      'SAKE_ACCESS_AUD',
    ];

    for (const key of requiredKeys) {
      const res = await invokeSyncConfig(
        { 'Cf-Access-Jwt-Assertion': 'a.b.c' },
        buildValidEnv({ [key]: '   ' })
      );
      expect(res.status).toBe(500);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('Content-Type')).toBe('application/json');
      const body = (await res.json()) as { ok: boolean; gasUrl?: string; passphrase?: string };
      expect(body.ok).toBe(false);
      expect(body.gasUrl).toBeUndefined();
      expect(body.passphrase).toBeUndefined();
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Cf-Access-Jwt-Assertion ヘッダ欠損時は 403 / no-store を返すこと', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await invokeSyncConfig({}, buildValidEnv());
    expect(res.status).toBe(403);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { ok: boolean };
    expect(body.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('有効な RS256 署名とクレームの JWT で 200 / no-store と設定値を返すこと', async () => {
    const key = await createTempRsaKeyPair('kid-valid-1');
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(`https://${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`);
      return new Response(JSON.stringify({ keys: [key.publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = await signJwt(
      { alg: 'RS256', kid: key.kid, typ: 'JWT' },
      buildValidPayload(nowSec),
      key.privateKey
    );

    const res = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': jwt }, buildValidEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Type')).toBe('application/json');
    const body = (await res.json()) as { ok: boolean; gasUrl: string; passphrase: string };
    expect(body).toEqual({
      ok: true,
      gasUrl: TEST_GAS_URL,
      passphrase: TEST_PASSPHRASE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('チームドメインの URL 形式・末尾スラッシュ・前後空白および文字列 aud を正しく正規化・検証すること', async () => {
    const key = await createTempRsaKeyPair('kid-domain-norm');
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(`https://${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`);
      return new Response(JSON.stringify({ keys: [key.publicJwk] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = await signJwt(
      { alg: 'RS256', kid: key.kid },
      buildValidPayload(nowSec, { aud: TEST_AUD }),
      key.privateKey
    );

    for (const domainVariant of [
      TEST_TEAM_DOMAIN,
      `https://${TEST_TEAM_DOMAIN}/`,
      `http://${TEST_TEAM_DOMAIN}/`,
      `  https://${TEST_TEAM_DOMAIN}/  `,
    ]) {
      const res = await invokeSyncConfig(
        { 'Cf-Access-Jwt-Assertion': jwt },
        buildValidEnv({ SAKE_ACCESS_TEAM_DOMAIN: domainVariant })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('JWT 形式不正・alg 不一致・kid 欠損時は 403 / no-store で拒否すること', async () => {
    const key = await createTempRsaKeyPair('kid-header-check');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const nowSec = Math.floor(Date.now() / 1000);
    const algNoneJwt = await signJwt(
      { alg: 'none', kid: key.kid },
      buildValidPayload(nowSec),
      key.privateKey
    );
    const missingKidJwt = await signJwt(
      { alg: 'RS256' },
      buildValidPayload(nowSec),
      key.privateKey
    );

    const invalidTokens = [
      'only-two.parts',
      'not-base64-json.e30.sig',
      `${jsonToBase64Url({ alg: 'RS256', kid: key.kid })}.not-json.sig`,
      algNoneJwt,
      missingKidJwt,
    ];

    for (const token of invalidTokens) {
      const res = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': token }, buildValidEnv());
      expect(res.status).toBe(403);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exp 期限切れ・nbf 未来・iss 不一致・aud 不一致の JWT を 403 / no-store で拒否すること', async () => {
    const key = await createTempRsaKeyPair('kid-claims-check');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const nowSec = Math.floor(Date.now() / 1000);
    const invalidPayloads: Array<Record<string, unknown>> = [
      buildValidPayload(nowSec, { exp: nowSec - 10 }),
      buildValidPayload(nowSec, { exp: undefined }),
      buildValidPayload(nowSec, { nbf: nowSec + 120 }),
      buildValidPayload(nowSec, { iss: 'https://other-team.cloudflareaccess.invalid' }),
      buildValidPayload(nowSec, { aud: 'wrong-aud' }),
      buildValidPayload(nowSec, { aud: ['wrong-aud-1', 'wrong-aud-2'] }),
    ];

    for (const payload of invalidPayloads) {
      const jwt = await signJwt({ alg: 'RS256', kid: key.kid }, payload, key.privateKey);
      const res = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': jwt }, buildValidEnv());
      expect(res.status).toBe(403);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('別鍵での偽造署名およびペイロード改ざんを実署名検証で 403 / no-store 拒否すること', async () => {
    const trustedKey = await createTempRsaKeyPair('kid-trusted');
    const attackerKey = await createTempRsaKeyPair('kid-trusted');

    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ keys: [trustedKey.publicJwk] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const nowSec = Math.floor(Date.now() / 1000);
    const forgedJwt = await signJwt(
      { alg: 'RS256', kid: trustedKey.kid },
      buildValidPayload(nowSec),
      attackerKey.privateKey
    );

    const validJwt = await signJwt(
      { alg: 'RS256', kid: trustedKey.kid },
      buildValidPayload(nowSec),
      trustedKey.privateKey
    );
    const [hdr, , sig] = validJwt.split('.');
    const tamperedPayload = jsonToBase64Url(buildValidPayload(nowSec, { sub: 'tampered-user' }));
    const tamperedJwt = `${hdr}.${tamperedPayload}.${sig}`;

    for (const badJwt of [forgedJwt, tamperedJwt]) {
      const res = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': badJwt }, buildValidEnv());
      expect(res.status).toBe(403);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = (await res.json()) as { ok: boolean; gasUrl?: string };
      expect(body.ok).toBe(false);
      expect(body.gasUrl).toBeUndefined();
    }
  });

  it('JWKS キャッシュ再利用と未知 kid 時の 1 回強制再取得（鍵ローテーション）が正しく動くこと', async () => {
    const oldKey = await createTempRsaKeyPair('kid-old');
    const rotatedKey = await createTempRsaKeyPair('kid-rotated');
    let jwksCallCount = 0;

    const fetchMock = vi.fn(async () => {
      jwksCallCount += 1;
      const keys = jwksCallCount === 1 ? [oldKey.publicJwk] : [oldKey.publicJwk, rotatedKey.publicJwk];
      return new Response(JSON.stringify({ keys }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const nowSec = Math.floor(Date.now() / 1000);
    const oldJwt = await signJwt(
      { alg: 'RS256', kid: oldKey.kid },
      buildValidPayload(nowSec),
      oldKey.privateKey
    );

    // 1回目: JWKS 取得 (1)
    const res1 = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': oldJwt }, buildValidEnv());
    expect(res1.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2回目: 同じ kid なのでキャッシュを利用し fetch しない
    const res2 = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': oldJwt }, buildValidEnv());
    expect(res2.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3回目: ローテーションされた未知 kid の場合は 1 回強制再取得して成功
    const rotatedJwt = await signJwt(
      { alg: 'RS256', kid: rotatedKey.kid },
      buildValidPayload(nowSec),
      rotatedKey.privateKey
    );
    const res3 = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': rotatedJwt }, buildValidEnv());
    expect(res3.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 4回目: 再取得後も存在しない kid は 1 回再取得後に 403
    const unknownJwt = await signJwt(
      { alg: 'RS256', kid: 'kid-does-not-exist' },
      buildValidPayload(nowSec),
      rotatedKey.privateKey
    );
    const res4 = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': unknownJwt }, buildValidEnv());
    expect(res4.status).toBe(403);
    expect(res4.headers.get('Cache-Control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('JWKS 取得が HTTP エラーまたは不正構造の場合は 500 / no-store で fail-closed になること', async () => {
    const key = await createTempRsaKeyPair('kid-jwks-err');
    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = await signJwt(
      { alg: 'RS256', kid: key.kid },
      buildValidPayload(nowSec),
      key.privateKey
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Bad Gateway', { status: 502 }))
    );
    const resHttpErr = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': jwt }, buildValidEnv());
    expect(resHttpErr.status).toBe(500);
    expect(resHttpErr.headers.get('Cache-Control')).toBe('no-store');

    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ keys: 'not-an-array' }), { status: 200 }))
    );
    const resStructErr = await invokeSyncConfig({ 'Cf-Access-Jwt-Assertion': jwt }, buildValidEnv());
    expect(resStructErr.status).toBe(500);
    expect(resStructErr.headers.get('Cache-Control')).toBe('no-store');
  });
});

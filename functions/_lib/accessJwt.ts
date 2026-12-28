/**
 * Cloudflare Pages Functions 共通: Cloudflare Access JWT 検証・no-store 応答ヘルパー
 *
 * アンダースコア始まりディレクトリ（functions/_lib/）のため HTTP ルートとしては公開されない。
 * /api/sync-config および /api/gemini の両エンドポイントで認証境界を単一正本化する。
 */

export interface AccessAuthEnv {
  SAKE_ACCESS_TEAM_DOMAIN?: string;
  SAKE_ACCESS_AUD?: string;
}

export interface EventContext<E, P extends string, D> {
  request: Request;
  functionPath: string;
  waitUntil: (promise: Promise<unknown>) => void;
  next: (input?: Request | string, init?: RequestInit) => Promise<Response>;
  env: E;
  params: Record<P, string | string[]>;
  data: D;
}

export type PagesFunction<
  E = AccessAuthEnv,
  P extends string = string,
  D extends Record<string, unknown> = Record<string, unknown>,
> = (context: EventContext<E, P, D>) => Response | Promise<Response>;

interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface JwtPayload {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  sub?: string;
  email?: string;
}

interface JwksKey extends JsonWebKey {
  kid?: string;
}

interface JwksResponse {
  keys: JwksKey[];
}

/** メモリ内 JWKS キャッシュ（同一コンテナでの再利用） */
let cachedJwks: { keys: JwksKey[]; fetchedAt: number; certsUrl: string } | null = null;
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1時間

/**
 * 全認証付き API 応答に Content-Type: application/json と Cache-Control: no-store を強制する
 */
export function jsonNoStoreResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(u8.byteLength);
  new Uint8Array(buf).set(u8);
  return buf;
}

function base64UrlDecode(str: string): Uint8Array {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlDecodeJson<T>(str: string): T {
  const bytes = base64UrlDecode(str);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

export function normalizeTeamDomain(domainInput: string): {
  certsUrl: string;
  expectedIssuer: string;
} {
  let host = domainInput.trim();
  if (host.startsWith('https://')) {
    host = host.slice('https://'.length);
  }
  if (host.startsWith('http://')) {
    host = host.slice('http://'.length);
  }
  if (host.endsWith('/')) {
    host = host.slice(0, -1);
  }
  if (!host.includes('.')) {
    host = `${host}.cloudflareaccess.com`;
  }
  return {
    certsUrl: `https://${host}/cdn-cgi/access/certs`,
    expectedIssuer: `https://${host}`,
  };
}

export async function getAccessJwks(
  certsUrl: string,
  forceRefresh = false
): Promise<JwksKey[]> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedJwks &&
    cachedJwks.certsUrl === certsUrl &&
    now - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS
  ) {
    return cachedJwks.keys;
  }

  const res = await fetch(certsUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch JWKS from ${certsUrl} (status: ${res.status})`);
  }

  const data = (await res.json()) as JwksResponse;
  if (!data || !Array.isArray(data.keys)) {
    throw new Error(`Invalid JWKS response structure from ${certsUrl}`);
  }

  cachedJwks = {
    keys: data.keys,
    fetchedAt: now,
    certsUrl,
  };

  return data.keys;
}

/**
 * Cloudflare Access JWT (Cf-Access-Jwt-Assertion) の完全検証（RS256・exp/nbf/iss/aud・署名）
 */
export async function verifyCloudflareAccessJwt(
  jwt: string,
  teamDomain: string,
  expectedAud: string
): Promise<{ ok: boolean; reason?: string }> {
  const parts = jwt.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'JWT does not have 3 parts' };
  }

  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

  let header: JwtHeader;
  try {
    header = base64UrlDecodeJson<JwtHeader>(headerB64);
  } catch {
    return { ok: false, reason: 'Invalid JWT header JSON' };
  }

  if (header.alg !== 'RS256') {
    return { ok: false, reason: `Unsupported JWT alg: ${header.alg} (expected RS256)` };
  }
  if (!header.kid) {
    return { ok: false, reason: 'Missing JWT header kid' };
  }

  let payload: JwtPayload;
  try {
    payload = base64UrlDecodeJson<JwtPayload>(payloadB64);
  } catch {
    return { ok: false, reason: 'Invalid JWT payload JSON' };
  }

  const nowSec = Math.floor(Date.now() / 1000);

  if (typeof payload.exp !== 'number' || payload.exp < nowSec) {
    return { ok: false, reason: 'JWT is expired' };
  }

  if (typeof payload.nbf === 'number' && payload.nbf > nowSec) {
    return { ok: false, reason: 'JWT not yet active' };
  }

  const { certsUrl, expectedIssuer } = normalizeTeamDomain(teamDomain);

  if (payload.iss !== expectedIssuer) {
    return {
      ok: false,
      reason: `Issuer mismatch (expected: ${expectedIssuer}, actual: ${payload.iss})`,
    };
  }

  const audMatches = Array.isArray(payload.aud)
    ? payload.aud.includes(expectedAud)
    : payload.aud === expectedAud;

  if (!audMatches) {
    return { ok: false, reason: 'Audience mismatch' };
  }

  let keys = await getAccessJwks(certsUrl);
  let matchingKey = keys.find((k) => k.kid === header.kid);

  if (!matchingKey) {
    keys = await getAccessJwks(certsUrl, true);
    matchingKey = keys.find((k) => k.kid === header.kid);
  }

  if (!matchingKey) {
    return { ok: false, reason: `No matching public key found for kid: ${header.kid}` };
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      matchingKey,
      {
        name: 'RSASSA-PKCS1-v1_5',
        hash: 'SHA-256',
      },
      false,
      ['verify']
    );

    const dataToVerify = toArrayBuffer(new TextEncoder().encode(`${headerB64}.${payloadB64}`));
    const signatureBuffer = toArrayBuffer(base64UrlDecode(signatureB64));

    const isValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      signatureBuffer,
      dataToVerify
    );

    if (!isValid) {
      return { ok: false, reason: 'Signature verification failed' };
    }
  } catch (err) {
    return {
      ok: false,
      reason: `Crypto error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return { ok: true };
}

/**
 * リクエストに対する Cloudflare Access JWT fail-closed 認証
 */
export async function authenticateAccessRequest(
  request: Request,
  env: AccessAuthEnv,
  logPrefix: string
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const teamDomain = env.SAKE_ACCESS_TEAM_DOMAIN ? env.SAKE_ACCESS_TEAM_DOMAIN.trim() : '';
  const expectedAud = env.SAKE_ACCESS_AUD ? env.SAKE_ACCESS_AUD.trim() : '';

  if (!teamDomain || !expectedAud) {
    console.error(`${logPrefix} Missing required environment variables`);
    return {
      ok: false,
      response: jsonNoStoreResponse({ ok: false, error: 'Server configuration error' }, 500),
    };
  }

  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt) {
    return {
      ok: false,
      response: jsonNoStoreResponse(
        { ok: false, error: 'Forbidden: Missing Cf-Access-Jwt-Assertion header' },
        403
      ),
    };
  }

  try {
    const result = await verifyCloudflareAccessJwt(jwt, teamDomain, expectedAud);
    if (!result.ok) {
      console.warn(`${logPrefix} JWT verification failed:`, result.reason || 'unauthorized');
      return {
        ok: false,
        response: jsonNoStoreResponse(
          { ok: false, error: 'Forbidden: JWT verification failed' },
          403
        ),
      };
    }
  } catch (err) {
    console.error(`${logPrefix} Token verification error:`, err);
    return {
      ok: false,
      response: jsonNoStoreResponse(
        { ok: false, error: 'Internal Server Error during token verification' },
        500
      ),
    };
  }

  return { ok: true };
}

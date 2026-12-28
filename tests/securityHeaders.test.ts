import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePagesHeaders, verifySecurityHeadersContent } from '../scripts/verify-data';

describe('Cloudflare Pages _headers セキュリティ・キャッシュヘッダ検証', () => {
  const headersPath = path.resolve(process.cwd(), 'public/_headers');

  it('public/_headers が必須のセキュリティヘッダおよびキャッシュディレクティブを満たすこと', () => {
    const content = fs.readFileSync(headersPath, 'utf8');
    expect(() => verifySecurityHeadersContent(content, 'public/_headers')).not.toThrow();

    const parsed = parsePagesHeaders(content);
    expect(parsed.get('/*')?.get('x-frame-options')).toBe('DENY');
    expect(parsed.get('/api/sync-config')?.get('cache-control')).toBe('no-store');
    expect(parsed.get('/api/gemini')?.get('cache-control')).toBe('no-store');
  });

  it('グローバル必須ヘッダ（nosniff / X-Frame-Options / Referrer-Policy / Permissions-Policy）の欠落や改変を検出すること', () => {
    const base = fs.readFileSync(headersPath, 'utf8');

    expect(() =>
      verifySecurityHeadersContent(base.replace('X-Frame-Options: DENY', 'X-Frame-Options: SAMEORIGIN'))
    ).toThrow(/x-frame-options/);

    expect(() =>
      verifySecurityHeadersContent(base.replace('X-Content-Type-Options: nosniff', ''))
    ).toThrow(/x-content-type-options/);

    expect(() =>
      verifySecurityHeadersContent(
        base.replace('Permissions-Policy: camera=(), microphone=(), geolocation=()', '')
      )
    ).toThrow(/permissions-policy/);
  });

  it('/api/sync-config および /api/gemini の no-store 欠落・/sw.js 等の no-cache 欠落を検出すること', () => {
    const base = fs.readFileSync(headersPath, 'utf8');

    expect(() =>
      verifySecurityHeadersContent(
        base.replace('/api/sync-config\n  Cache-Control: no-store', '/api/sync-config\n  Cache-Control: no-cache')
      )
    ).toThrow(/no-store/);

    expect(() =>
      verifySecurityHeadersContent(
        base.replace('/api/gemini\n  Cache-Control: no-store', '/api/gemini\n  Cache-Control: no-cache')
      )
    ).toThrow(/\/api\/gemini/);

    expect(() =>
      verifySecurityHeadersContent(base.replace('/sw.js\n  Cache-Control: no-cache', '/sw.js\n  Cache-Control: max-age=3600'))
    ).toThrow(/no-cache/);
  });

  it('ルート指定なしの孤立ヘッダ行を構文エラーとして拒否すること', () => {
    expect(() => parsePagesHeaders('  X-Frame-Options: DENY\n')).toThrow(/ルート指定の前/);
  });
});

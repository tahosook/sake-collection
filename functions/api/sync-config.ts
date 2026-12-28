/**
 * Cloudflare Pages Function: GET /api/sync-config
 *
 * 設計: docs/archive/step3-4-design.md §4(2) / docs/gemini-proxy-design.md §3
 * - Access JWT 検証・no-store 応答生成は functions/_lib/accessJwt.ts の共通ヘルパーへ委譲
 * - 外部仕様（URL・応答 JSON・403/500 fail-closed・Cache-Control: no-store）を完全維持
 */

import {
  AccessAuthEnv,
  PagesFunction,
  authenticateAccessRequest,
  jsonNoStoreResponse,
} from '../_lib/accessJwt';

interface Env extends AccessAuthEnv {
  SAKE_GAS_URL?: string;
  SAKE_GAS_PASSPHRASE?: string;
}

export type { PagesFunction };

/**
 * GET ハンドラー
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  // 1. Pages Secrets の完全性検証 (fail-closed: 未設定時は設定を一切返さない)
  const teamDomain = env.SAKE_ACCESS_TEAM_DOMAIN ? env.SAKE_ACCESS_TEAM_DOMAIN.trim() : '';
  const expectedAud = env.SAKE_ACCESS_AUD ? env.SAKE_ACCESS_AUD.trim() : '';
  const gasUrl = env.SAKE_GAS_URL ? env.SAKE_GAS_URL.trim() : '';
  const passphrase = env.SAKE_GAS_PASSPHRASE ? env.SAKE_GAS_PASSPHRASE.trim() : '';

  if (!teamDomain || !expectedAud || !gasUrl || !passphrase) {
    console.error('[sync-config] Missing required environment variables');
    return jsonNoStoreResponse(
      {
        ok: false,
        error: 'Server configuration error',
      },
      500
    );
  }

  // 2. Cloudflare Access JWT の完全検証 (共通 fail-closed ヘルパー)
  const auth = await authenticateAccessRequest(request, env, '[sync-config]');
  if (!auth.ok) {
    return auth.response;
  }

  // 3. 検証成功時のみ同期設定を返却 (no-store 強制)
  return jsonNoStoreResponse(
    {
      ok: true,
      gasUrl,
      passphrase,
    },
    200
  );
};

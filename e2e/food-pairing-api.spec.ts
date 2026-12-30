import { test, expect } from '@playwright/test';
import { LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY } from '../src/storage/geminiSettingsStorage';
import { installStrictNetworkGuard } from './helpers/testEnv';

const LEGACY_DUMMY_KEY = 'test-e2e-legacy-gemini-key-0001';

test.describe('食事相談 /api/gemini プロキシ移行・BYOK 廃止 E2E', () => {
  test('旧キー自動削除・503 未設定フォールバック・200 相談成功・外部直通信ゼロ・429 フォールバック・バックアップ非混入を満たすこと', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const capturedProxyRequests: Array<{
      method: string;
      url: string;
      apiKeyHeader: string | undefined;
      bodyText: string;
    }> = [];
    let proxyMode: 'unconfigured' | 'ok' | 'quota_429' = 'unconfigured';

    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(
      ({ legacyKey, apiKey }) => {
        localStorage.setItem(
          legacyKey,
          JSON.stringify({
            schemaVersion: 1,
            apiKey,
            preferredMode: 'api',
            updatedAt: '2026-12-28T09:00:00.000Z',
          })
        );
      },
      { legacyKey: LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY, apiKey: LEGACY_DUMMY_KEY }
    );

    await installStrictNetworkGuard(page, blockedUrls, {
      geminiProxyHandler: async (route) => {
        const req = route.request();
        const url = req.url();
        const method = req.method();
        const headers = req.headers();
        const bodyText = req.postData() ?? '';
        capturedProxyRequests.push({
          method,
          url,
          apiKeyHeader: headers['x-goog-api-key'],
          bodyText,
        });

        expect(headers['x-goog-api-key']).toBeUndefined();

        if (method === 'GET') {
          if (proxyMode === 'unconfigured') {
            await route.fulfill({
              status: 503,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: false,
                available: false,
                code: 'proxy_unconfigured',
                error: 'Gemini API proxy is not configured on this environment',
              }),
            });
            return;
          }

          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({
              ok: true,
              available: true,
              modelId: 'gemini-helium',
              enabledActions: ['food_pairing'],
            }),
          });
          return;
        }

        if (method === 'POST') {
          if (proxyMode === 'quota_429') {
            await route.fulfill({
              status: 429,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: false,
                error: {
                  code: 'quota_exceeded',
                  message:
                    'Gemini API の無料枠またはリクエスト上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。',
                  httpStatus: 429,
                  retryable: false,
                  shouldSuggestFallback: true,
                },
              }),
            });
            return;
          }

          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({
              ok: true,
              text: [
                '## おすすめ提案',
                '',
                '1. **非公開テスト用純米吟醸**（開封済み）',
                '- 焼いた香ばしさにキレが合います。<script>window.__xss=1</script>',
              ].join('\n'),
              modelId: 'gemini-helium',
              finishReason: 'STOP',
              truncated: false,
            }),
          });
          return;
        }

        await route.abort('blockedbyclient');
      },
    });

    await test.step('1. 起動時に旧 BYOK localStorage キーが自動削除され、非公開情報入りボトルを登録できること', async () => {
      await page.goto('/');
      const legacyVal = await page.evaluate(
        (key) => localStorage.getItem(key),
        LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY
      );
      expect(legacyVal).toBeNull();

      await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('非公開テスト用純米吟醸');
      await createModal.getByPlaceholder('例: 3500').fill('9876');
      await createModal.getByPlaceholder('例: 地元の酒販店、やまや').fill('秘密テスト酒販');
      await createModal
        .getByPlaceholder('味わいや飲んだ際の感想、合わせたい料理など')
        .fill('秘密テスト感想メモ');
      await createModal.getByRole('button', { name: '登録する' }).click();
      await expect(createModal).toBeHidden();

      const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
      await expect(detailDialog).toBeVisible();
      await detailDialog.getByRole('button', { name: '閉じる', exact: true }).first().click();
      await expect(detailDialog).toBeHidden();
    });

    await test.step('2. Preview 相当（503 proxy_unconfigured）ではコピー方式が既定となり、API キー入力 UI が存在しないこと', async () => {
      proxyMode = 'unconfigured';
      await page.getByRole('button', { name: '食事に合う酒を相談' }).click();
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await expect(pairingModal).toBeVisible();

      await expect(
        pairingModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await pairingModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();
      await expect(pairingModal.getByText(/プロキシが未設定/)).toBeVisible();
      await expect(pairingModal.getByPlaceholder(/API キー/)).toHaveCount(0);
      await pairingModal.getByRole('button', { name: '閉じる', exact: true }).first().click();
      await expect(pairingModal).toBeHidden();
    });

    await test.step('3. データ管理タブは連携ステータスカード（キー入力欄なし）で接続状態を確認できること', async () => {
      proxyMode = 'ok';
      await page
        .getByRole('navigation', { name: '主要ナビゲーション' })
        .getByRole('button', { name: 'データ管理' })
        .click();

      await expect(page.getByText('Gemini API 連携ステータス')).toBeVisible();
      await expect(page.getByPlaceholder(/API キー/)).toHaveCount(0);
      await expect(page.locator('#data-mgmt-gemini-api-key-input')).toHaveCount(0);

      await page.getByRole('button', { name: '接続状態を確認' }).click();
      await expect(page.getByText(/接続確認に成功しました.*food_pairing/)).toBeVisible();
      await expect(page.getByText('無料枠（食事相談）', { exact: true })).toBeVisible();
      await expect(page.getByText('有料枠・Web 検索', { exact: true })).toBeVisible();

      await page
        .getByRole('navigation', { name: '主要ナビゲーション' })
        .getByRole('button', { name: '家にある酒' })
        .click();
    });

    await test.step('4. プロキシ利用可能時は API 方式が既定となり、相談成功・非公開情報除外・XSS 非解釈を満たすこと', async () => {
      proxyMode = 'ok';
      await page.getByRole('button', { name: '食事に合う酒を相談' }).click();
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await expect(pairingModal).toBeVisible();

      await expect(
        pairingModal.getByRole('tab', { name: 'アプリ内で相談（API）' })
      ).toHaveAttribute('aria-selected', 'true');

      await pairingModal.locator('#pairing-meal-input').fill('焼き鳥（塩）、枝豆');
      await pairingModal.getByRole('button', { name: 'Gemini に相談する' }).click();

      const resultArea = pairingModal.getByLabel('Gemini 提案結果');
      await expect(resultArea).toBeVisible();
      await expect(resultArea.getByText('おすすめ提案')).toBeVisible();
      await expect(resultArea.getByText('非公開テスト用純米吟醸')).toBeVisible();
      await expect(resultArea.getByText('<script>window.__xss=1</script>')).toBeVisible();

      const xssFlag = await page.evaluate(
        () => (window as unknown as { __xss?: number }).__xss
      );
      expect(xssFlag).toBeUndefined();

      const generateReq = capturedProxyRequests.find((r) => r.method === 'POST');
      expect(generateReq).toBeDefined();
      expect(generateReq?.apiKeyHeader).toBeUndefined();
      const parsedBody = JSON.parse(generateReq?.bodyText ?? '{}') as {
        action?: string;
        prompt?: string;
      };
      expect(parsedBody.action).toBe('food_pairing');
      expect(parsedBody.prompt).toContain('焼き鳥（塩）、枝豆');
      expect(parsedBody.prompt).toContain('非公開テスト用純米吟醸');
      expect(parsedBody.prompt).not.toContain('9876');
      expect(parsedBody.prompt).not.toContain('秘密テスト酒販');
      expect(parsedBody.prompt).not.toContain('秘密テスト感想メモ');
      expect(parsedBody.prompt).not.toContain(LEGACY_DUMMY_KEY);
    });

    await test.step('5. HTTP 429 時は入力を保持し、1 タップでプロンプトコピー＋コピー方式へ切替できること', async () => {
      proxyMode = 'quota_429';
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await pairingModal.locator('#pairing-meal-input').fill('カツオのたたき、冷奴');
      await pairingModal.locator('#pairing-additional-note').fill('さっぱり合わせたい');
      await pairingModal.getByRole('button', { name: 'Gemini に相談する' }).click();

      const alertBox = pairingModal.getByRole('alert');
      await expect(alertBox).toBeVisible();
      await expect(alertBox).toContainText('無料枠またはリクエスト上限');
      await alertBox.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();

      await expect(
        pairingModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(pairingModal.locator('#pairing-meal-input')).toHaveValue('カツオのたたき、冷奴');
      await expect(pairingModal.locator('#pairing-additional-note')).toHaveValue('さっぱり合わせたい');
      await expect(pairingModal.getByText(/プロンプトをコピーしました/)).toBeVisible();

      const fallbackPrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(fallbackPrompt).toContain('カツオのたたき、冷奴');
      expect(fallbackPrompt).not.toContain('秘密テスト感想メモ');
    });

    // 外部 LLM API（generativelanguage.googleapis.com）への直通信は一切発生していないこと
    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

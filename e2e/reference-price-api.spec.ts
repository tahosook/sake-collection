import { test, expect } from '@playwright/test';
import { installStrictNetworkGuard, readIdbSnapshot } from './helpers/testEnv';

test.describe('相場目安再推定（有料 Tier 1 プロキシ /api/gemini 動的制御）E2E', () => {
  test('有料グラウンディング無効時は API タブ非表示でコピー方式のみ提供されること', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    let postCount = 0;
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installStrictNetworkGuard(page, blockedUrls, {
      geminiProxyHandler: async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({
              ok: true,
              available: true,
              modelId: 'gemini-helium',
              enabledActions: ['food_pairing'],
              tiers: { freeConfigured: true, paidGroundedEnabled: false },
            }),
          });
          return;
        }
        postCount += 1;
        await route.abort('blockedbyclient');
      },
    });

    await page.goto('/');
    await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();
    const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
    await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('ゲート確認純米');
    await createModal.getByRole('button', { name: '登録する' }).click();
    await expect(createModal).toBeHidden();

    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
    await detailDialog.getByRole('button', { name: '相場目安を調べる' }).click();
    const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
    await expect(priceModal).toBeVisible();
    await expect(priceModal.getByRole('tab', { name: 'アプリ内で推定（API）' })).toHaveCount(0);
    await expect(priceModal.getByRole('button', { name: 'APIで再推定' })).toHaveCount(0);
    await expect(priceModal.getByRole('button', { name: 'プロンプトをコピーして次へ' })).toBeVisible();

    expect(postCount).toBe(0);
    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('有料有効時は API 推定・比較画面手動確定・非公開除外・grounding 一時表示・429/grounding_unavailable 1 タップコピー切替を満たすこと', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const capturedRequests: Array<{
      method: string;
      apiKeyHeader: string | undefined;
      bodyText: string;
    }> = [];
    let apiScenario:
      | 'success_grounded'
      | 'success_ungrounded'
      | 'invalid_json'
      | 'quota_429'
      | 'grounding_unavailable' = 'success_grounded';

    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installStrictNetworkGuard(page, blockedUrls, {
      geminiProxyHandler: async (route) => {
        const req = route.request();
        const method = req.method();
        const headers = req.headers();
        const bodyText = req.postData() ?? '';
        capturedRequests.push({
          method,
          apiKeyHeader: headers['x-goog-api-key'],
          bodyText,
        });

        expect(headers['x-goog-api-key']).toBeUndefined();

        if (method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({
              ok: true,
              available: true,
              modelId: 'gemini-helium',
              enabledActions: ['food_pairing', 'reference_price'],
              tiers: { freeConfigured: true, paidGroundedEnabled: true },
            }),
          });
          return;
        }

        if (method === 'POST') {
          if (apiScenario === 'quota_429') {
            await route.fulfill({
              status: 429,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: false,
                error: {
                  code: 'quota_exceeded',
                  message:
                    'Gemini API の利用上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。（詳細: [status=RESOURCE_EXHAUSTED, quota=generativelanguage.googleapis.com/generate_content_paid_tier_requests (limit=0, model=gemini-helium)] Quota exceeded for metric: generate_content_paid_tier_requests）',
                  httpStatus: 429,
                  retryable: false,
                  shouldSuggestFallback: true,
                },
              }),
            });
            return;
          }

          if (apiScenario === 'grounding_unavailable') {
            await route.fulfill({
              status: 502,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: false,
                error: {
                  code: 'grounding_unavailable',
                  message:
                    '現在この API 設定では Web 検索グラウンディングを利用できません（検索なしでの自動再送は行いません）。プロンプトコピー方式へ切り替えてください。',
                  httpStatus: 403,
                  retryable: false,
                  shouldSuggestFallback: true,
                },
              }),
            });
            return;
          }

          if (apiScenario === 'invalid_json') {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: true,
                text: '```json\n{"status":"ok","referencePrice":{"estimatedPriceYen":"not-a-number"}}\n```',
                modelId: 'gemini-helium',
                finishReason: 'STOP',
                truncated: false,
                groundingMetadata: {
                  hasSearchQueries: true,
                  webSearchQueries: ['相場テスト純米 720ml 価格'],
                  sources: [],
                  hasSearchEntryPoint: false,
                },
              }),
            });
            return;
          }

          if (apiScenario === 'success_ungrounded') {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: true,
                text: '```json\n{"status":"ok","referencePrice":{"estimatedPriceYen":4800,"estimationBasis":"inferred","note":"720ml 同格銘柄から推測"}}\n```',
                modelId: 'gemini-helium',
                finishReason: 'STOP',
                truncated: false,
                groundingMetadata: {
                  hasSearchQueries: false,
                  webSearchQueries: [],
                  sources: [],
                  hasSearchEntryPoint: false,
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
              text: JSON.stringify({
                status: 'ok',
                referencePrice: {
                  estimatedPriceYen: 4400,
                  estimationBasis: 'market',
                  note: '720ml 国内酒販店実売目安',
                },
              }),
              modelId: 'gemini-helium',
              finishReason: 'STOP',
              truncated: false,
              groundingMetadata: {
                hasSearchQueries: true,
                webSearchQueries: ['相場テスト純米 720ml 価格'],
                sources: [{ title: 'テスト酒販店', uri: 'https://example.invalid/sake-shop' }],
                hasSearchEntryPoint: false,
              },
            }),
          });
          return;
        }

        await route.abort('blockedbyclient');
      },
    });

    await test.step('1. 非公開情報入りのボトルを 1 本登録する', async () => {
      await page.goto('/');
      await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('相場テスト純米');
      await createModal.getByPlaceholder('例: 720', { exact: true }).fill('720');
      await createModal.getByPlaceholder('例: 3500').fill('9999');
      await createModal.getByPlaceholder('例: 地元の酒販店、やまや').fill('秘密テスト購入先');
      await createModal
        .getByPlaceholder('味わいや飲んだ際の感想、合わせたい料理など')
        .fill('秘密テスト感想メモ');
      await createModal.getByRole('button', { name: '登録する' }).click();
      await expect(createModal).toBeHidden();
    });

    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
    await expect(detailDialog).toBeVisible();

    await test.step('2. 有料有効時は API タブが表示・既定選択され、有料枠・非公開除外が明示されること', async () => {
      await detailDialog.getByRole('button', { name: '相場目安を調べる' }).click();
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      await expect(priceModal).toBeVisible();
      await expect(
        priceModal.getByRole('tab', { name: 'アプリ内で推定（API）' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(priceModal.getByText(/有料枠・Web 検索付き/)).toBeVisible();
      await expect(priceModal.getByPlaceholder(/API キー/)).toHaveCount(0);
    });

    await test.step('3. API 推定成功時は比較画面で手動確定（自動保存しない）し、groundingMetadata を非永続化すること', async () => {
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      apiScenario = 'success_grounded';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();

      await expect(priceModal.getByText('¥4,400')).toBeVisible();
      await expect(priceModal.getByLabel('Web 検索の参照状況')).toContainText(
        '相場テスト純米 720ml 価格'
      );
      await expect(priceModal.getByRole('link', { name: 'テスト酒販店' })).toBeVisible();

      const beforeSaveSnapshot = await readIdbSnapshot(page);
      expect(beforeSaveSnapshot.bottles[0]?.referencePrice).toBeNull();

      const postReq = capturedRequests.find((r) => r.method === 'POST');
      expect(postReq).toBeDefined();
      const parsedBody = JSON.parse(postReq?.bodyText ?? '{}') as {
        action?: string;
        prompt?: string;
      };
      expect(parsedBody.action).toBe('reference_price');
      expect(parsedBody.prompt).toContain('相場テスト純米');
      expect(parsedBody.prompt).not.toContain('9999');
      expect(parsedBody.prompt).not.toContain('秘密テスト購入先');
      expect(parsedBody.prompt).not.toContain('秘密テスト感想メモ');

      await priceModal.getByRole('button', { name: 'この相場目安を保存する' }).click();
      await expect(priceModal).toBeHidden();
      await expect(detailDialog.getByText('¥4,400')).toBeVisible();

      const afterSaveSnapshot = await readIdbSnapshot(page);
      expect(afterSaveSnapshot.bottles[0]?.referencePrice?.estimatedPriceYen).toBe(4400);
      expect(JSON.stringify(afterSaveSnapshot)).not.toContain('groundingMetadata');
      expect(JSON.stringify(afterSaveSnapshot)).not.toContain('example.invalid/sake-shop');
    });

    await test.step('4. 検索未実行警告・不正 JSON 時の既存値保護を確認すること', async () => {
      await detailDialog.getByRole('button', { name: '再推定' }).click();
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      apiScenario = 'success_ungrounded';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();
      await expect(priceModal.getByText('¥4,800')).toBeVisible();
      await expect(priceModal.getByText(/今回は Web 検索が実行されませんでした/)).toBeVisible();
      await priceModal.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(priceModal).toBeHidden();
      await expect(detailDialog.getByText('¥4,400')).toBeVisible();

      await detailDialog.getByRole('button', { name: '再推定' }).click();
      apiScenario = 'invalid_json';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();
      await expect(priceModal.locator('#reference-price-json-input')).toHaveValue(/not-a-number/);
      await expect(priceModal.getByText(/現在の相場目安は一切変更されていません/)).toBeVisible();
      await priceModal.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(priceModal).toBeHidden();
      await expect(detailDialog.getByText('¥4,400')).toBeVisible();
    });

    await test.step('5. 429 / grounding_unavailable 時に 1 タップでコピー方式へ切替・プロンプトコピーできること', async () => {
      await detailDialog.getByRole('button', { name: '再推定' }).click();
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      apiScenario = 'quota_429';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();

      const alert429 = priceModal.getByRole('alert');
      await expect(alert429).toContainText('利用上限');
      await expect(alert429).toContainText('status=RESOURCE_EXHAUSTED');
      await expect(alert429).toContainText('generate_content_paid_tier_requests');
      await alert429.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();

      await expect(
        priceModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      const copiedPrompt429 = await page.evaluate(() => navigator.clipboard.readText());
      expect(copiedPrompt429).toContain('相場テスト純米');
      expect(copiedPrompt429).not.toContain('9999');
      await priceModal.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(priceModal).toBeHidden();

      await detailDialog.getByRole('button', { name: '再推定' }).click();
      apiScenario = 'grounding_unavailable';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();

      const alertGrounding = priceModal.getByRole('alert');
      await expect(alertGrounding).toContainText('Web 検索グラウンディングを利用できません');
      await alertGrounding.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();
      await expect(
        priceModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
    });

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

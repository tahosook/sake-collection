import { test, expect } from '@playwright/test';
import { installStrictNetworkGuard } from './helpers/testEnv';

const DUMMY_GEMINI_KEY = 'test-e2e-dummy-gemini-key-0001';
const EXPECTED_GEMINI_HOST = ['generativelanguage', 'googleapis', 'com'].join('.');

test.describe('食事相談 Gemini API 直接相談・フォールバック E2E', () => {
  test('未設定時はコピー方式既定、設定後は API 方式既定・Helium 固定・非公開情報除外・429 フォールバック・バックアップ非混入を満たすこと', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const capturedGeminiRequests: Array<{
      method: string;
      url: string;
      apiKeyHeader: string | undefined;
      bodyText: string;
    }> = [];
    let simulateQuotaExceeded = false;

    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installStrictNetworkGuard(page, blockedUrls, {
      geminiApiHandler: async (route) => {
        const req = route.request();
        const url = req.url();
        const method = req.method();
        const headers = req.headers();
        const bodyText = req.postData() ?? '';
        capturedGeminiRequests.push({
          method,
          url,
          apiKeyHeader: headers['x-goog-api-key'],
          bodyText,
        });

        const parsed = new URL(url);
        expect(parsed.hostname).toBe(EXPECTED_GEMINI_HOST);
        expect(url).not.toContain(DUMMY_GEMINI_KEY);
        expect(url).not.toContain('?key=');

        if (method === 'GET' && parsed.pathname === '/v1beta/models/gemini-helium') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              name: 'models/gemini-helium',
              displayName: 'Gemini Helium',
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            }),
          });
          return;
        }

        if (method === 'POST' && parsed.pathname === '/v1beta/models/gemini-helium:generateContent') {
          if (simulateQuotaExceeded) {
            await route.fulfill({
              status: 429,
              contentType: 'application/json',
              body: JSON.stringify({
                error: {
                  code: 429,
                  status: 'RESOURCE_EXHAUSTED',
                  message: `Quota exceeded for key ${DUMMY_GEMINI_KEY}`,
                },
              }),
            });
            return;
          }

          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      { text: '内部思考は表示されない', thought: true },
                      {
                        text: [
                          '## おすすめ提案',
                          '',
                          '1. **非公開テスト用純米吟醸**（開封済み）',
                          '- 焼いた香ばしさにキレが合います。<script>window.__xss=1</script>',
                        ].join('\n'),
                      },
                    ],
                  },
                },
              ],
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

    await test.step('2. API キー未設定時はコピー方式が既定で、モデル選択 UI がないこと', async () => {
      await page.getByRole('button', { name: '食事に合う酒を相談' }).click();
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await expect(pairingModal).toBeVisible();

      await expect(
        pairingModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(
        pairingModal.getByRole('tab', { name: 'アプリ内で相談（API）' })
      ).toHaveAttribute('aria-selected', 'false');

      await pairingModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();
      await expect(
        pairingModal.getByText(/利用モデル:.*gemini-helium 固定/)
      ).toBeVisible();
      await expect(pairingModal.locator('select')).toHaveCount(0);
      await pairingModal.getByRole('button', { name: '閉じる', exact: true }).first().click();
      await expect(pairingModal).toBeHidden();
    });

    await test.step('3. データ管理タブで接続テスト・保存し、リロード後も維持されること', async () => {
      await page
        .getByRole('navigation', { name: '主要ナビゲーション' })
        .getByRole('button', { name: 'データ管理' })
        .click();

      const apiKeyInput = page.locator('#data-mgmt-gemini-api-key-input');
      await expect(apiKeyInput).toBeVisible();
      await apiKeyInput.fill(DUMMY_GEMINI_KEY);

      await page.getByRole('button', { name: '接続テスト' }).click();
      await expect(page.getByText(/接続確認に成功しました.*generateContent 対応/)).toBeVisible();

      await page.getByRole('button', { name: 'キーを保存' }).click();
      await expect(page.getByText(/Gemini API キーをこの端末に保存しました/)).toBeVisible();

      expect(capturedGeminiRequests[0]?.method).toBe('GET');
      expect(capturedGeminiRequests[0]?.apiKeyHeader).toBe(DUMMY_GEMINI_KEY);

      await page.reload();
      await page
        .getByRole('navigation', { name: '主要ナビゲーション' })
        .getByRole('button', { name: '家にある酒' })
        .click();
      await expect(page.getByRole('button', { name: /非公開テスト用純米吟醸/ })).toBeVisible();
    });

    await test.step('4. API キー設定済み時は API 方式が既定になり、相談成功・非公開情報除外・XSS 非解釈を満たすこと', async () => {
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
      await expect(resultArea.getByText('内部思考は表示されない')).toHaveCount(0);
      await expect(resultArea.getByText('<script>window.__xss=1</script>')).toBeVisible();

      const xssFlag = await page.evaluate(
        () => (window as unknown as { __xss?: number }).__xss
      );
      expect(xssFlag).toBeUndefined();

      const generateReq = capturedGeminiRequests.find((r) => r.method === 'POST');
      expect(generateReq).toBeDefined();
      expect(generateReq?.apiKeyHeader).toBe(DUMMY_GEMINI_KEY);
      const parsedBody = JSON.parse(generateReq?.bodyText ?? '{}') as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      const sentPrompt = parsedBody.contents?.[0]?.parts?.[0]?.text ?? '';
      expect(sentPrompt).toContain('焼き鳥（塩）、枝豆');
      expect(sentPrompt).toContain('非公開テスト用純米吟醸');
      expect(sentPrompt).toContain('提案数は5本');
      expect(sentPrompt).not.toContain('9876');
      expect(sentPrompt).not.toContain('秘密テスト酒販');
      expect(sentPrompt).not.toContain('秘密テスト感想メモ');

      await resultArea.getByRole('button', { name: '結果をコピー' }).click();
      await expect(resultArea.getByText('結果をコピーしました')).toBeVisible();
      const copiedResult = await page.evaluate(() => navigator.clipboard.readText());
      expect(copiedResult).toContain('おすすめ提案');
    });

    await test.step('5. 無料枠超過（HTTP 429）時は入力を保持し、1 タップでプロンプトコピー＋コピー方式へ切替できること', async () => {
      simulateQuotaExceeded = true;
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await pairingModal.locator('#pairing-meal-input').fill('カツオのたたき、冷奴');
      await pairingModal.locator('#pairing-additional-note').fill('さっぱり合わせたい');
      await pairingModal.getByRole('button', { name: 'Gemini に相談する' }).click();

      const alertBox = pairingModal.getByRole('alert');
      await expect(alertBox).toBeVisible();
      await expect(alertBox).toContainText('無料枠またはリクエスト上限');
      await expect(alertBox).not.toContainText(DUMMY_GEMINI_KEY);
      await expect(pairingModal.locator('#pairing-meal-input')).toHaveValue('カツオのたたき、冷奴');
      await expect(pairingModal.locator('#pairing-additional-note')).toHaveValue('さっぱり合わせたい');

      await alertBox.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();

      await expect(
        pairingModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(pairingModal.locator('#pairing-meal-input')).toHaveValue('カツオのたたき、冷奴');
      await expect(pairingModal.locator('#pairing-additional-note')).toHaveValue('さっぱり合わせたい');
      await expect(pairingModal.getByText(/プロンプトをコピーしました/)).toBeVisible();

      const fallbackPrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(fallbackPrompt).toContain('カツオのたたき、冷奴');
      expect(fallbackPrompt).toContain('さっぱり合わせたい');
      expect(fallbackPrompt).not.toContain('秘密テスト感想メモ');

      await pairingModal.getByRole('button', { name: '閉じる', exact: true }).first().click();
      await expect(pairingModal).toBeHidden();
    });

    await test.step('6. バックアップ JSON に API キーが含まれず、キー削除後はコピー方式既定へ戻ること', async () => {
      await page
        .getByRole('navigation', { name: '主要ナビゲーション' })
        .getByRole('button', { name: 'データ管理' })
        .click();

      await page.getByRole('button', { name: /同期設定・バックアップ・初期化を開く/ }).click();
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'バックアップを書き出す（JSON）' }).click();
      const download = await downloadPromise;
      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk));
      }
      const backupText = Buffer.concat(chunks).toString('utf8');
      expect(backupText).toContain('非公開テスト用純米吟醸');
      expect(backupText).not.toContain(DUMMY_GEMINI_KEY);
      expect(backupText).not.toContain('sake-collection:gemini-api-settings');

      await page.getByRole('button', { name: 'キーを削除' }).click();
      await expect(page.getByText('保存されていた Gemini API キーを削除しました。')).toBeVisible();

      await page
        .getByRole('navigation', { name: '主要ナビゲーション' })
        .getByRole('button', { name: '家にある酒' })
        .click();
      await page.getByRole('button', { name: '食事に合う酒を相談' }).click();
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await expect(
        pairingModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
    });

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

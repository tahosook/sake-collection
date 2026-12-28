import { test, expect } from '@playwright/test';
import {
  ENABLE_GROUNDED_GEMINI_API_UI,
  GEMINI_API_SETTINGS_STORAGE_KEY,
} from '../src/storage/geminiSettingsStorage';
import { installStrictNetworkGuard, readIdbSnapshot } from './helpers/testEnv';

const DUMMY_GEMINI_KEY = 'test-e2e-dummy-refprice-key-0001';
const EXPECTED_GEMINI_HOST = ['generativelanguage', 'googleapis', 'com'].join('.');

test.describe('相場目安再推定 Gemini API（googleSearch グラウンディング）E2E', () => {
  test('検索グラウンディング API UI 無効時は API キー設定済みでもコピー方式既定で API ボタンが非表示であること', async ({
    page,
  }) => {
    test.skip(ENABLE_GROUNDED_GEMINI_API_UI, 'ENABLE_GROUNDED_GEMINI_API_UI が有効なためスキップ');
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await page.addInitScript(
      ({ key, apiKey }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            schemaVersion: 1,
            apiKey,
            preferredMode: 'api',
            updatedAt: '2026-12-28T09:00:00.000Z',
          })
        );
      },
      { key: GEMINI_API_SETTINGS_STORAGE_KEY, apiKey: DUMMY_GEMINI_KEY }
    );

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

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('未設定時はボタン無効化＋誘導、設定後は API 推定→比較画面で手動確定（自動適用しない）、429/grounding 不可/不正 JSON フォールバック・非公開情報除外を満たすこと', async ({
    page,
    context,
  }) => {
    test.skip(
      !ENABLE_GROUNDED_GEMINI_API_UI,
      '無料枠では検索グラウンディング不可のため API UI 非表示中（DEC-023）'
    );
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const capturedRequests: Array<{
      method: string;
      url: string;
      apiKeyHeader: string | undefined;
      bodyText: string;
    }> = [];

    let apiScenario:
      | 'success_grounded'
      | 'success_ungrounded'
      | 'quota_429'
      | 'grounding_403'
      | 'invalid_json' = 'success_grounded';

    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installStrictNetworkGuard(page, blockedUrls, {
      geminiApiHandler: async (route) => {
        const req = route.request();
        const url = req.url();
        const method = req.method();
        const headers = req.headers();
        const bodyText = req.postData() ?? '';
        capturedRequests.push({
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
              supportedGenerationMethods: ['generateContent'],
            }),
          });
          return;
        }

        if (method === 'POST' && parsed.pathname === '/v1beta/models/gemini-helium:generateContent') {
          if (apiScenario === 'quota_429') {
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

          if (apiScenario === 'grounding_403') {
            await route.fulfill({
              status: 403,
              contentType: 'application/json',
              body: JSON.stringify({
                error: {
                  code: 403,
                  status: 'PERMISSION_DENIED',
                  message: `Grounding with Google Search is not enabled for ${DUMMY_GEMINI_KEY}`,
                },
              }),
            });
            return;
          }

          if (apiScenario === 'invalid_json') {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                candidates: [
                  {
                    finishReason: 'STOP',
                    content: {
                      parts: [{ text: '```json\n{"status":"ok","referencePrice":{"estimatedPriceYen":"not-a-number"}}\n```' }],
                    },
                    groundingMetadata: {
                      webSearchQueries: ['相場テスト純米 720ml 価格'],
                    },
                  },
                ],
              }),
            });
            return;
          }

          if (apiScenario === 'success_ungrounded') {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                candidates: [
                  {
                    finishReason: 'STOP',
                    content: {
                      parts: [
                        {
                          text: '```json\n{"status":"ok","referencePrice":{"estimatedPriceYen":4800,"estimationBasis":"inferred","note":"720ml 同格銘柄から推測"}}\n```',
                        },
                      ],
                    },
                    groundingMetadata: {
                      webSearchQueries: [],
                    },
                  },
                ],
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
                      { text: '内部思考は除外', thought: true },
                      {
                        text: [
                          '```json',
                          JSON.stringify({
                            status: 'ok',
                            referencePrice: {
                              estimatedPriceYen: 4400,
                              estimationBasis: 'market',
                              note: '720ml 国内酒販店実売目安',
                            },
                          }),
                          '```',
                        ].join('\n'),
                      },
                    ],
                  },
                  groundingMetadata: {
                    webSearchQueries: ['相場テスト純米 720ml 価格'],
                    groundingChunks: [
                      {
                        web: {
                          uri: 'https://example.invalid/sake-shop',
                          title: 'テスト酒販店',
                        },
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

    await test.step('2. キー未設定時は API ボタンが無効化され、設定誘導が表示されること', async () => {
      await detailDialog.getByRole('button', { name: '相場目安を調べる' }).click();
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      await expect(priceModal).toBeVisible();

      await expect(
        priceModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');

      await priceModal.getByRole('tab', { name: 'アプリ内で推定（API）' }).click();
      await expect(priceModal.getByRole('button', { name: 'APIで再推定' })).toBeDisabled();
      await expect(
        priceModal.getByText(/Gemini API キーの設定が必要です/)
      ).toBeVisible();

      // モーダル内のインライン設定から API キーを保存する
      const apiKeyInput = priceModal.locator('#reference-price-gemini-api-key-input');
      await apiKeyInput.fill(DUMMY_GEMINI_KEY);
      await priceModal.getByRole('button', { name: 'キーを保存' }).click();
      await expect(priceModal.getByRole('button', { name: 'APIで再推定' })).toBeEnabled();
    });

    await test.step('3. API 推定成功時は googleSearch 付き送信・非公開情報除外・比較画面で手動確定（自動適用しない）こと', async () => {
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      apiScenario = 'success_grounded';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();

      // 比較画面（Step 3）に遷移して候補を提示（まだ DB には保存されない）
      await expect(priceModal.getByText('¥4,400')).toBeVisible();
      await expect(priceModal.getByLabel('Web 検索の参照状況')).toContainText(
        '相場テスト純米 720ml 価格'
      );
      await expect(priceModal.getByRole('link', { name: 'テスト酒販店' })).toBeVisible();

      // 確定前は未保存であることを確認
      const beforeSaveSnapshot = await readIdbSnapshot(page);
      expect(beforeSaveSnapshot.bottles[0]?.referencePrice).toBeNull();

      // リクエスト内容の検証
      const postReq = capturedRequests.find((r) => r.method === 'POST');
      expect(postReq).toBeDefined();
      expect(postReq?.apiKeyHeader).toBe(DUMMY_GEMINI_KEY);
      const parsedBody = JSON.parse(postReq?.bodyText ?? '{}') as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
        tools?: Array<{ googleSearch?: Record<string, never> }>;
        generationConfig?: unknown;
      };
      expect(parsedBody.tools).toEqual([{ googleSearch: {} }]);
      expect(parsedBody.generationConfig).toBeUndefined();
      const sentPrompt = parsedBody.contents?.[0]?.parts?.[0]?.text ?? '';
      expect(sentPrompt).toContain('相場テスト純米');
      expect(sentPrompt).not.toContain('9999');
      expect(sentPrompt).not.toContain('秘密テスト購入先');
      expect(sentPrompt).not.toContain('秘密テスト感想メモ');

      // 手動確定後にのみ保存されること（groundingMetadata は永続化されない）
      await priceModal.getByRole('button', { name: 'この相場目安を保存する' }).click();
      await expect(priceModal).toBeHidden();
      await expect(detailDialog.getByText('¥4,400')).toBeVisible();

      const afterSaveSnapshot = await readIdbSnapshot(page);
      expect(afterSaveSnapshot.bottles[0]?.referencePrice?.estimatedPriceYen).toBe(4400);
      expect(JSON.stringify(afterSaveSnapshot)).not.toContain('groundingMetadata');
      expect(JSON.stringify(afterSaveSnapshot)).not.toContain('example.invalid/sake-shop');
      expect(JSON.stringify(afterSaveSnapshot)).not.toContain(DUMMY_GEMINI_KEY);
    });

    await test.step('4. 検索未実行時は非破壊注意表示、不正 JSON 時は既存値を守って Step 2 へ保持すること', async () => {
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

    await test.step('5. HTTP 429 / grounding 不可（403）時はキー非露出で 1 タップコピー方式へフォールバックすること', async () => {
      // 429 フォールバック
      await detailDialog.getByRole('button', { name: '再推定' }).click();
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      apiScenario = 'quota_429';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();

      const alert429 = priceModal.getByRole('alert');
      await expect(alert429).toContainText('無料枠またはリクエスト上限');
      await expect(alert429).not.toContainText(DUMMY_GEMINI_KEY);
      await alert429.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();

      await expect(
        priceModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(priceModal.getByText(/プロンプトをコピーし、コピー方式に切り替えました/)).toBeVisible();
      const copiedPrompt429 = await page.evaluate(() => navigator.clipboard.readText());
      expect(copiedPrompt429).toContain('相場テスト純米');
      expect(copiedPrompt429).not.toContain('9999');
      await priceModal.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(priceModal).toBeHidden();

      // 403 grounding_unavailable フォールバック（preferredMode は 'api' のまま上書きされない）
      await detailDialog.getByRole('button', { name: '再推定' }).click();
      await expect(
        priceModal.getByRole('tab', { name: 'アプリ内で推定（API）' })
      ).toHaveAttribute('aria-selected', 'true');
      apiScenario = 'grounding_403';
      await priceModal.getByRole('button', { name: 'APIで再推定' }).click();

      const alert403 = priceModal.getByRole('alert');
      await expect(alert403).toContainText('Web 検索グラウンディングを利用できません');
      await expect(alert403).not.toContainText(DUMMY_GEMINI_KEY);
      await alert403.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();
      await expect(
        priceModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
    });

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

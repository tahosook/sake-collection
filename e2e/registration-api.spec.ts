import { test, expect } from '@playwright/test';
import {
  ENABLE_GROUNDED_GEMINI_API_UI,
  GEMINI_API_SETTINGS_STORAGE_KEY,
} from '../src/storage/geminiSettingsStorage';
import {
  createSyntheticExifJpegBuffer,
  hasJpegApp1Marker,
  installStrictNetworkGuard,
  readIdbSnapshot,
} from './helpers/testEnv';

const DUMMY_GEMINI_KEY = 'test-e2e-dummy-register-key-0001';
const EXPECTED_GEMINI_HOST = ['generativelanguage', 'googleapis', 'com'].join('.');

interface CapturedRequest {
  method: string;
  url: string;
  apiKeyHeader: string | undefined;
  bodyText: string;
}

test.describe('登録用 Gemini API（写真 inlineData + googleSearch）E2E', () => {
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
    await expect(createModal).toBeVisible();
    await expect(createModal.getByRole('tab', { name: 'アプリ内で相談（API）' })).toHaveCount(0);
    await expect(createModal.getByRole('button', { name: 'APIで相談' })).toHaveCount(0);
    await expect(createModal.getByRole('button', { name: '相談プロンプトをコピー' })).toBeVisible();

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('未設定誘導・写真送信明示・EXIF 除去送信・手編集保護・複数本1枚固定＋cropBox連携・429/403/不正JSONフォールバックを満たすこと', async ({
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
    const capturedRequests: CapturedRequest[] = [];
    let apiScenario:
      | 'single_success'
      | 'batch_success'
      | 'quota_429'
      | 'grounding_403'
      | 'invalid_json' = 'single_success';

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
                      parts: [{ text: '```json\n{"name":"壊れたデータ","category":"未知の種類"}\n```' }],
                    },
                    groundingMetadata: { webSearchQueries: ['登録テスト検索'] },
                  },
                ],
              }),
            });
            return;
          }

          if (apiScenario === 'batch_success') {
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
                          text: [
                            '```json',
                            JSON.stringify([
                              {
                                name: 'API一括日本酒A',
                                category: '日本酒',
                                abv: 15,
                                volumeMl: 720,
                                cropBox: { ymin: 50, xmin: 50, ymax: 950, xmax: 450 },
                              },
                              {
                                name: 'API一括ジンB',
                                category: 'ジン',
                                abv: 45,
                                volumeMl: 700,
                                cropBox: { ymin: 50, xmin: 550, ymax: 950, xmax: 950 },
                              },
                            ]),
                            '```',
                          ].join('\n'),
                        },
                      ],
                    },
                    groundingMetadata: {
                      webSearchQueries: ['API一括日本酒A 720ml'],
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
                      { text: '内部思考除外', thought: true },
                      {
                        text: [
                          '```json',
                          JSON.stringify({
                            name: 'AI別名上書き禁止',
                            category: '日本酒',
                            abv: 16,
                            volumeMl: 720,
                            categoryAttributes: {
                              brewery: 'テスト蔵元',
                              ricePolishingRatio: '50%',
                              specificName: '純米大吟醸',
                            },
                            description: {
                              summary: 'API登録テストのひとこと',
                              tasteProfile: 'すっきりとした味わい',
                              background: 'テスト蔵元の背景',
                              servingSuggestion: '冷酒がおすすめ',
                            },
                            sources: [
                              { title: '公式情報', url: 'https://example.invalid/official-sake' },
                            ],
                            referencePrice: {
                              estimatedPriceYen: 3800,
                              estimationBasis: 'market',
                              note: '720ml 実売目安',
                            },
                          }),
                          '```',
                        ].join('\n'),
                      },
                    ],
                  },
                  groundingMetadata: {
                    webSearchQueries: ['手編集優先API銘酒 720ml'],
                    groundingChunks: [
                      {
                        web: {
                          uri: 'https://example.invalid/grounding-source',
                          title: 'グラウンディング参照元',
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

    await test.step('1. 未設定時はコピー方式既定、API タブで無効化・設定誘導・写真送信明示・背景注意を表示すること', async () => {
      await page.goto('/');
      await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();

      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      await expect(createModal).toBeVisible();

      await expect(
        createModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');

      await createModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();
      await expect(createModal.getByRole('button', { name: 'APIで相談' })).toBeDisabled();
      await expect(createModal.getByText(/Gemini API キーの設定が必要です/)).toBeVisible();
      await expect(
        createModal.getByText(/選択した写真を Google の Gemini API/)
      ).toBeVisible();
      await expect(
        createModal.getByText('※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください')
      ).toBeVisible();

      // モーダル内のインライン設定でキー保存
      await createModal.locator('#registration-gemini-api-key-input').fill(DUMMY_GEMINI_KEY);
      await createModal.getByRole('button', { name: 'キーを保存' }).click();
      // 写真 0 枚のときはまだ無効
      await expect(createModal.getByRole('button', { name: 'APIで相談' })).toBeDisabled();
    });

    await test.step('2. EXIF 入り合成 JPEG 送信で EXIF 除去・googleSearch・手編集保護・非公開情報除外を満たすこと', async () => {
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      const exifPhoto = await createSyntheticExifJpegBuffer(page, 1000, 600, 'RegApiSecretExif');
      expect(hasJpegApp1Marker(exifPhoto)).toBe(true);

      await createModal.locator('input[type="file"][multiple]').setInputFiles({
        name: 'front-label.jpg',
        mimeType: 'image/jpeg',
        buffer: exifPhoto,
      });
      await expect(createModal.getByText('1 / 10枚')).toBeVisible();

      // 手編集保護対象と非公開情報を入力
      await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('手編集優先API銘酒');
      await createModal.getByPlaceholder('例: 3500').fill('8765');
      await createModal.getByPlaceholder('例: 地元の酒販店、やまや').fill('秘密テスト店');
      await createModal
        .getByPlaceholder('味わいや飲んだ際の感想、合わせたい料理など')
        .fill('秘密テストメモ');

      apiScenario = 'single_success';
      const apiBtn = createModal.getByRole('button', { name: 'APIで相談' });
      await expect(apiBtn).toBeEnabled();
      await apiBtn.click();

      await expect(createModal.getByText('手編集項目の上書き保護:')).toBeVisible();
      await expect(createModal.getByPlaceholder('例: 獺祭 純米大吟醸45')).toHaveValue('手編集優先API銘酒');
      await expect(createModal.getByLabel('Web 検索の参照状況')).toContainText(
        '手編集優先API銘酒 720ml'
      );
      await expect(createModal.getByRole('link', { name: 'グラウンディング参照元' })).toBeVisible();

      // 送信リクエスト検証: EXIF なし・googleSearch あり・非公開情報なし・ヘッダーキーのみ
      const singleReq = capturedRequests.find((r) => r.method === 'POST');
      expect(singleReq).toBeDefined();
      expect(singleReq?.apiKeyHeader).toBe(DUMMY_GEMINI_KEY);
      const parsedBody = JSON.parse(singleReq?.bodyText ?? '{}') as {
        contents?: Array<{
          parts?: Array<{
            text?: string;
            inlineData?: { mimeType: string; data: string };
          }>;
        }>;
        tools?: Array<{ googleSearch?: Record<string, never> }>;
        generationConfig?: unknown;
      };
      expect(parsedBody.tools).toEqual([{ googleSearch: {} }]);
      expect(parsedBody.generationConfig).toBeUndefined();

      const parts = parsedBody.contents?.[0]?.parts ?? [];
      const textPart = parts.find((p) => typeof p.text === 'string')?.text ?? '';
      expect(textPart).not.toContain('8765');
      expect(textPart).not.toContain('秘密テスト店');
      expect(textPart).not.toContain('秘密テストメモ');

      const imagePart = parts.find((p) => p.inlineData)?.inlineData;
      expect(imagePart?.mimeType).toBe('image/jpeg');
      const sentImageBytes = Buffer.from(imagePart?.data ?? '', 'base64');
      expect(hasJpegApp1Marker(sentImageBytes)).toBe(false);
    });

    await test.step('3. 429 / grounding 不可（403）/ 不正 JSON 時も写真・入力を保持してフォールバックできること', async () => {
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });

      apiScenario = 'invalid_json';
      await createModal.getByRole('button', { name: 'APIで相談' }).click();
      await expect(createModal.getByText('取り込みエラー（内容を確認して修正してください）:')).toBeVisible();
      await expect(createModal.getByText('API の生応答（修正して再取り込みできます）')).toBeVisible();
      await expect(createModal.getByPlaceholder('例: 獺祭 純米大吟醸45')).toHaveValue('手編集優先API銘酒');
      await expect(createModal.getByText('1 / 10枚')).toBeVisible();

      apiScenario = 'quota_429';
      await createModal.getByRole('button', { name: 'APIで相談' }).click();
      const alert429 = createModal.getByRole('alert');
      await expect(alert429).toContainText('無料枠またはリクエスト上限');
      await expect(alert429).not.toContainText(DUMMY_GEMINI_KEY);
      await alert429.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();
      await expect(
        createModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(createModal.getByPlaceholder('例: 獺祭 純米大吟醸45')).toHaveValue('手編集優先API銘酒');
      await expect(createModal.getByText('1 / 10枚')).toBeVisible();

      const fallbackPrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(fallbackPrompt).toContain('JSON');
      expect(fallbackPrompt).not.toContain('8765');

      // 403 grounding_unavailable も確認
      await createModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();
      apiScenario = 'grounding_403';
      await createModal.getByRole('button', { name: 'APIで相談' }).click();
      const alert403 = createModal.getByRole('alert');
      await expect(alert403).toContainText('Web 検索グラウンディングを利用できません');
      await expect(alert403).not.toContainText(DUMMY_GEMINI_KEY);
    });

    await test.step('4. 複数本モード時は 1 枚固定となり、選択写真が切り抜き元として一括確認モーダルへ引き継がれること', async () => {
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      const secondPhoto = await createSyntheticExifJpegBuffer(page, 900, 500, 'SecondBatchPhoto');
      await createModal.locator('input[type="file"][multiple]').setInputFiles({
        name: 'group-photo.jpg',
        mimeType: 'image/jpeg',
        buffer: secondPhoto,
      });
      await expect(createModal.getByText('2 / 10枚')).toBeVisible();

      await createModal.getByRole('button', { name: /複数本まとめて/ }).click();
      await expect(createModal.getByText('選択中 1 / 1枚')).toBeVisible();

      // 2枚目の写真を選択（ラジオ挙動で 1 枚のみ維持）
      await createModal.getByRole('button', { name: '送信写真 2 を選択' }).click();
      await expect(createModal.getByText('選択中 1 / 1枚')).toBeVisible();

      apiScenario = 'batch_success';
      await createModal.getByRole('button', { name: 'APIで相談' }).click();

      const batchModal = page.getByRole('dialog', { name: '複数銘柄の一括取り込み' });
      await expect(batchModal).toBeVisible();
      // 2枚目が初期「切り抜き元」になっていること
      const sourceButtons = batchModal.locator('button:has(img)');
      await expect(sourceButtons.nth(1)).toContainText('切り抜き元');

      await batchModal.getByRole('button', { name: '選択した 2 本を一括登録する' }).click();
      await expect(batchModal).toBeHidden();
      await expect(createModal).toBeHidden();

      const snapshot = await readIdbSnapshot(page);
      expect(snapshot.bottles.some((b) => b.name === 'API一括日本酒A')).toBe(true);
      expect(snapshot.bottles.some((b) => b.name === 'API一括ジンB')).toBe(true);
      expect(JSON.stringify(snapshot)).not.toContain(DUMMY_GEMINI_KEY);
      expect(JSON.stringify(snapshot)).not.toContain('groundingMetadata');
      expect(JSON.stringify(snapshot)).not.toContain('grounding-source');
    });

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

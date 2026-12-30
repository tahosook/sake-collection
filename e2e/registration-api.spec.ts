import { test, expect } from '@playwright/test';
import {
  createSyntheticExifJpegBuffer,
  hasJpegApp1Marker,
  installStrictNetworkGuard,
  readIdbSnapshot,
} from './helpers/testEnv';

interface CapturedRequest {
  method: string;
  actionHeader: string | undefined;
  apiKeyHeader: string | undefined;
  bodyText: string;
}

test.describe('ボトル登録・一括取り込み（有料 Tier 1 プロキシ /api/gemini 動的制御）E2E', () => {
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
    await expect(createModal).toBeVisible();
    await expect(createModal.getByRole('tab', { name: 'アプリ内で相談（API）' })).toHaveCount(0);
    await expect(createModal.getByRole('button', { name: 'APIで相談' })).toHaveCount(0);
    await expect(createModal.getByPlaceholder(/API キー/)).toHaveCount(0);
    await expect(createModal.getByRole('button', { name: '相談プロンプトをコピー' })).toBeVisible();

    expect(postCount).toBe(0);
    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('有料有効時は EXIF 除去送信・X-Sake-Gemini-Action・手編集保護・複数本1枚固定＋cropBox・429/grounding_unavailable/不正JSON 1 タップコピー切替を満たすこと', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const capturedRequests: CapturedRequest[] = [];
    let apiScenario:
      | 'single_success'
      | 'batch_success'
      | 'invalid_json'
      | 'quota_429'
      | 'grounding_unavailable' = 'single_success';

    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installStrictNetworkGuard(page, blockedUrls, {
      geminiProxyHandler: async (route) => {
        const req = route.request();
        const method = req.method();
        const headers = req.headers();
        const bodyText = req.postData() ?? '';
        capturedRequests.push({
          method,
          actionHeader: headers['x-sake-gemini-action'],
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
              enabledActions: ['food_pairing', 'reference_price', 'bottle_registration'],
              tiers: { freeConfigured: true, paidGroundedEnabled: true },
            }),
          });
          return;
        }

        if (method === 'POST') {
          expect(headers['x-sake-gemini-action']).toBe('bottle_registration');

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
                    'Gemini API の利用上限に達しました。「プロンプトをコピーして切替」で外部 Gemini を利用してください。',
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
                text: '```json\n{"name":"壊れたデータ","category":"未知の種類"}\n```',
                modelId: 'gemini-helium',
                finishReason: 'STOP',
                truncated: false,
                groundingMetadata: {
                  hasSearchQueries: true,
                  webSearchQueries: ['登録テスト検索'],
                  sources: [],
                  hasSearchEntryPoint: false,
                },
              }),
            });
            return;
          }

          if (apiScenario === 'batch_success') {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { 'Cache-Control': 'no-store' },
              body: JSON.stringify({
                ok: true,
                text: JSON.stringify([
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
                modelId: 'gemini-helium',
                finishReason: 'STOP',
                truncated: false,
                groundingMetadata: {
                  hasSearchQueries: true,
                  webSearchQueries: ['API一括日本酒A 720ml'],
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
                sources: [{ title: '公式情報', url: 'https://example.invalid/official-sake' }],
                referencePrice: {
                  estimatedPriceYen: 3800,
                  estimationBasis: 'market',
                  note: '720ml 実売目安',
                },
              }),
              modelId: 'gemini-helium',
              finishReason: 'STOP',
              truncated: false,
              groundingMetadata: {
                hasSearchQueries: true,
                webSearchQueries: ['手編集優先API銘酒 720ml'],
                sources: [
                  { uri: 'https://example.invalid/grounding-source', title: 'グラウンディング参照元' },
                ],
                hasSearchEntryPoint: false,
              },
            }),
          });
          return;
        }

        await route.abort('blockedbyclient');
      },
    });

    await test.step('1. 有料有効時は API タブが表示・既定選択され、有料枠・写真送信・背景注意が明示されること', async () => {
      await page.goto('/');
      await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();

      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      await expect(createModal).toBeVisible();
      await expect(
        createModal.getByRole('tab', { name: 'アプリ内で相談（API）' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(createModal.getByText(/有料枠・Web 検索付き/)).toBeVisible();
      await expect(
        createModal.getByText('※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください')
      ).toBeVisible();
      await expect(createModal.getByPlaceholder(/API キー/)).toHaveCount(0);
      await expect(createModal.getByRole('button', { name: 'APIで相談' })).toBeDisabled();
    });

    await test.step('2. EXIF 入り合成 JPEG 送信で EXIF 除去・手編集保護・非公開情報除外・grounding 一時表示を満たすこと', async () => {
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      const exifPhoto = await createSyntheticExifJpegBuffer(page, 1000, 600, 'RegApiSecretExif');
      expect(hasJpegApp1Marker(exifPhoto)).toBe(true);

      await createModal.locator('input[type="file"][multiple]').setInputFiles({
        name: 'front-label.jpg',
        mimeType: 'image/jpeg',
        buffer: exifPhoto,
      });
      await expect(createModal.getByText('1 / 10枚')).toBeVisible();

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

      const singleReq = capturedRequests.find((r) => r.method === 'POST');
      expect(singleReq).toBeDefined();
      expect(singleReq?.actionHeader).toBe('bottle_registration');
      const parsedBody = JSON.parse(singleReq?.bodyText ?? '{}') as {
        action?: string;
        prompt?: string;
        images?: Array<{ mimeType: string; data: string }>;
        allowBatch?: boolean;
      };
      expect(parsedBody.action).toBe('bottle_registration');
      expect(parsedBody.allowBatch).toBe(false);
      expect(parsedBody.prompt).not.toContain('8765');
      expect(parsedBody.prompt).not.toContain('秘密テスト店');
      expect(parsedBody.prompt).not.toContain('秘密テストメモ');
      expect(parsedBody.images?.[0]?.mimeType).toBe('image/jpeg');
      const sentImageBytes = Buffer.from(parsedBody.images?.[0]?.data ?? '', 'base64');
      expect(hasJpegApp1Marker(sentImageBytes)).toBe(false);
    });

    await test.step('3. 不正 JSON・429・grounding_unavailable 時も写真と入力を保持し 1 タップコピー方式へ切替できること', async () => {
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
      await expect(alert429).toContainText('利用上限');
      await alert429.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();
      await expect(
        createModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
      await expect(createModal.getByPlaceholder('例: 獺祭 純米大吟醸45')).toHaveValue('手編集優先API銘酒');
      await expect(createModal.getByText('1 / 10枚')).toBeVisible();

      const fallbackPrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(fallbackPrompt).toContain('JSON');
      expect(fallbackPrompt).not.toContain('8765');

      await createModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();
      apiScenario = 'grounding_unavailable';
      await createModal.getByRole('button', { name: 'APIで相談' }).click();
      const alertGrounding = createModal.getByRole('alert');
      await expect(alertGrounding).toContainText('Web 検索グラウンディングを利用できません');
      await alertGrounding.getByRole('button', { name: 'プロンプトをコピーして切替' }).click();
      await expect(
        createModal.getByRole('tab', { name: 'プロンプトをコピー' })
      ).toHaveAttribute('aria-selected', 'true');
    });

    await test.step('4. 複数本モード時は 1 枚固定となり、選択写真が切り抜き元として一括確認モーダルへ引き継がれること', async () => {
      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      await createModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();

      const secondPhoto = await createSyntheticExifJpegBuffer(page, 900, 500, 'SecondBatchPhoto');
      await createModal.locator('input[type="file"][multiple]').setInputFiles({
        name: 'group-photo.jpg',
        mimeType: 'image/jpeg',
        buffer: secondPhoto,
      });
      await expect(createModal.getByText('2 / 10枚')).toBeVisible();

      await createModal.getByRole('button', { name: /複数本まとめて/ }).click();
      await expect(createModal.getByText('選択中 1 / 1枚')).toBeVisible();

      await createModal.getByRole('button', { name: '送信写真 2 を選択' }).click();
      await expect(createModal.getByText('選択中 1 / 1枚')).toBeVisible();

      // 手動コピー方式へ切り替えた場合は API 側の非表示選択写真を引き継がず、代表写真（1枚目）がデフォルトになること
      await createModal.getByRole('tab', { name: 'プロンプトをコピー' }).click();
      await createModal.getByPlaceholder(/銘柄名/).fill(
        JSON.stringify([
          {
            name: '手動一括日本酒',
            category: '日本酒',
            abv: 15,
            volumeMl: 720,
            cropBox: { ymin: 50, xmin: 50, ymax: 950, xmax: 450 },
          },
        ])
      );
      await createModal.getByRole('button', { name: '結果JSONを取り込む' }).click();
      const manualBatchModal = page.getByRole('dialog', { name: '複数銘柄の一括取り込み' });
      await expect(manualBatchModal).toBeVisible();
      const manualSourceButtons = manualBatchModal.locator('button:has(img)');
      await expect(manualSourceButtons.nth(0)).toContainText('切り抜き元');
      await expect(manualSourceButtons.nth(1)).not.toContainText('切り抜き元');
      await manualBatchModal.getByRole('button', { name: 'キャンセル' }).click();
      await expect(manualBatchModal).toBeHidden();

      // API モードで実行した場合は送信写真（2枚目）が切り抜き元として引き継がれること
      await createModal.getByRole('tab', { name: 'アプリ内で相談（API）' }).click();
      await createModal.getByRole('button', { name: '送信写真 2 を選択' }).click();
      apiScenario = 'batch_success';
      await createModal.getByRole('button', { name: 'APIで相談' }).click();

      const batchModal = page.getByRole('dialog', { name: '複数銘柄の一括取り込み' });
      await expect(batchModal).toBeVisible();
      const sourceButtons = batchModal.locator('button:has(img)');
      await expect(sourceButtons.nth(1)).toContainText('切り抜き元');

      await batchModal.getByRole('button', { name: '選択した 2 本を一括登録する' }).click();
      await expect(batchModal).toBeHidden();
      await expect(createModal).toBeHidden();

      const snapshot = await readIdbSnapshot(page);
      expect(snapshot.bottles.some((b) => b.name === 'API一括日本酒A')).toBe(true);
      expect(snapshot.bottles.some((b) => b.name === 'API一括ジンB')).toBe(true);
      expect(JSON.stringify(snapshot)).not.toContain('groundingMetadata');
      expect(JSON.stringify(snapshot)).not.toContain('grounding-source');
    });

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

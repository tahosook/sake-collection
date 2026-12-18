import { test, expect } from '@playwright/test';
import {
  createSyntheticExifJpegBuffer,
  installStrictNetworkGuard,
  readIdbSnapshot,
} from './helpers/testEnv';

test.describe('クリップボード＆Gemini 往復 E2E', () => {
  test('単体相談コピー・JSON取り込み（手編集保護付き）・説明修正・相場再推定・食事ペアリング相談が往復できること', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await test.step('1. 単体相談コピーと手編集保護付き JSON 取り込み', async () => {
      await page.goto('/');
      await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();

      const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
      await expect(createModal).toBeVisible();

      // 手編集保護対象の名前と非公開情報（購入価格・感想メモ）を先に入力
      await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('手編集優先テスト銘酒');
      await createModal.getByPlaceholder('例: 3500').fill('9876');
      await createModal.getByPlaceholder('例: 地元の酒販店、やまや').fill('非公開テスト酒屋');
      await createModal.getByPlaceholder('味わいや飲んだ際の感想、合わせたい料理など').fill('非公開テスト感想メモ');

      // 背景写り込み注意文言の確認とプロンプトコピー
      await expect(
        createModal.getByText('※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください')
      ).toBeVisible();
      await createModal.getByRole('button', { name: '相談プロンプトをコピー' }).click();
      await expect(
        createModal.getByText('プロンプトをコピーしました！Geminiに写真と貼り付けてください')
      ).toBeVisible();

      const singlePrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(singlePrompt).toContain('JSON');
      expect(singlePrompt).toContain('summary');
      expect(singlePrompt).not.toContain('9876');
      expect(singlePrompt).not.toContain('非公開テスト感想メモ');

      // ダミー JSON 貼り付け＆取り込み
      const singleResponseJson = JSON.stringify({
        name: 'AI別名上書き禁止',
        category: '日本酒',
        abv: 16,
        volumeMl: 720,
        categoryAttributes: {
          brewery: 'テスト酒造',
          ricePolishingRatio: 45,
          specificName: '純米大吟醸',
        },
        description: {
          summary: '初期解説のひとこと',
          tasteProfile: '初期解説の味わい',
          background: '初期解説の背景',
          servingSuggestion: '冷酒がおすすめ',
        },
        sources: [{ title: '初期出典', url: 'https://example.invalid/initial-source' }],
        referencePrice: {
          estimatedPriceYen: 3600,
          fetchedDate: '2026-12-18',
          estimationBasis: 'market',
          note: '720ml モック実売目安',
        },
      });
      await createModal.getByPlaceholder(/"name": "銘柄名"/).fill(singleResponseJson);
      await createModal.getByRole('button', { name: '結果JSONを取り込む' }).click();

      await expect(createModal.getByText('手編集項目の上書き保護:')).toBeVisible();
      await expect(createModal.getByPlaceholder('例: 獺祭 純米大吟醸45')).toHaveValue('手編集優先テスト銘酒');

      await createModal.getByRole('button', { name: '登録する' }).click();
      await expect(createModal).toBeHidden();
    });

    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });

    await test.step('2. URL 指定説明修正フロー', async () => {
      await expect(detailDialog).toBeVisible();
      await detailDialog.getByRole('button', { name: '説明を修正する' }).click();

      const correctionModal = page.getByRole('dialog', { name: 'お酒の説明を修正' });
      await expect(correctionModal).toBeVisible();
      await correctionModal.locator('#correction-primary-url').fill('https://example.invalid/official');
      await correctionModal.getByRole('button', { name: 'プロンプトを作成してコピー' }).click();

      const correctionPrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(correctionPrompt).toContain('https://example.invalid/official');
      expect(correctionPrompt).not.toContain('9876');
      expect(correctionPrompt).not.toContain('非公開テスト酒屋');
      expect(correctionPrompt).not.toContain('非公開テスト感想メモ');

      const correctionJson = JSON.stringify({
        status: 'ok',
        description: {
          summary: '修正後のひとこと要約',
          tasteProfile: '修正後の味わい解説',
          background: '修正後の背景解説',
          servingSuggestion: '修正後の飲み方解説',
        },
        sources: [{ title: '公式情報源', url: 'https://example.invalid/official' }],
      });
      await correctionModal.locator('#correction-json-input').fill(correctionJson);
      await correctionModal.getByRole('button', { name: '修正案を確認する' }).click();
      await correctionModal.getByRole('button', { name: 'この内容で説明を保存する' }).click();
      await expect(correctionModal).toBeHidden();
      await expect(detailDialog.getByText('修正後のひとこと要約')).toBeVisible();
    });

    await test.step('3. 相場目安再推定フロー', async () => {
      await detailDialog.getByRole('button', { name: '再推定' }).click();
      const priceModal = page.getByRole('dialog', { name: '相場目安を再推定' });
      await expect(priceModal).toBeVisible();
      await priceModal.getByRole('button', { name: 'プロンプトをコピーして次へ' }).click();

      const pricePrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(pricePrompt).toContain('手編集優先テスト銘酒');
      expect(pricePrompt).not.toContain('9876');
      expect(pricePrompt).not.toContain('非公開テスト酒屋');
      expect(pricePrompt).not.toContain('非公開テスト感想メモ');

      const priceJson = JSON.stringify({
        status: 'ok',
        referencePrice: {
          estimatedPriceYen: 4200,
          estimationBasis: 'inferred',
          note: '720ml 公式定価から推測',
        },
      });
      await priceModal.locator('#reference-price-json-input').fill(priceJson);
      await priceModal.getByRole('button', { name: '推定結果を確認する' }).click();
      await priceModal.getByRole('button', { name: 'この相場目安を保存する' }).click();
      await expect(priceModal).toBeHidden();
      await expect(detailDialog.getByText('¥4,200')).toBeVisible();

      await expect(page.getByRole('dialog')).toHaveCount(1);
      await detailDialog.getByRole('button', { name: '閉じる', exact: true }).first().click();
      await expect(detailDialog).toBeHidden();
    });

    await test.step('4. 食事に合うお酒の相談（読み取り専用）', async () => {
      await page.getByRole('button', { name: '食事に合う酒を相談' }).click();
      const pairingModal = page.getByRole('dialog', { name: '食事に合うお酒を相談' });
      await expect(pairingModal).toBeVisible();
      await pairingModal.locator('#pairing-meal-input').fill('焼き鳥と冷奴');
      await pairingModal.getByRole('button', { name: 'プロンプトをコピー' }).click();
      await expect(
        pairingModal.getByText(/プロンプトをコピーしました/)
      ).toBeVisible();

      const pairingPrompt = await page.evaluate(() => navigator.clipboard.readText());
      expect(pairingPrompt).toContain('焼き鳥と冷奴');
      expect(pairingPrompt).toContain('手編集優先テスト銘酒');
      expect(pairingPrompt).not.toContain('9876');
      expect(pairingPrompt).not.toContain('非公開テスト酒屋');
      expect(pairingPrompt).not.toContain('非公開テスト感想メモ');
    });

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('複数本まとめて取り込みと cropBox 切り抜き写真保存が動作すること', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await page.goto('/');
    await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();

    const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
    const groupPhotoBuffer = await createSyntheticExifJpegBuffer(page, 1000, 600, 'BatchMockExif');
    await createModal.locator('input[type="file"][multiple]').setInputFiles({
      name: 'batch-bottles.jpg',
      mimeType: 'image/jpeg',
      buffer: groupPhotoBuffer,
    });
    await expect(createModal.getByText('1 / 10枚')).toBeVisible();

    await createModal.getByRole('button', { name: /複数本まとめて/ }).click();
    await createModal.getByRole('button', { name: '相談プロンプトをコピー' }).click();
    const batchPrompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(batchPrompt).toContain('cropBox');

    const batchJson = JSON.stringify([
      {
        name: '一括テスト日本酒A',
        category: '日本酒',
        abv: 15,
        volumeMl: 720,
        cropBox: { ymin: 50, xmin: 50, ymax: 950, xmax: 450 },
      },
      {
        name: '一括テストウイスキーB',
        category: 'ウイスキー',
        abv: 43,
        volumeMl: 700,
        cropBox: { ymin: 50, xmin: 550, ymax: 950, xmax: 950 },
      },
    ]);
    await createModal.getByPlaceholder(/"name": "銘柄名"/).fill(batchJson);
    await createModal.getByRole('button', { name: '結果JSONを取り込む' }).click();

    const batchModal = page.getByRole('dialog', { name: '複数銘柄の一括取り込み' });
    await expect(batchModal).toBeVisible();
    const submitBatchBtn = batchModal.getByRole('button', { name: '選択した 2 本を一括登録する' });
    await expect(submitBatchBtn).toBeEnabled();
    await submitBatchBtn.click();
    await expect(batchModal).toBeHidden();
    await expect(createModal).toBeHidden();

    await expect(page.getByRole('button', { name: /一括テスト日本酒A/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /一括テストウイスキーB/ })).toBeVisible();

    const snapshot = await readIdbSnapshot(page);
    const bottleA = snapshot.bottles.find((b) => b.name === '一括テスト日本酒A');
    const bottleB = snapshot.bottles.find((b) => b.name === '一括テストウイスキーB');
    expect(bottleA?.photoIds).toHaveLength(1);
    expect(bottleB?.photoIds).toHaveLength(1);
    expect(bottleA?.photoIds[0]).not.toBe(bottleB?.photoIds[0]);

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

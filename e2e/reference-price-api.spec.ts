import { test, expect } from '@playwright/test';
import { LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY } from '../src/storage/geminiSettingsStorage';
import { installStrictNetworkGuard } from './helpers/testEnv';

const LEGACY_DUMMY_KEY = 'test-e2e-legacy-refprice-key-0001';

test.describe('相場目安再推定（案 B: コピー方式専用・BYOK 廃止）E2E', () => {
  test('旧キーが残留していても自動削除され、相場再推定モーダルはコピー方式のみで API ボタンがないこと', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installStrictNetworkGuard(page, blockedUrls);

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

    await page.goto('/');
    expect(
      await page.evaluate((k) => localStorage.getItem(k), LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY)
    ).toBeNull();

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
});

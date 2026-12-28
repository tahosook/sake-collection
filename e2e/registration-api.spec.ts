import { test, expect } from '@playwright/test';
import { LEGACY_GEMINI_API_SETTINGS_STORAGE_KEY } from '../src/storage/geminiSettingsStorage';
import { installStrictNetworkGuard } from './helpers/testEnv';

const LEGACY_DUMMY_KEY = 'test-e2e-legacy-register-key-0001';

test.describe('登録用 Gemini 相談（案 B: コピー方式専用・BYOK 廃止）E2E', () => {
  test('旧キーが残留していても自動削除され、登録モーダルはコピー方式のみで API ボタン・キー入力欄がないこと', async ({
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
    await expect(createModal).toBeVisible();
    await expect(createModal.getByRole('tab', { name: 'アプリ内で相談（API）' })).toHaveCount(0);
    await expect(createModal.getByRole('button', { name: 'APIで相談' })).toHaveCount(0);
    await expect(createModal.getByPlaceholder(/API キー/)).toHaveCount(0);
    await expect(createModal.getByRole('button', { name: '相談プロンプトをコピー' })).toBeVisible();

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

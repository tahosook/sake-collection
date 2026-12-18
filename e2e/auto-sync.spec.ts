import { test, expect, Page } from '@playwright/test';
import {
  installStrictNetworkGuard,
  MOCK_GAS_URL,
  readIdbSnapshot,
} from './helpers/testEnv';
import type { BottleRecord, PhotoSyncMeta } from '../src/types/sake';

async function dispatchVisibilityChange(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((nextState) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => nextState,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

test.describe('低頻度自動同期ブラウザ結合 E2E', () => {
  test('サンプルデータ読込中・設定未保存時は visibilitychange で同期通信が一切発火しないこと', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const gasActions: string[] = [];

    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls, {
      mockGasHandler: async (route) => {
        const body = JSON.parse(route.request().postData() ?? '{}') as { action?: string };
        if (body.action) gasActions.push(body.action);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
      },
    });

    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'お酒のコレクションがありません' })
    ).toBeVisible();

    // 設定未保存状態での visibilitychange
    await dispatchVisibilityChange(page, 'hidden');
    await dispatchVisibilityChange(page, 'visible');

    // サンプルデータ読込後に手動接続設定を保存しても、サンプル状態では自動同期しない
    await page.getByRole('button', { name: /受入確認用サンプルデータを読み込む/ }).click();
    await expect(page.getByRole('button', { name: /純米大吟醸 鳳凰/ })).toBeVisible();

    const nav = page.getByRole('navigation', { name: '主要ナビゲーション' });
    await nav.getByRole('button', { name: 'データ管理' }).click();
    await page.getByRole('button', { name: /同期設定・バックアップ・初期化を開く/ }).click();
    await page.locator('#gas-url-input').fill(MOCK_GAS_URL);
    await page.locator('#passphrase-input').fill('mock-passphrase-e2e');
    await page.getByRole('button', { name: '設定を保存' }).click();
    await expect(page.getByText('接続可能')).toBeVisible();

    await dispatchVisibilityChange(page, 'hidden');
    await dispatchVisibilityChange(page, 'visible');
    await page.waitForTimeout(200);

    expect(gasActions).toEqual([]);
    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('設定保存済み・dirty 時の background Push 成功と失敗時非ブロック＋5分クールダウンを検証すること', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    const recordedActions: string[] = [];
    let shouldFailSync = false;

    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls, {
      mockGasHandler: async (route) => {
        const reqBody = JSON.parse(route.request().postData() ?? '{}') as {
          action?: string;
          bottles?: BottleRecord[];
          photoMetas?: PhotoSyncMeta[];
        };
        if (reqBody.action) {
          recordedActions.push(reqBody.action);
        }

        if (shouldFailSync) {
          await route.fulfill({
            status: 500,
            contentType: 'text/plain',
            body: 'Mock server error',
          });
          return;
        }

        if (reqBody.action === 'sync_metadata') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              bottles: reqBody.bottles ?? [],
              photoMetas: reqBody.photoMetas ?? [],
              photosToUpload: [],
              syncedAt: '2026-12-18T14:30:00.000Z',
            }),
          });
          return;
        }

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, serverTime: '2026-12-18T14:30:00.000Z' }),
        });
      },
    });

    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'お酒のコレクションがありません' })
    ).toBeVisible();

    // 1. 先に手動接続設定を保存（この時点ではボトル 0 件・dirty=false）
    const nav = page.getByRole('navigation', { name: '主要ナビゲーション' });
    await nav.getByRole('button', { name: 'データ管理' }).click();
    await page.getByRole('button', { name: /同期設定・バックアップ・初期化を開く/ }).click();
    await page.locator('#gas-url-input').fill(MOCK_GAS_URL);
    await page.locator('#passphrase-input').fill('mock-passphrase-e2e');
    await page.getByRole('button', { name: '設定を保存' }).click();
    await expect(page.getByText('接続可能')).toBeVisible();

    // 2. ボトルを新規登録して syncDirty=true を発生させる
    await nav.getByRole('button', { name: '登録' }).click();
    const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
    await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('自動同期検証ボトル1');
    await createModal.getByRole('button', { name: '登録する' }).click();
    await expect(createModal).toBeHidden();

    // 新規登録後に自動で開く詳細モーダルを閉じる
    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
    await expect(detailDialog).toBeVisible();
    await detailDialog.getByRole('button', { name: '閉じる' }).first().click();
    await expect(detailDialog).toBeHidden();

    const dirtySnapshot = await readIdbSnapshot(page);
    expect(dirtySnapshot.meta.syncDirty).toBe(true);

    // 3. visibilitychange(hidden) でバックグラウンド Push が 1 回実行され syncDirty がクリアされる
    const syncMetadataPromise = page.waitForResponse(
      (res) => res.url() === MOCK_GAS_URL && res.status() === 200
    );
    await dispatchVisibilityChange(page, 'hidden');
    await syncMetadataPromise;

    await expect
      .poll(async () => {
        const snap = await readIdbSnapshot(page);
        return {
          syncDirty: snap.meta.syncDirty,
          lastSyncAt: snap.meta.lastSyncAt,
        };
      })
      .toEqual({
        syncDirty: false,
        lastSyncAt: '2026-12-18T14:30:00.000Z',
      });
    expect(recordedActions).toEqual(['sync_metadata']);

    // 4. 2本目登録後、サーバー失敗時は UI をブロックせず syncDirty を維持し 5 分クールダウンへ入る
    shouldFailSync = true;
    await nav.getByRole('button', { name: '登録' }).click();
    await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('自動同期検証ボトル2');
    await createModal.getByRole('button', { name: '登録する' }).click();
    await expect(createModal).toBeHidden();
    await expect(detailDialog).toBeVisible();
    await detailDialog.getByRole('button', { name: '閉じる' }).first().click();
    await expect(detailDialog).toBeHidden();

    const failedResponsePromise = page.waitForResponse(
      (res) => res.url() === MOCK_GAS_URL && res.status() === 500
    );
    await dispatchVisibilityChange(page, 'hidden');
    await failedResponsePromise;

    // UI 操作がブロックされていないこと（アラートダイアログ等が出ていないこと）
    await expect(page.getByRole('button', { name: /自動同期検証ボトル2/ })).toBeVisible();
    const afterFailSnapshot = await readIdbSnapshot(page);
    expect(afterFailSnapshot.meta.syncDirty).toBe(true);
    expect(recordedActions).toEqual(['sync_metadata', 'sync_metadata']);

    // クールダウン中は直後の visibilitychange(hidden) でも再送しない
    await dispatchVisibilityChange(page, 'hidden');
    await page.waitForTimeout(200);
    expect(recordedActions).toEqual(['sync_metadata', 'sync_metadata']);

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

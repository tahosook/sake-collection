import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { installStrictNetworkGuard, readIdbSnapshot } from './helpers/testEnv';

test.describe('主要コレクションフロー E2E', () => {
  test('サンプル投入→検索/フィルタ→まとめ表示→詳細状態遷移・また買いたい→飲んだ記録/手放した酒タブ確認', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'お酒のコレクションがありません' })
    ).toBeVisible();

    // サンプルデータ投入
    await page.getByRole('button', { name: /受入確認用サンプルデータを読み込む/ }).click();
    const hououCard = page.getByRole('button', { name: /純米大吟醸 鳳凰/ });
    await expect(hououCard).toBeVisible();

    // 検索と状態/種類フィルタ
    const searchInput = page.getByPlaceholder('銘柄名、蔵元、産地、品種などで検索...');
    await searchInput.fill('鳳凰');
    await expect(hououCard).toBeVisible();
    await page.getByRole('button', { name: '検索キーワードをクリア' }).click();

    await page.getByRole('button', { name: '未開封のみ' }).click();
    await expect(page.getByText('絞り込み中')).toBeVisible();
    await page.getByRole('button', { name: 'すべての状態' }).click();

    await page.getByRole('button', { name: 'ワイン', exact: true }).click();
    await expect(hououCard).toBeHidden();
    await page.getByRole('button', { name: 'すべての種類' }).click();
    await expect(hououCard).toBeVisible();

    // グループシート→詳細（#2 未開封個体）→「飲み切り」＋「また買いたい」
    await hououCard.click();
    const groupDialog = page.getByRole('dialog', { name: '同一銘柄の個別一覧' });
    await expect(groupDialog).toBeVisible();
    await groupDialog.locator('button').filter({ hasText: '#2' }).click();

    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
    await expect(detailDialog).toBeVisible();
    await detailDialog.getByRole('button', { name: '「また買いたい」に登録' }).click();
    await expect(
      detailDialog.getByRole('button', { name: '「また買いたい」を取り消す' })
    ).toBeVisible();

    await detailDialog.getByRole('button', { name: '状態を変更する' }).click();
    await detailDialog.getByRole('button', { name: '飲み切り' }).click();
    await detailDialog.getByRole('button', { name: '状態の変更を保存する' }).click();
    await expect(detailDialog.getByText('飲み切り日').first()).toBeVisible();

    await detailDialog.getByRole('button', { name: '閉じる', exact: true }).first().click();
    await expect(detailDialog).toBeHidden();
    await expect(groupDialog).toBeHidden();

    // 飲んだ記録タブ＋「また買いたいのみ」＋「手放した酒」切り替え
    const nav = page.getByRole('navigation', { name: '主要ナビゲーション' });
    await nav.getByRole('button', { name: /飲んだ記録/ }).click();
    await page.getByRole('button', { name: /また買いたいのみ/ }).click();
    await expect(page.getByRole('button', { name: /純米大吟醸 鳳凰/ })).toBeVisible();

    await page.getByRole('button', { name: /手放した酒/ }).click();
    await expect(page.getByText('手放した日:').first()).toBeVisible();

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('まとめて開封・本数直接調整フローが単一操作で整合更新されること', async ({ page }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await page.goto('/');
    await page.getByRole('button', { name: /受入確認用サンプルデータを読み込む/ }).click();
    await expect(page.getByRole('button', { name: /純米大吟醸 鳳凰/ })).toBeVisible();

    // まとめて開封
    await page.getByRole('button', { name: 'まとめて開封' }).click();
    const selectAllBtn = page.getByRole('button', { name: /表示中の未開封を全選択/ });
    await expect(selectAllBtn).toBeVisible();
    await selectAllBtn.click();

    const bulkActionBar = page.getByRole('region', { name: 'まとめて開封操作バー' });
    await bulkActionBar.getByRole('button', { name: /本を開封済みにする/ }).click();

    const bulkConfirmModal = page.getByRole('dialog', { name: 'まとめて開封の確認' });
    await expect(bulkConfirmModal).toBeVisible();
    await bulkConfirmModal.getByRole('button', { name: /本を開封済みにする/ }).click();
    await expect(bulkConfirmModal).toBeHidden();

    // 本数直接調整: 鳳凰グループを +1 本
    await page.getByRole('button', { name: /純米大吟醸 鳳凰/ }).click();
    const groupDialog = page.getByRole('dialog', { name: '同一銘柄の個別一覧' });
    await expect(groupDialog).toBeVisible();
    await expect(groupDialog.getByText('全2本')).toBeVisible();

    await groupDialog.getByRole('button', { name: '本数を調整' }).click();
    const countModal = page.getByRole('dialog', { name: '本数の調整' });
    await expect(countModal).toBeVisible();
    await countModal.getByRole('button', { name: '持っている本数を増やす' }).click();
    await expect(countModal.getByText(/新規ボトルを 1本 追加/)).toBeVisible();
    await countModal.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(countModal).toBeHidden();

    await expect(groupDialog.getByText('全3本')).toBeVisible();
    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('手動登録・編集・バックアップ書き出し→全初期化→確認モーダル付き復元が一貫動作すること', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'お酒のコレクションがありません' })
    ).toBeVisible();

    // 手動登録
    await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();
    const createModal = page.getByRole('dialog', { name: 'お酒の登録' });
    await expect(createModal).toBeVisible();
    await createModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('E2E手入力純米酒');
    await createModal.getByPlaceholder('例: 720', { exact: true }).fill('720');
    await createModal.getByPlaceholder('例: 15.5', { exact: true }).fill('15');
    await createModal.getByRole('button', { name: '登録する' }).click();
    await expect(createModal).toBeHidden();

    // 新規登録後は自動で詳細モーダルが開く (navigateAfterRegister)
    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByRole('heading', { name: 'E2E手入力純米酒' })).toBeVisible();

    // 編集
    await detailDialog.getByRole('button', { name: '編集' }).click();

    const editModal = page.getByRole('dialog', { name: 'お酒の編集' });
    await expect(editModal).toBeVisible();
    await editModal.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('E2E手入力純米酒 改');
    await editModal.getByRole('button', { name: '更新を保存' }).click();
    await expect(editModal).toBeHidden();
    await expect(detailDialog.getByRole('heading', { name: 'E2E手入力純米酒 改' })).toBeVisible();
    await detailDialog.getByRole('button', { name: '閉じる' }).first().click();

    // データ管理: バックアップ書き出し
    const nav = page.getByRole('navigation', { name: '主要ナビゲーション' });
    await nav.getByRole('button', { name: 'データ管理' }).click();
    await page.getByRole('button', { name: /同期設定・バックアップ・初期化を開く/ }).click();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'バックアップを書き出す（JSON）' }).click(),
    ]);
    const backupPath = await download.path();
    expect(backupPath).not.toBeNull();
    const backupRaw = fs.readFileSync(backupPath!, 'utf8');
    const parsedBackup = JSON.parse(backupRaw) as {
      schemaVersion: number;
      bottles: Array<{ name: string }>;
    };
    expect(parsedBackup.schemaVersion).toBe(1);
    expect(parsedBackup.bottles.some((b) => b.name === 'E2E手入力純米酒 改')).toBe(true);

    // 全初期化
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '全データを削除して初期化' }).click();
    await expect(page.getByText('データベース内の全データを削除しました。')).toBeVisible();

    const afterClear = await readIdbSnapshot(page);
    expect(afterClear.bottles).toHaveLength(0);

    // バックアップ読み込み → 確認モーダル時点では未反映 → 確定後に復元
    const fileInput = page.locator('input[type="file"][accept=".json,application/json"]');
    await fileInput.setInputFiles({
      name: 'e2e-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(backupRaw, 'utf8'),
    });

    const restoreHeading = page.getByRole('heading', { name: 'バックアップを復元しますか？' });
    await expect(restoreHeading).toBeVisible();

    const beforeConfirm = await readIdbSnapshot(page);
    expect(beforeConfirm.bottles).toHaveLength(0);

    await page.getByRole('button', { name: 'この内容で復元する' }).click();
    await expect(restoreHeading).toBeHidden();

    await nav.getByRole('button', { name: /家にある酒/ }).click();
    await expect(page.getByRole('button', { name: /E2E手入力純米酒 改/ })).toBeVisible();

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

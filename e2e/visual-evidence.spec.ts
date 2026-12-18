import fs from 'node:fs';
import path from 'node:path';
import { test, expect, Page } from '@playwright/test';

type VisualScreenId =
  | 'inventory-empty'
  | 'inventory-sample'
  | 'group-sheet'
  | 'bottle-detail'
  | 'history-list'
  | 'register-modal'
  | 'data-management';

type VisualViewportId = 'mobile-390x844' | 'desktop-1280x800';

interface VisualEvidenceEntry {
  screenId: VisualScreenId;
  viewport: VisualViewportId;
  fileName: string;
  status: 'captured' | 'failed';
  width: number;
  height: number;
  byteSize: number;
}

interface VisualEvidenceManifest {
  schemaVersion: 1;
  generatedAt: string;
  entries: VisualEvidenceEntry[];
}

const VIEWPORTS: ReadonlyArray<{ id: VisualViewportId; width: number; height: number }> = [
  { id: 'mobile-390x844', width: 390, height: 844 },
  { id: 'desktop-1280x800', width: 1280, height: 800 },
];

const OUTPUT_DIR = path.resolve(process.cwd(), 'visual-evidence-output');
const MANIFEST_PATH = path.join(OUTPUT_DIR, 'evidence-manifest.json');
const ALLOWED_LOCAL_ORIGIN = 'http://127.0.0.1:4173';

const capturedEntries: VisualEvidenceEntry[] = [];

function readPngDimensions(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 24) {
    throw new Error('Captured PNG buffer is smaller than 24 bytes');
  }
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSignature.length; i++) {
    if (buffer[i] !== pngSignature[i]) {
      throw new Error('Captured file does not start with valid PNG signature');
    }
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

async function installNetworkGuard(page: Page, blockedUrls: string[]): Promise<void> {
  await page.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    let parsed: URL;
    try {
      parsed = new URL(reqUrl);
    } catch {
      blockedUrls.push(reqUrl);
      await route.abort('blockedbyclient');
      return;
    }

    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
      await route.continue();
      return;
    }

    if (parsed.origin !== ALLOWED_LOCAL_ORIGIN) {
      blockedUrls.push(reqUrl);
      await route.abort('blockedbyclient');
      return;
    }

    if (parsed.pathname === '/api/sync-config') {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({ ok: false, error: 'Local visual evidence mode' }),
      });
      return;
    }

    await route.continue();
  });
}

async function captureScreen(
  page: Page,
  screenId: VisualScreenId,
  viewportId: VisualViewportId
): Promise<void> {
  const fileName = `${screenId}-${viewportId}.png`;
  const filePath = path.join(OUTPUT_DIR, fileName);
  const buffer = await page.screenshot({
    path: filePath,
    animations: 'disabled',
  });
  const { width, height } = readPngDimensions(buffer);
  capturedEntries.push({
    screenId,
    viewport: viewportId,
    fileName,
    status: 'captured',
    width,
    height,
    byteSize: buffer.byteLength,
  });
}

test.describe('Visual Evidence Capture', () => {
  test.beforeAll(() => {
    fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    capturedEntries.length = 0;
  });

  test.afterAll(() => {
    const manifest: VisualEvidenceManifest = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      entries: capturedEntries,
    };
    fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  });

  for (const vp of VIEWPORTS) {
    test(`capture main screens on ${vp.id}`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });
      const page = await context.newPage();
      const blockedUrls: string[] = [];
      const pageErrors: string[] = [];

      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      await installNetworkGuard(page, blockedUrls);

      try {
        await page.goto('/');

        // 1. 空コレクション初期状態
        await expect(
          page.getByRole('heading', { name: 'お酒のコレクションがありません' })
        ).toBeVisible();
        await captureScreen(page, 'inventory-empty', vp.id);

        // 2. サンプルデータ読み込み後の一覧
        await page.getByRole('button', { name: /受入確認用サンプルデータを読み込む/ }).click();
        const hououCard = page.getByRole('button', { name: /純米大吟醸 鳳凰/ });
        await expect(hououCard).toBeVisible();
        await captureScreen(page, 'inventory-sample', vp.id);

        // 3. 同一銘柄グループシート
        await hououCard.click();
        const groupDialog = page.getByRole('dialog', { name: '同一銘柄の個別一覧' });
        await expect(groupDialog).toBeVisible();
        await captureScreen(page, 'group-sheet', vp.id);

        // 4. ボトル詳細モーダル
        await groupDialog.locator('button').filter({ hasText: '#1' }).click();
        const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
        await expect(detailDialog).toBeVisible();
        await captureScreen(page, 'bottle-detail', vp.id);

        await detailDialog.getByRole('button', { name: '閉じる' }).first().click();
        await expect(detailDialog).toBeHidden();
        await groupDialog.getByRole('button', { name: '閉じる' }).first().click();
        await expect(groupDialog).toBeHidden();

        const nav = page.getByRole('navigation', { name: '主要ナビゲーション' });

        // 5. 飲んだ記録タブ
        await nav.getByRole('button', { name: /飲んだ記録/ }).click();
        await expect(page.getByRole('button', { name: /手放した酒/ })).toBeVisible();
        await captureScreen(page, 'history-list', vp.id);

        // 6. 登録モーダル
        await nav.getByRole('button', { name: '登録' }).click();
        const registerDialog = page.getByRole('dialog', { name: 'お酒の登録' });
        await expect(registerDialog).toBeVisible();
        await captureScreen(page, 'register-modal', vp.id);

        await registerDialog.getByRole('button', { name: '閉じる' }).first().click();
        await expect(registerDialog).toBeHidden();

        // 7. データ管理タブ
        await nav.getByRole('button', { name: 'データ管理' }).click();
        await expect(
          page.getByRole('heading', { name: '現在のコレクション状況' })
        ).toBeVisible();
        await captureScreen(page, 'data-management', vp.id);

        expect(blockedUrls).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

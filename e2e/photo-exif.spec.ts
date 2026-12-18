import { test, expect } from '@playwright/test';
import {
  computeBufferSha256Hex,
  createSyntheticExifJpegBuffer,
  decodePhotoDataUrl,
  hasJpegApp1Marker,
  installStrictNetworkGuard,
  readIdbSnapshot,
} from './helpers/testEnv';

test.describe('写真アップロード・EXIF 除去・代表写真・削除整合 E2E', () => {
  test('APP1/EXIF 入り合成 JPEG のリサイズ・JPEG 再エンコード・EXIF 完全除去・代表指定と削除整合を検証すること', async ({
    page,
  }) => {
    const blockedUrls: string[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await installStrictNetworkGuard(page, blockedUrls);

    await page.goto('/');
    await page.getByRole('button', { name: '最初のお酒を手入力登録する' }).click();

    const formDialog = page.getByRole('dialog', { name: 'お酒の登録' });
    await expect(formDialog).toBeVisible();

    const exifMarker1 = 'MockCam1_GPS_35_6812_139_7671';
    const exifMarker2 = 'MockCam2_GPS_34_6937_135_5023';
    const oversizedExifJpeg = await createSyntheticExifJpegBuffer(page, 2400, 1200, exifMarker1);
    const normalExifJpeg = await createSyntheticExifJpegBuffer(page, 800, 1000, exifMarker2);

    // 事前チェック: 入力画像自体には APP1/EXIF マーカーが確かに存在する
    expect(hasJpegApp1Marker(oversizedExifJpeg)).toBe(true);
    expect(oversizedExifJpeg.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(true);
    expect(oversizedExifJpeg.includes(Buffer.from(exifMarker1, 'utf8'))).toBe(true);

    // 写真2枚を追加
    const addFileInput = formDialog.locator('input[type="file"][multiple]');
    await addFileInput.setInputFiles([
      { name: 'mock-oversized-exif.jpg', mimeType: 'image/jpeg', buffer: oversizedExifJpeg },
      { name: 'mock-normal-exif.jpg', mimeType: 'image/jpeg', buffer: normalExifJpeg },
    ]);

    await expect(formDialog.getByText('2 / 10枚')).toBeVisible();

    // 2枚目を代表写真に指定
    await formDialog.getByRole('button', { name: '代表にする' }).click();

    await formDialog.getByPlaceholder('例: 獺祭 純米大吟醸45').fill('EXIF除去検証ボトル');
    await formDialog.getByRole('button', { name: '登録する' }).click();
    await expect(formDialog).toBeHidden();

    // IndexedDB 上の BottleRecord / PhotoRecord バイナリ検証
    const snapshotAfterCreate = await readIdbSnapshot(page);
    const bottle = snapshotAfterCreate.bottles.find((b) => b.name === 'EXIF除去検証ボトル');
    expect(bottle).toBeDefined();
    expect(bottle!.photoIds).toHaveLength(2);
    expect(bottle!.primaryPhotoId).toBe(bottle!.photoIds[1]);

    const firstPhoto = snapshotAfterCreate.photos.find((p) => p.id === bottle!.photoIds[0]);
    const secondPhoto = snapshotAfterCreate.photos.find((p) => p.id === bottle!.photoIds[1]);
    expect(firstPhoto).toBeDefined();
    expect(secondPhoto).toBeDefined();

    // 1枚目: 2400x1200 -> 長辺 1600px (1600x800) へリサイズ
    expect(firstPhoto!.width).toBe(1600);
    expect(firstPhoto!.height).toBe(800);
    // 2枚目: 800x1000 -> 拡大なし
    expect(secondPhoto!.width).toBe(800);
    expect(secondPhoto!.height).toBe(1000);

    for (const [photo, marker] of [
      [firstPhoto!, exifMarker1],
      [secondPhoto!, exifMarker2],
    ] as const) {
      expect(photo.mimeType).toBe('image/jpeg');
      const decodedBytes = decodePhotoDataUrl(photo.dataUrl);
      expect(decodedBytes.length).toBe(photo.byteSize);
      expect(computeBufferSha256Hex(decodedBytes)).toBe(photo.contentHash);
      // EXIF / APP1 / GPS 文字列が完全に除去されていること
      expect(hasJpegApp1Marker(decodedBytes)).toBe(false);
      expect(decodedBytes.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false);
      expect(decodedBytes.includes(Buffer.from(marker, 'utf8'))).toBe(false);
    }

    // 新規登録後に自動で開いている詳細モーダルから編集で写真1枚削除し、IndexedDB の孤立写真が残らないことを確認
    const detailDialog = page.getByRole('dialog', { name: 'ボトル詳細' });
    await expect(detailDialog).toBeVisible();
    await detailDialog.getByRole('button', { name: '編集' }).click();

    const editDialog = page.getByRole('dialog', { name: 'お酒の編集' });
    await expect(editDialog.getByText('2 / 10枚')).toBeVisible();
    await editDialog.getByRole('button', { name: '写真 1 を削除' }).click();
    await expect(editDialog.getByText('1 / 10枚')).toBeVisible();
    await editDialog.getByRole('button', { name: '更新を保存' }).click();
    await expect(editDialog).toBeHidden();

    const snapshotAfterDelete = await readIdbSnapshot(page);
    const updatedBottle = snapshotAfterDelete.bottles.find((b) => b.id === bottle!.id);
    expect(updatedBottle?.photoIds).toEqual([secondPhoto!.id]);
    expect(updatedBottle?.primaryPhotoId).toBe(secondPhoto!.id);
    const remainingBottlePhotos = snapshotAfterDelete.photos.filter(
      (p) => p.bottleId === bottle!.id
    );
    expect(remainingBottlePhotos.map((p) => p.id)).toEqual([secondPhoto!.id]);

    expect(blockedUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

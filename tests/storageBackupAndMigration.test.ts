import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  closeDb,
  clearDatabase,
  getAllBottles,
  getBottle,
  saveBottle,
  deleteBottle,
  getAllPhotos,
  getPhoto,
  countPhotos,
  getMeta,
  exportBackupData,
  exportBackupBlob,
  importBackupData,
  loadSampleData,
  saveBottleWithPhotos,
  getPendingDeletedPhotos,
  saveSyncDownloadCache,
  getSyncDownloadCache,
} from '../src/storage/db';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import { createNewBottle } from '../src/domain/bottleUtils';
import { validateBackupData } from '../src/domain/validation';
import { BottleRecord, BackupData, PhotoRecord } from '../src/types/sake';

describe('storage バックアップ・復元・移行整合性 テスト', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(() => {
    closeDb();
  });

  describe('バックアップの書き出しと読み込み (往復の整合性)', () => {
    it('バックアップ書き出しにより論理削除済みも含むデータが出力され、削除ボトルの写真参照が正規化されること', async () => {
      await loadSampleData();

      // 1件論理削除（SAMPLE_BOTTLES[0] には写真が2枚紐づいている）
      const targetBottle = SAMPLE_BOTTLES[0]!;
      await deleteBottle(targetBottle.id);

      const backup = await exportBackupData();
      expect(backup.schemaVersion).toBe(1);
      expect(backup.exportedAt).toBeDefined();
      expect(backup.bottles).toHaveLength(SAMPLE_BOTTLES.length);
      // 削除されたボトルの写真は物理削除されるため、残りの有効な写真のみが出力される
      expect(backup.photos).toHaveLength(SAMPLE_PHOTOS.length - 2);

      // 論理削除されたボトルも含まれており、photoIds: [] と primaryPhotoId: null に正規化されていること
      const deletedInBackup = backup.bottles.find((b) => b.id === targetBottle.id);
      expect(deletedInBackup?.deleted).toBe(true);
      expect(deletedInBackup?.photoIds).toEqual([]);
      expect(deletedInBackup?.primaryPhotoId).toBeNull();

      // 直後のバックアップ検証が厳格に成功すること
      const valRes = validateBackupData(backup);
      expect(valRes.success).toBe(true);

      const lastBackupAt = await getMeta('lastBackupAt');
      expect(lastBackupAt).toBe(backup.exportedAt);
    });

    it('同期前（削除直後）のストレージ検証: 未同期写真は物理削除のみ、同期済み写真は pendingDeletedPhotos に退避されること', async () => {
      // 1. 未同期写真を持つボトル
      const unsyncedPhotoId = '22222222-0001-4000-8000-000000000001';
      const bottle1 = createNewBottle({ name: '未同期写真酒', category: '日本酒', photoIds: [unsyncedPhotoId] });
      const photo1: PhotoRecord = {
        id: unsyncedPhotoId,
        bottleId: bottle1.id,
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_PHOTOS[0]!.dataUrl,
        width: 400,
        height: 500,
        byteSize: 144,
        contentHash: 'hash-unsynced-1',
        driveFileId: null, // 未同期
        createdAt: '2026-11-10T10:00:00.000Z',
        updatedAt: '2026-11-10T10:00:00.000Z',
        deleted: false,
      };
      await saveBottleWithPhotos(bottle1, [photo1]);

      // 2. 同期済み写真を持つボトル
      const syncedPhotoId = '22222222-0002-4000-8000-000000000002';
      const bottle2 = createNewBottle({ name: '同期済み写真酒', category: '日本酒', photoIds: [syncedPhotoId] });
      const photo2: PhotoRecord = {
        id: syncedPhotoId,
        bottleId: bottle2.id,
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_PHOTOS[1]!.dataUrl,
        width: 400,
        height: 500,
        byteSize: 144,
        contentHash: 'hash-synced-2',
        driveFileId: 'drive-file-id-abc', // 同期済み
        createdAt: '2026-11-10T10:00:00.000Z',
        updatedAt: '2026-11-10T10:00:00.000Z',
        deleted: false,
      };
      await saveBottleWithPhotos(bottle2, [photo2]);

      // bottle1 (未同期) を削除
      await deleteBottle(bottle1.id);
      expect((await getBottle(bottle1.id))?.deleted).toBe(true);
      expect((await getBottle(bottle1.id))?.photoIds).toEqual([]);
      expect(await getPhoto(unsyncedPhotoId)).toBeUndefined();
      // 未同期写真は pendingDeletedPhotos に残らない
      const pendingAfterB1 = await getPendingDeletedPhotos();
      expect(pendingAfterB1).toHaveLength(0);

      // bottle2 (同期済み) を削除
      await deleteBottle(bottle2.id);
      expect((await getBottle(bottle2.id))?.deleted).toBe(true);
      expect((await getBottle(bottle2.id))?.photoIds).toEqual([]);
      expect(await getPhoto(syncedPhotoId)).toBeUndefined();
      // 同期済み写真は pendingDeletedPhotos に記録される
      const pendingAfterB2 = await getPendingDeletedPhotos();
      expect(pendingAfterB2).toHaveLength(1);
      expect(pendingAfterB2[0]?.id).toBe(syncedPhotoId);
      expect(pendingAfterB2[0]?.deleted).toBe(true);

      // 削除直後にバックアップを書き出して検証
      const backup = await exportBackupData();
      const valRes = validateBackupData(backup);
      expect(valRes.success).toBe(true);
    });

    it('正常なバックアップデータを完全に復元できること（往復整合性）', async () => {
      // 1. サンプルデータをロードしてエクスポート
      await loadSampleData();
      const exportedBackup = await exportBackupData();

      // 2. データベースをクリア
      await clearDatabase();
      expect(await getAllBottles(true)).toHaveLength(0);
      expect(await getAllPhotos(true)).toHaveLength(0);

      // 3. インポート実行
      const importResult = await importBackupData(exportedBackup);
      expect(importResult.success).toBe(true);
      if (importResult.success) {
        expect(importResult.count.bottles).toBe(SAMPLE_BOTTLES.length);
        expect(importResult.count.photos).toBe(SAMPLE_PHOTOS.length);
      }

      // 4. 復元後のデータ検証
      const restoredBottles = await getAllBottles(true);
      const restoredPhotos = await getAllPhotos(true);
      expect(restoredBottles).toHaveLength(SAMPLE_BOTTLES.length);
      expect(restoredPhotos).toHaveLength(SAMPLE_PHOTOS.length);

      // JSON 文字列形式でもインポートできること
      const jsonStr = JSON.stringify(exportedBackup);
      const strImportResult = await importBackupData(jsonStr);
      expect(strImportResult.success).toBe(true);
    });

    it('不正なバックアップ読み込み時にアトミックに拒否され既存データが保護されること', async () => {
      // 1. 最初にある正常なデータを投入
      const initialBottle = createNewBottle({
        name: '保護されるべき初期データ',
        category: '日本酒',
      });
      await saveBottle(initialBottle);

      // 2. 破損したバックアップデータを用意（未開封なのに開封日が入っている不正データ）
      const corruptedBackup: BackupData = {
        schemaVersion: 1,
        exportedAt: '2026-11-08T12:00:00.000Z',
        bottles: [
          {
            ...SAMPLE_BOTTLES[0]!,
            status: 'unopened',
            openedDate: '2026-10-01', // 不正
          } as BottleRecord,
        ],
        photos: [],
      };

      // 3. インポート試行 -> 失敗すること
      const result = await importBackupData(corruptedBackup);
      expect(result.success).toBe(false);

      // 4. アトミック性の確認: 既存データがクリアされたり書き換わったりしていないこと
      const remainingBottles = await getAllBottles(true);
      expect(remainingBottles).toHaveLength(1);
      expect(remainingBottles[0]?.id).toBe(initialBottle.id);
      expect(remainingBottles[0]?.name).toBe('保護されるべき初期データ');
    });

    it('壊れた JSON 文字列を渡したときにエラーになり既存データが保護されること', async () => {
      const initialBottle = createNewBottle({ name: '初期酒', category: 'ビール' });
      await saveBottle(initialBottle);

      const result = await importBackupData('{ invalid json format');
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('JSON形式が正しくありません');
      }

      // 既存データの保護
      const remaining = await getAllBottles(true);
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.id).toBe(initialBottle.id);
    });

    it('M4 & S6: exportBackupBlob がカーソル経由で自己検証済み JSON Blob を生成し、欠損写真参照を修復して往復復元できること', async () => {
      const bottleId = '00000000-0000-4000-8000-000000000010';
      const validPhotoId = '11111111-0000-4000-8000-000000000010';
      const missingPhotoId = '11111111-0000-4000-8000-000000000099';

      const bottleWithDanglingRef = createNewBottle(
        {
          name: '修復対象酒',
          category: '日本酒',
          photoIds: [validPhotoId, missingPhotoId],
          primaryPhotoId: missingPhotoId,
        },
        { id: bottleId, nowIso: '2026-11-10T10:00:00.000Z' }
      );
      const validPhoto: PhotoRecord = {
        id: validPhotoId,
        bottleId,
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_PHOTOS[0]!.dataUrl,
        width: 400,
        height: 500,
        byteSize: 144,
        contentHash: '5b5fb70ef1caa9e30dc86acc6ace2cc51950471127e5e8f40b86e578de09da3d',
        driveFileId: 'drive-1',
        createdAt: '2026-11-10T10:00:00.000Z',
        updatedAt: '2026-11-10T10:00:00.000Z',
        deleted: false,
      };
      await saveBottleWithPhotos(bottleWithDanglingRef, [validPhoto]);

      const exportRes = await exportBackupBlob('2026-11-19T10:00:00.000Z');
      expect(exportRes.bottleCount).toBe(1);
      expect(exportRes.photoCount).toBe(1);
      expect(exportRes.repairedReferenceCount).toBe(1);

      const jsonText = await exportRes.blob.text();
      const valRes = validateBackupData(jsonText);
      expect(valRes.success).toBe(true);
      if (valRes.success) {
        expect(valRes.data.bottles[0]?.photoIds).toEqual([validPhotoId]);
        expect(valRes.data.bottles[0]?.primaryPhotoId).toBe(validPhotoId);
        expect(valRes.data.photos).toHaveLength(1);
      }

      await clearDatabase();
      const importRes = await importBackupData(jsonText);
      expect(importRes.success).toBe(true);
    });

    it('M4: DB 内に不正レコードがある場合は exportBackupData / exportBackupBlob が自己検証で失敗し lastBackupAt を更新しないこと', async () => {
      const brokenBottle = {
        ...createNewBottle({ name: '破損レコード', category: '日本酒', status: 'unopened' }),
        openedDate: '2026-11-01', // 未開封なのに開封日がある不正状態
      } as BottleRecord;
      await saveBottle(brokenBottle);

      await expect(exportBackupData('2026-11-19T10:00:00.000Z')).rejects.toThrow(
        'バックアップデータの自己検証に失敗しました'
      );
      await expect(exportBackupBlob('2026-11-19T10:00:00.000Z')).rejects.toThrow(
        'バックアップデータの自己検証に失敗しました'
      );
      expect(await getMeta('lastBackupAt')).toBeUndefined();
    });

    it('M1: importBackupData が updatedAt 昇格・driveFileId リセット・既存外ボトルのトームストーン化・メタ整合を行うこと', async () => {
      // 1. 復元前の端末にサンプルデータやバックアップ外ボトル（同期済み写真付き）とダウンロードキャッシュが存在する状態
      await loadSampleData();
      const extraBottleId = '00000000-0000-4000-8000-000000000777';
      const extraPhotoId = '11111111-0000-4000-8000-000000000777';
      const extraBottle = createNewBottle(
        {
          name: 'バックアップ後に増えた酒',
          category: 'ウイスキー',
          photoIds: [extraPhotoId],
          primaryPhotoId: extraPhotoId,
        },
        { id: extraBottleId, nowIso: '2026-11-15T10:00:00.000Z' }
      );
      const extraPhoto: PhotoRecord = {
        id: extraPhotoId,
        bottleId: extraBottleId,
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_PHOTOS[0]!.dataUrl,
        width: 400,
        height: 500,
        byteSize: 144,
        contentHash: '5b5fb70ef1caa9e30dc86acc6ace2cc51950471127e5e8f40b86e578de09da3d',
        driveFileId: 'drive-extra-777',
        createdAt: '2026-11-15T10:00:00.000Z',
        updatedAt: '2026-11-15T10:00:00.000Z',
        deleted: false,
      };
      await saveBottleWithPhotos(extraBottle, [extraPhoto]);
      await saveSyncDownloadCache([extraPhoto]);

      // 2. 過去時点の実バックアップを作成
      const restoredBottleId = '00000000-0000-4000-8000-000000000888';
      const restoredPhotoId = '11111111-0000-4000-8000-000000000888';
      const oldBackup: BackupData = {
        schemaVersion: 1,
        exportedAt: '2026-11-10T10:00:00.000Z',
        bottles: [
          createNewBottle(
            {
              name: '復元したい実データ酒',
              category: '日本酒',
              photoIds: [restoredPhotoId],
              primaryPhotoId: restoredPhotoId,
            },
            { id: restoredBottleId, nowIso: '2026-11-10T10:00:00.000Z' }
          ),
        ],
        photos: [
          {
            id: restoredPhotoId,
            bottleId: restoredBottleId,
            mimeType: 'image/jpeg',
            dataUrl: SAMPLE_PHOTOS[1]!.dataUrl,
            width: 400,
            height: 500,
            byteSize: 144,
            contentHash: 'fdc97e5aeac1833c3d04b5db20c2f3ea6ff4b0cfe84f370700a5b5faf4153863',
            driveFileId: 'drive-old-888',
            createdAt: '2026-11-10T10:00:00.000Z',
            updatedAt: '2026-11-10T10:00:00.000Z',
            deleted: false,
          },
        ],
      };

      const importRes = await importBackupData(oldBackup, '2026-11-14T10:00:00.000Z');
      expect(importRes.success).toBe(true);
      if (importRes.success) {
        // UI 表示件数はバックアップファイル内の件数
        expect(importRes.count).toEqual({ bottles: 1, photos: 1 });
      }

      // 復元レコードの updatedAt が既存最大(2026-11-15)より新しく、driveFileId が null にリセットされること
      const restoredBottle = await getBottle(restoredBottleId);
      expect((restoredBottle?.updatedAt ?? '') > '2026-11-15T10:00:00.000Z').toBe(true);
      const restoredPhoto = await getPhoto(restoredPhotoId);
      expect(restoredPhoto?.driveFileId).toBeNull();
      expect(restoredPhoto?.updatedAt).toBe(restoredBottle?.updatedAt);

      // バックアップ外ボトルはトームストーン化され、同期済み写真は pendingDeletedPhotos に退避されること
      const tombstonedExtra = await getBottle(extraBottleId);
      expect(tombstonedExtra?.deleted).toBe(true);
      expect(tombstonedExtra?.photoIds).toEqual([]);
      const pendingDeleted = await getPendingDeletedPhotos();
      expect(pendingDeleted.some((p) => p.id === extraPhotoId && p.deleted)).toBe(true);

      // サンプルフラグ解除・キャッシュ破棄・pendingBackupRestoreAt 記録
      expect(await getMeta('isSampleDataLoaded')).toBe(false);
      expect(await getSyncDownloadCache()).toHaveLength(0);
      expect(await getMeta('pendingBackupRestoreAt')).toBe(restoredBottle?.updatedAt);
    });

    it('deleted: true の写真を含むバックアップを取り込んでも保存されず、取り込み直後からボトルの photoIds / primaryPhotoId と件数が整合すること', async () => {
      const bottleId = '00000000-0000-4000-8000-000000000891';
      const bottleOnlyDeletedPhotoId = '00000000-0000-4000-8000-000000000892';
      const activePhotoId = '11111111-0000-4000-8000-000000000891';
      const deletedPhotoId = '11111111-0000-4000-8000-000000000892';
      const deletedOnlyPhotoId = '11111111-0000-4000-8000-000000000893';

      const backupWithDeletedPhoto: BackupData = {
        schemaVersion: 1,
        exportedAt: '2026-11-12T10:00:00.000Z',
        bottles: [
          createNewBottle(
            {
              name: '削除済み写真混在バックアップ酒',
              category: '日本酒',
              photoIds: [activePhotoId, deletedPhotoId],
              primaryPhotoId: deletedPhotoId,
            },
            { id: bottleId, nowIso: '2026-11-12T10:00:00.000Z' }
          ),
          createNewBottle(
            {
              name: '削除済み写真のみのバックアップ酒',
              category: 'ワイン',
              photoIds: [deletedOnlyPhotoId],
              primaryPhotoId: deletedOnlyPhotoId,
            },
            { id: bottleOnlyDeletedPhotoId, nowIso: '2026-11-12T10:00:00.000Z' }
          ),
        ],
        photos: [
          {
            ...SAMPLE_PHOTOS[0]!,
            id: activePhotoId,
            bottleId,
            driveFileId: null,
            createdAt: '2026-11-12T10:00:00.000Z',
            updatedAt: '2026-11-12T10:00:00.000Z',
            deleted: false,
          },
          {
            ...SAMPLE_PHOTOS[1]!,
            id: deletedPhotoId,
            bottleId,
            driveFileId: null,
            createdAt: '2026-11-12T10:00:00.000Z',
            updatedAt: '2026-11-12T10:00:00.000Z',
            deleted: true,
          },
          {
            ...SAMPLE_PHOTOS[2]!,
            id: deletedOnlyPhotoId,
            bottleId: bottleOnlyDeletedPhotoId,
            driveFileId: null,
            createdAt: '2026-11-12T10:00:00.000Z',
            updatedAt: '2026-11-12T10:00:00.000Z',
            deleted: true,
          },
        ],
      };

      const importRes = await importBackupData(
        backupWithDeletedPhoto,
        '2026-11-13T10:00:00.000Z'
      );
      expect(importRes.success).toBe(true);
      if (importRes.success) {
        expect(importRes.count).toEqual({ bottles: 2, photos: 1 });
      }

      // deleted: true の写真は保存されず、countPhotos()・有効写真件数と一致すること
      expect(await getPhoto(deletedPhotoId)).toBeUndefined();
      expect(await getPhoto(deletedOnlyPhotoId)).toBeUndefined();
      expect(await getPhoto(activePhotoId)).toBeDefined();
      expect(await getAllPhotos(true)).toHaveLength(1);
      expect(await countPhotos()).toBe(1);

      // 取り込み直後から、ボトルの photoIds / primaryPhotoId が保存済み写真のみを指していること
      const restoredBottle = await getBottle(bottleId);
      expect(restoredBottle?.photoIds).toEqual([activePhotoId]);
      expect(restoredBottle?.primaryPhotoId).toBe(activePhotoId);

      const restoredNoPhotoBottle = await getBottle(bottleOnlyDeletedPhotoId);
      expect(restoredNoPhotoBottle?.photoIds).toEqual([]);
      expect(restoredNoPhotoBottle?.primaryPhotoId).toBeNull();

      // 直後のバックアップ書き出し・自己検証とも整合すること
      const exported = await exportBackupData('2026-11-13T11:00:00.000Z');
      expect(exported.photos.map((p) => p.id)).toEqual([activePhotoId]);
      expect(validateBackupData(exported).success).toBe(true);
    });
  });

});

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getDb,
  closeDb,
  clearDatabase,
  getAllBottles,
  getBottle,
  saveBottle,
  saveBottles,
  deleteBottle,
  getAllPhotos,
  getAllPhotoSyncEntries,
  getPhoto,
  getPhotosByBottleId,
  getPhotosByIds,
  countPhotos,
  savePhoto,
  savePhotos,
  abortTransactionSafely,
  appendPendingDeletedPhotosInTx,
  buildClonedPhotoRecord,
  getMeta,
  setMeta,
  exportBackupData,
  exportBackupBlob,
  importBackupData,
  loadSampleData,
  saveBottleWithPhotos,
  saveBottlesBatchWithPhotos,
  bulkOpenBottlesInDb,
  applyBottleCountAdjustmentInDb,
  getPendingDeletedPhotos,
  saveSyncDownloadCache,
  getSyncDownloadCache,
  commitSyncResultToDb,
  getPendingRemotePhotos,
  getSyncDirtyFlag,
  hasUnsyncedLocalChanges,
} from '../src/storage/db';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import { runReadWriteTx } from '../src/storage/dbConnection';
import { createNewBottle } from '../src/domain/bottleUtils';
import { generateGroupKey } from '../src/domain/sortAndGroup';
import { mergeBottleCollections, toPhotoSyncMeta } from '../src/domain/syncMerge';
import { validateBackupData } from '../src/domain/validation';
import { BottleRecord, BackupData, PhotoRecord } from '../src/types/sake';
import { resolvePhotosWithCache } from '../src/storage/useBottlePhotos';

describe('storage (IndexedDB 永続化レイヤー) テスト', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(() => {
    closeDb();
  });

  describe('データベース初期化とメタデータ', () => {
    it('DB接続が正常にオープンし各ストアが存在すること', async () => {
      const db = await getDb();
      expect(db.objectStoreNames.contains('bottles')).toBe(true);
      expect(db.objectStoreNames.contains('photos')).toBe(true);
      expect(db.objectStoreNames.contains('meta')).toBe(true);
    });

    it('ボトルおよび写真ストアに by_deleted インデックスが存在せず適切なインデックスのみ定義されていること', async () => {
      const db = await getDb();
      const tx = db.transaction(['bottles', 'photos'], 'readonly');

      const bottleStore = tx.objectStore('bottles');
      expect(bottleStore.indexNames.contains('by_category')).toBe(true);
      expect(bottleStore.indexNames.contains('by_status')).toBe(true);
      expect(bottleStore.indexNames.contains('by_updatedAt')).toBe(true);
      const bottleIndexes: string[] = Array.from(bottleStore.indexNames);
      expect(bottleIndexes).not.toContain('by_deleted');

      const photoStore = tx.objectStore('photos');
      expect(photoStore.indexNames.contains('by_bottleId')).toBe(true);
      expect(photoStore.indexNames.contains('by_updatedAt')).toBe(true);
      const photoIndexes: string[] = Array.from(photoStore.indexNames);
      expect(photoIndexes).not.toContain('by_deleted');

      await tx.done;
    });

    it('getDb の同時呼び出しで同一の接続インスタンスが共有されること', async () => {
      closeDb(); // 一旦切断して未接続状態にする
      const [db1, db2, db3] = await Promise.all([getDb(), getDb(), getDb()]);
      expect(db1).toBe(db2);
      expect(db2).toBe(db3);
    });

    it('接続開始中に closeDb() を呼び、その完了前に再度 getDb() を呼んでも正常に使える接続が返されること', async () => {
      closeDb(); // 初期状態：未接続
      // 1. 接続開始（await せず接続処理を走らせる）
      const inFlightPromise = getDb();
      // 2. 接続完了前に closeDb() を呼ぶ
      closeDb();
      // 3. 接続完了を待たずに再度 getDb() を呼ぶ
      const activeDbPromise = getDb();

      const [inFlightDb, activeDb] = await Promise.all([inFlightPromise, activeDbPromise]);

      // inFlightDb は close されている
      expect(inFlightDb).toBeDefined();

      // activeDb は正常に開かれた接続であり、操作が成功すること
      expect(activeDb).toBeDefined();
      const bottles = await activeDb.getAll('bottles');
      expect(Array.isArray(bottles)).toBe(true);

      // さらにその後の getDb() も activeDb と同一の有効な接続を返すこと
      const subsequentDb = await getDb();
      expect(subsequentDb).toBe(activeDb);
    });

    it('接続開始中に closeDb() を呼び、初回の接続完了を待ってから再度 getDb() を呼んでも正常に使える接続が返されること', async () => {
      closeDb(); // 初期状態：未接続
      // 1. 接続開始
      const inFlightPromise = getDb();
      // 2. 接続完了前に closeDb()
      closeDb();
      // 3. 初回接続の完了を待機
      await inFlightPromise;

      // 4. 初回完了後に改めて getDb() を呼ぶ
      const activeDb = await getDb();

      // 5. 閉じた接続ではなく、正常に使える接続が返され操作ができること
      expect(activeDb).toBeDefined();
      const count = await activeDb.count('bottles');
      expect(typeof count).toBe('number');
    });

    it('メタデータの保存と取得が動作すること', async () => {
      await setMeta('appName', 'sake-collection');
      const val = await getMeta<string>('appName');
      expect(val).toBe('sake-collection');

      const nonExistent = await getMeta('unknown-key');
      expect(nonExistent).toBeUndefined();
    });
  });

  describe('ボトル CRUD と論理削除', () => {
    it('ボトルの作成・取得・全件取得ができること', async () => {
      const bottle = createNewBottle({
        name: '手入力の純米酒',
        category: '日本酒',
        volumeMl: 720,
      });

      await saveBottle(bottle);

      const fetched = await getBottle(bottle.id);
      expect(fetched).toBeDefined();
      expect(fetched?.name).toBe('手入力の純米酒');
      expect(fetched?.category).toBe('日本酒');
      expect(fetched?.deleted).toBe(false);

      const all = await getAllBottles();
      expect(all).toHaveLength(1);
      expect(all[0]?.id).toBe(bottle.id);
    });

    it('複数ボトルの一括保存ができること', async () => {
      const b1 = createNewBottle({ name: '酒1', category: '日本酒' });
      const b2 = createNewBottle({ name: '酒2', category: 'ワイン' });

      await saveBottles([b1, b2]);

      const all = await getAllBottles();
      expect(all).toHaveLength(2);
    });

    it('論理削除により deleted=true となり、通常の getAllBottles から除外されること', async () => {
      const bottle = createNewBottle({ name: '削除テスト酒', category: '焼酎' });
      await saveBottle(bottle);

      const deleteTime = '2026-11-08T23:00:00.000Z';
      await deleteBottle(bottle.id, deleteTime);

      // 通常取得では除外
      const activeBottles = await getAllBottles(false);
      expect(activeBottles.some((b) => b.id === bottle.id)).toBe(false);

      // includeDeleted: true では取得可能
      const allBottles = await getAllBottles(true);
      const deletedOne = allBottles.find((b) => b.id === bottle.id);
      expect(deletedOne).toBeDefined();
      expect(deletedOne?.deleted).toBe(true);
      expect(deletedOne?.updatedAt).toBe(deleteTime);
    });
  });

  describe('写真 CRUD', () => {
    it('写真の保存と取得、bottleId による検索ができること', async () => {
      const bottleId = '00000000-0001-4000-8000-000000000001';
      const samplePhoto = SAMPLE_PHOTOS[0]!;

      await savePhoto(samplePhoto);

      const fetched = await getPhoto(samplePhoto.id);
      expect(fetched).toBeDefined();
      expect(fetched?.id).toBe(samplePhoto.id);
      expect(fetched?.bottleId).toBe(bottleId);

      const byBottle = await getPhotosByBottleId(bottleId);
      expect(byBottle).toHaveLength(1);
      expect(byBottle[0]?.id).toBe(samplePhoto.id);

      const emptyBottlePhotos = await getPhotosByBottleId('non-existent-bottle');
      expect(emptyBottlePhotos).toHaveLength(0);
    });

    it('写真の一括保存ができ、closeDb 後の再接続でオープン済みハンドルを取得できること', async () => {
      await savePhotos(SAMPLE_PHOTOS);

      const all = await getAllPhotos(false);
      expect(all).toHaveLength(SAMPLE_PHOTOS.length);

      closeDb();
      const reopenedDb = await getDb();
      const fetched = await reopenedDb.getAll('photos');
      expect(fetched).toHaveLength(SAMPLE_PHOTOS.length);
    });

    it('getAllPhotoSyncEntries が dataUrl を含めず hasLocalData と削除フィルタを正しく扱うこと', async () => {
      const b1 = createNewBottle({ name: '写真エントリ酒', category: '日本酒' });
      const activeWithData = {
        ...SAMPLE_PHOTOS[0]!,
        id: '20000000-0000-4000-8000-000000004001',
        bottleId: b1.id,
        deleted: false,
      };
      const activeWithoutData: PhotoRecord = {
        ...SAMPLE_PHOTOS[0]!,
        id: '20000000-0000-4000-8000-000000004002',
        bottleId: b1.id,
        dataUrl: '',
        deleted: false,
      };
      const deletedPhoto: PhotoRecord = {
        ...SAMPLE_PHOTOS[0]!,
        id: '20000000-0000-4000-8000-000000004003',
        bottleId: b1.id,
        deleted: true,
      };

      await savePhotos([activeWithData, activeWithoutData, deletedPhoto]);

      const activeEntries = await getAllPhotoSyncEntries();
      expect(activeEntries).toHaveLength(2);
      const entryWithData = activeEntries.find((e) => e.id === activeWithData.id);
      const entryWithoutData = activeEntries.find((e) => e.id === activeWithoutData.id);
      expect(entryWithData?.hasLocalData).toBe(true);
      expect(entryWithoutData?.hasLocalData).toBe(false);
      for (const entry of activeEntries) {
        expect('dataUrl' in entry).toBe(false);
      }

      const allEntries = await getAllPhotoSyncEntries(true);
      expect(allEntries).toHaveLength(3);
      expect(allEntries.some((e) => e.id === deletedPhoto.id && e.deleted)).toBe(true);
    });
  });

  describe('サンプルデータの読み込み', () => {
    it('loadSampleData によりサンプルデータ全件が IndexedDB に投入されること', async () => {
      const count = await loadSampleData();
      expect(count.bottles).toBe(SAMPLE_BOTTLES.length);
      expect(count.photos).toBe(SAMPLE_PHOTOS.length);

      const bottles = await getAllBottles(true);
      const photos = await getAllPhotos(true);

      expect(bottles).toHaveLength(SAMPLE_BOTTLES.length);
      expect(photos).toHaveLength(SAMPLE_PHOTOS.length);

      const metaLoaded = await getMeta('isSampleDataLoaded');
      expect(metaLoaded).toBe(true);
    });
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

  describe('bulkOpenBottlesInDb (まとめて開封の原子的永続化)', () => {
    it('対象未開封ボトルのみを開封済みへ更新し、未選択・既開封ボトルの updatedAt や値を変更しないこと', async () => {
      const b1 = createNewBottle(
        { name: '一括対象酒 1', category: '日本酒', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000901', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      const b2 = createNewBottle(
        { name: '一括対象酒 2', category: 'ウイスキー', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000902', nowIso: '2026-11-02T10:00:00.000Z' }
      );
      const bUnselected = createNewBottle(
        { name: '未選択未開封酒', category: 'ワイン', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000903', nowIso: '2026-11-03T10:00:00.000Z' }
      );
      const bAlreadyOpened = createNewBottle(
        {
          name: '既開封酒',
          category: 'ジン',
          status: 'opened',
          openedDate: '2026-10-15',
        },
        { id: '00000000-0000-4000-8000-000000000904', nowIso: '2026-10-15T10:00:00.000Z' }
      );

      await saveBottles([b1, b2, bUnselected, bAlreadyOpened]);

      const result = await bulkOpenBottlesInDb(
        [b1.id, b2.id, bAlreadyOpened.id, '00000000-0000-4000-8000-000000009999'],
        {
          openedDate: '2026-11-28',
          nowIso: '2026-11-29T10:00:00.000Z',
        }
      );

      expect(result.updatedBottles.map((b) => b.id)).toEqual([b1.id, b2.id]);
      expect(result.skippedIds).toEqual([
        bAlreadyOpened.id,
        '00000000-0000-4000-8000-000000009999',
      ]);

      const stored = await getAllBottles(true);
      const storedMap = new Map(stored.map((b) => [b.id, b]));

      expect(storedMap.get(b1.id)?.status).toBe('opened');
      expect(storedMap.get(b1.id)?.openedDate).toBe('2026-11-28');
      expect(storedMap.get(b1.id)?.updatedAt).toBe('2026-11-29T10:00:00.000Z');

      expect(storedMap.get(b2.id)?.status).toBe('opened');
      expect(storedMap.get(b2.id)?.openedDate).toBe('2026-11-28');
      expect(storedMap.get(b2.id)?.updatedAt).toBe('2026-11-29T10:00:00.000Z');

      // 未選択・既開封は完全不変
      expect(storedMap.get(bUnselected.id)).toEqual(bUnselected);
      expect(storedMap.get(bAlreadyOpened.id)).toEqual(bAlreadyOpened);
    });

    it('openedDate: null で一括開封した後もバックアップ書き出しおよび整合性検証が成功すること', async () => {
      const b1 = createNewBottle(
        { name: '空欄日付テスト 1', category: '日本酒', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000911', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      const b2 = createNewBottle(
        { name: '空欄日付テスト 2', category: '焼酎', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000912', nowIso: '2026-11-02T10:00:00.000Z' }
      );
      await saveBottles([b1, b2]);

      await bulkOpenBottlesInDb([b1.id, b2.id], {
        openedDate: null,
        nowIso: '2026-11-29T11:00:00.000Z',
      });

      const backup = await exportBackupData('2026-11-29T11:05:00.000Z');
      expect(validateBackupData(backup).success).toBe(true);
      expect(backup.bottles.every((b) => b.status === 'opened' && b.openedDate === null)).toBe(
        true
      );
    });

    it('不正な日付を指定した場合は例外となり、DB内の既存レコードが一切変更されないこと', async () => {
      const b1 = createNewBottle(
        { name: 'ロールバック確認酒', category: '日本酒', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000921', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      await saveBottle(b1);

      await expect(
        bulkOpenBottlesInDb([b1.id], {
          openedDate: '2026-02-30',
          nowIso: '2026-11-29T12:00:00.000Z',
        })
      ).rejects.toThrow();

      const stored = await getBottle(b1.id);
      expect(stored).toEqual(b1);
    });

    it('既存の LWW 同期 (mergeBottleCollections) で一括開封分のみ他端末へ伝播し、未変更ボトルは他端末の新しい更新を尊重すること', async () => {
      const bOpenedLocally = createNewBottle(
        { name: 'ローカル一括開封', category: '日本酒', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000931', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      const bUntouchedLocally = createNewBottle(
        { name: '他端末で更新される酒', category: 'ワイン', status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000000932', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      await saveBottles([bOpenedLocally, bUntouchedLocally]);

      // 他端末では bUntouchedLocally のメモが後から更新されていた状態
      const remoteBottles: BottleRecord[] = [
        bOpenedLocally,
        {
          ...bUntouchedLocally,
          tastingNote: '他端末で追記したメモ',
          updatedAt: '2026-11-20T10:00:00.000Z',
        },
      ];

      await bulkOpenBottlesInDb([bOpenedLocally.id], {
        openedDate: '2026-11-29',
        nowIso: '2026-11-29T12:00:00.000Z',
      });

      const localAfterBulkOpen = await getAllBottles(true);
      const merged = mergeBottleCollections({
        localBottles: localAfterBulkOpen,
        remoteBottles,
      });
      const mergedMap = new Map(merged.map((b) => [b.id, b]));

      expect(mergedMap.get(bOpenedLocally.id)?.status).toBe('opened');
      expect(mergedMap.get(bOpenedLocally.id)?.openedDate).toBe('2026-11-29');
      expect(mergedMap.get(bUntouchedLocally.id)?.tastingNote).toBe('他端末で追記したメモ');
    });
  });

  describe('applyBottleCountAdjustmentInDb (本数直接調整の原子的永続化)', () => {
    const makePhoto = (
      id: string,
      bottleId: string,
      driveFileId: string | null = null
    ): PhotoRecord => ({
      id,
      bottleId,
      mimeType: 'image/jpeg',
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      width: 800,
      height: 1000,
      byteSize: 12345,
      contentHash: 'a'.repeat(64),
      driveFileId,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-01T10:00:00.000Z',
      deleted: false,
    });

    it('1本→3本への増加時に代表写真1枚のみが各新規ボトルへ新UUIDでクローンされ、バックアップ検証に通ること', async () => {
      const bottleId = '00000000-0000-4000-8000-000000001001';
      const photo1 = makePhoto('10000000-0000-4000-8000-000000001001', bottleId, 'drive-src-1');
      const photo2 = makePhoto('10000000-0000-4000-8000-000000001002', bottleId, 'drive-src-2');
      const baseBottle = createNewBottle(
        {
          name: '調整増加テスト酒',
          category: '日本酒',
          volumeMl: 720,
          purchaseInfo: { purchaseDate: '2026-11-01', purchasePriceYen: 3000 },
          photoIds: [photo1.id, photo2.id],
          primaryPhotoId: photo2.id,
        },
        { id: bottleId, nowIso: '2026-11-01T10:00:00.000Z' }
      );
      await saveBottleWithPhotos(baseBottle, [photo1, photo2]);

      const groupKey = generateGroupKey(baseBottle);
      const res = await applyBottleCountAdjustmentInDb(
        {
          groupKey,
          targetTotal: 3,
          targetOpened: 1,
          openedDate: '2026-11-29',
          expectedCurrentTotal: 1,
          expectedCurrentOpened: 0,
        },
        { nowIso: '2026-11-29T10:00:00.000Z' }
      );

      expect(res.remainingInStockCount).toBe(3);
      expect(res.remainingOpenedCount).toBe(1);
      expect(res.plan.addedBottles).toHaveLength(2);
      expect(res.plan.updatedBottles).toHaveLength(1); // 既存1本を開封

      const allPhotos = await getAllPhotos(true);
      expect(allPhotos).toHaveLength(4); // 元2枚 + クローン2枚(各1枚)
      for (const added of res.plan.addedBottles) {
        expect(added.photoIds).toHaveLength(1);
        const cloned = await getPhoto(added.photoIds[0]!);
        expect(cloned?.bottleId).toBe(added.id);
        expect(cloned?.driveFileId).toBeNull();
        expect(cloned?.contentHash).toBe(photo2.contentHash);
      }

      const backup = await exportBackupData('2026-11-29T10:05:00.000Z');
      expect(validateBackupData(backup).success).toBe(true);
    });

    it('削除モード時に論理削除・写真物理削除・pendingDeletedPhotos退避が原子的に実行され、バックアップ検証に通ること', async () => {
      const bKeepId = '00000000-0000-4000-8000-000000001011';
      const bDelId = '00000000-0000-4000-8000-000000001012';
      const pKeep = makePhoto('10000000-0000-4000-8000-000000001011', bKeepId, 'drive-keep');
      const pDel = makePhoto('10000000-0000-4000-8000-000000001012', bDelId, 'drive-del');

      const bKeep = createNewBottle(
        {
          name: '調整削除テスト酒',
          category: 'ウイスキー',
          volumeMl: 700,
          tastingNote: '大事なメモ',
          purchaseInfo: { purchaseDate: '2026-11-01', purchasePriceYen: 8000 },
          photoIds: [pKeep.id],
          primaryPhotoId: pKeep.id,
        },
        { id: bKeepId, nowIso: '2026-11-01T10:00:00.000Z' }
      );
      const bDel = createNewBottle(
        {
          name: '調整削除テスト酒',
          category: 'ウイスキー',
          volumeMl: 700,
          photoIds: [pDel.id],
          primaryPhotoId: pDel.id,
        },
        { id: bDelId, nowIso: '2026-11-02T10:00:00.000Z' }
      );
      await saveBottles([bKeep, bDel]);
      await savePhotos([pKeep, pDel]);

      const groupKey = generateGroupKey(bKeep);
      const res = await applyBottleCountAdjustmentInDb(
        {
          groupKey,
          targetTotal: 1,
          targetOpened: 0,
          removalMode: 'delete',
        },
        { nowIso: '2026-11-29T11:00:00.000Z' }
      );

      expect(res.plan.deletedBottleIds).toEqual([bDelId]);
      const deletedRecord = await getBottle(bDelId);
      expect(deletedRecord?.deleted).toBe(true);
      expect(deletedRecord?.photoIds).toEqual([]);
      expect(await getPhoto(pDel.id)).toBeUndefined();

      const pendingDeleted = await getPendingDeletedPhotos();
      expect(pendingDeleted.some((m) => m.id === pDel.id && m.deleted)).toBe(true);

      // 残したボトルの内容・updatedAt は不変
      expect(await getBottle(bKeepId)).toEqual(bKeep);

      const backup = await exportBackupData('2026-11-29T11:05:00.000Z');
      expect(validateBackupData(backup).success).toBe(true);
    });

    it('複合調整で未対象ボトルの updatedAt に触れず、LWW 同期マージとも整合すること', async () => {
      const bOpened = createNewBottle(
        {
          name: '複合調整テスト酒',
          category: 'ワイン',
          volumeMl: 750,
          status: 'opened',
          openedDate: '2026-11-10',
        },
        { id: '00000000-0000-4000-8000-000000001021', nowIso: '2026-11-10T10:00:00.000Z' }
      );
      const bOther = createNewBottle(
        { name: '他銘柄の酒', category: 'ジン', volumeMl: 700 },
        { id: '00000000-0000-4000-8000-000000001022', nowIso: '2026-11-10T10:00:00.000Z' }
      );
      await saveBottles([bOpened, bOther]);

      const remoteBottles: BottleRecord[] = [
        bOpened,
        {
          ...bOther,
          tastingNote: 'リモートで更新された感想',
          updatedAt: '2026-11-20T10:00:00.000Z',
        },
      ];

      await applyBottleCountAdjustmentInDb(
        {
          groupKey: generateGroupKey(bOpened),
          targetTotal: 2,
          targetOpened: 0, // 既存1本を未開封戻し + 新規未開封1本追加
        },
        { nowIso: '2026-11-29T12:00:00.000Z' }
      );

      expect(await getBottle(bOther.id)).toEqual(bOther);

      const localAfter = await getAllBottles(true);
      const merged = mergeBottleCollections({
        localBottles: localAfter,
        remoteBottles,
      });
      const mergedMap = new Map(merged.map((b) => [b.id, b]));
      expect(mergedMap.get(bOpened.id)?.status).toBe('unopened');
      expect(mergedMap.get(bOpened.id)?.openedDate).toBeNull();
      expect(mergedMap.get(bOther.id)?.tastingNote).toBe('リモートで更新された感想');
      expect(merged.filter((b) => !b.deleted && b.name === '複合調整テスト酒')).toHaveLength(2);
    });

    it('異常系（楽観的チェック不一致・不正日付・不整合 overrides）時にロールバックし DB を一切変更しないこと', async () => {
      const b1 = createNewBottle(
        { name: '異常系テスト酒', category: '焼酎', volumeMl: 900, status: 'unopened' },
        { id: '00000000-0000-4000-8000-000000001031', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      await saveBottle(b1);
      const groupKey = generateGroupKey(b1);

      await expect(
        applyBottleCountAdjustmentInDb({
          groupKey,
          targetTotal: 2,
          targetOpened: 0,
          expectedCurrentTotal: 99,
        })
      ).rejects.toThrow();

      await expect(
        applyBottleCountAdjustmentInDb({
          groupKey,
          targetTotal: 1,
          targetOpened: 1,
          openedDate: '2026-02-30',
        })
      ).rejects.toThrow();

      await expect(
        applyBottleCountAdjustmentInDb({
          groupKey,
          targetTotal: 0,
          targetOpened: 0,
          targetOverrides: { removeUnopenedIds: ['00000000-0000-4000-8000-000000009999'] },
        })
      ).rejects.toThrow();

      const allAfter = await getAllBottles(true);
      expect(allAfter).toEqual([b1]);
    });

    it('元写真がローカル photos ストアに欠落している状態で増加しても壊れた参照を残さず保存・バックアップできること', async () => {
      const missingPhotoId = '10000000-0000-4000-8000-000000009999';
      const bMissingPhoto = createNewBottle(
        {
          name: '写真欠落時増加テスト',
          category: '日本酒',
          volumeMl: 720,
          photoIds: [missingPhotoId],
          primaryPhotoId: missingPhotoId,
        },
        { id: '00000000-0000-4000-8000-000000001041', nowIso: '2026-11-01T10:00:00.000Z' }
      );
      await saveBottle(bMissingPhoto);

      const res = await applyBottleCountAdjustmentInDb({
        groupKey: generateGroupKey(bMissingPhoto),
        targetTotal: 2,
        targetOpened: 0,
      });

      expect(res.plan.addedBottles).toHaveLength(1);
      expect(res.plan.addedBottles[0]?.photoIds).toEqual([]);
      expect(res.plan.addedBottles[0]?.primaryPhotoId).toBeNull();
      const fetchedAdded = await getBottle(res.plan.addedBottles[0]!.id);
      expect(fetchedAdded?.photoIds).toEqual([]);
      expect(fetchedAdded?.primaryPhotoId).toBeNull();
    });
  });

  describe('B-4a 追加 API・共通ヘルパー (getPhotosByIds, countPhotos, TX helpers)', () => {
    const samplePhotoBase = SAMPLE_PHOTOS[0]!;
    const createTestPhoto = (
      id: string,
      bottleId: string,
      overrides: Partial<PhotoRecord> = {}
    ): PhotoRecord => ({
      ...samplePhotoBase,
      id,
      bottleId,
      driveFileId: null,
      deleted: false,
      ...overrides,
    });

    it('getPhotosByIds は空配列・欠損ID・重複排除・指定順維持・論理削除フィルタを正しく処理すること', async () => {
      expect(await getPhotosByIds([])).toEqual([]);

      const bottleId = '00000000-0000-4000-8000-000000002001';
      const p1 = createTestPhoto('20000000-0000-4000-8000-000000002001', bottleId);
      const p2 = createTestPhoto('20000000-0000-4000-8000-000000002002', bottleId);
      const pDeleted = createTestPhoto('20000000-0000-4000-8000-000000002003', bottleId, {
        deleted: true,
      });
      await savePhotos([p1, p2, pDeleted]);

      const fetched = await getPhotosByIds([
        p2.id,
        '20000000-0000-4000-8000-000000009999', // 欠損 ID
        p1.id,
        p2.id, // 重複 ID
        pDeleted.id,
      ]);
      expect(fetched.map((p) => p.id)).toEqual([p2.id, p1.id]);

      const withDeleted = await getPhotosByIds([pDeleted.id, p1.id], true);
      expect(withDeleted.map((p) => p.id)).toEqual([pDeleted.id, p1.id]);
    });

    it('countPhotos は 0件・追加・削除による物理削除・バックアップ復元・クリア後の件数を正確に返すこと', async () => {
      expect(await countPhotos()).toBe(0);

      const bottleA = createNewBottle(
        {
          name: '枚数計測A',
          category: '日本酒',
          photoIds: ['20000000-0000-4000-8000-000000002101'],
          primaryPhotoId: '20000000-0000-4000-8000-000000002101',
        },
        { id: '00000000-0000-4000-8000-000000002101', nowIso: '2026-11-01T00:00:00.000Z' }
      );
      const bottleB = createNewBottle(
        {
          name: '枚数計測B',
          category: 'ワイン',
          photoIds: ['20000000-0000-4000-8000-000000002102'],
          primaryPhotoId: '20000000-0000-4000-8000-000000002102',
        },
        { id: '00000000-0000-4000-8000-000000002102', nowIso: '2026-11-01T00:00:00.000Z' }
      );
      const photoA = createTestPhoto('20000000-0000-4000-8000-000000002101', bottleA.id);
      const photoB = createTestPhoto('20000000-0000-4000-8000-000000002102', bottleB.id);

      await saveBottleWithPhotos(bottleA, [photoA]);
      await saveBottleWithPhotos(bottleB, [photoB]);
      expect(await countPhotos()).toBe(2);

      const backup = await exportBackupData('2026-11-02T00:00:00.000Z');

      await deleteBottle(bottleA.id, '2026-11-03T00:00:00.000Z');
      expect(await countPhotos()).toBe(1);

      const restoreRes = await importBackupData(backup, '2026-11-04T00:00:00.000Z');
      expect(restoreRes.success).toBe(true);
      expect(await countPhotos()).toBe(2);

      await clearDatabase();
      expect(await countPhotos()).toBe(0);
    });

    it('appendPendingDeletedPhotosInTx は空配列を無視し、重複 ID を最新メタで上書き追記すること', async () => {
      const db = await getDb();
      const txEmpty = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
      await appendPendingDeletedPhotosInTx(
        txEmpty.objectStore('meta'),
        [],
        '2026-11-01T00:00:00.000Z'
      );
      await txEmpty.done;
      expect(await getPendingDeletedPhotos()).toEqual([]);

      const metaBase1 = toPhotoSyncMeta(
        createTestPhoto(
          '20000000-0000-4000-8000-000000002201',
          '00000000-0000-4000-8000-000000002201'
        )
      );
      const metaBase2 = toPhotoSyncMeta(
        createTestPhoto(
          '20000000-0000-4000-8000-000000002202',
          '00000000-0000-4000-8000-000000002202'
        )
      );

      await setMeta(
        'pendingDeletedPhotos',
        [
          {
            ...metaBase1,
            driveFileId: 'drive-old',
            updatedAt: '2026-11-01T00:00:00.000Z',
            deleted: true,
          },
        ],
        '2026-11-01T00:00:00.000Z'
      );

      const txUpdate = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
      await appendPendingDeletedPhotosInTx(
        txUpdate.objectStore('meta'),
        [
          {
            ...metaBase1,
            driveFileId: 'drive-new',
            updatedAt: '2026-11-02T00:00:00.000Z',
            deleted: true,
          },
          {
            ...metaBase2,
            driveFileId: 'drive-2',
            updatedAt: '2026-11-02T00:00:00.000Z',
            deleted: true,
          },
        ],
        '2026-11-02T00:00:00.000Z'
      );
      await txUpdate.done;

      const pending = await getPendingDeletedPhotos();
      expect(pending).toHaveLength(2);
      expect(
        pending.find((m) => m.id === '20000000-0000-4000-8000-000000002201')?.driveFileId
      ).toBe('drive-new');
    });

    it('buildClonedPhotoRecord は driveFileId を null 化し、abortTransactionSafely は完了・中断どちらの tx でも安全に終了すること', async () => {
      const source = createTestPhoto(
        '20000000-0000-4000-8000-000000002301',
        '00000000-0000-4000-8000-000000002301',
        { driveFileId: 'drive-src', deleted: true }
      );
      const cloned = buildClonedPhotoRecord({
        sourcePhoto: source,
        newPhotoId: '20000000-0000-4000-8000-000000002302',
        bottleId: '00000000-0000-4000-8000-000000002302',
        nowIso: '2026-11-10T12:00:00.000Z',
      });

      expect(cloned.id).toBe('20000000-0000-4000-8000-000000002302');
      expect(cloned.bottleId).toBe('00000000-0000-4000-8000-000000002302');
      expect(cloned.dataUrl).toBe(source.dataUrl);
      expect(cloned.contentHash).toBe(source.contentHash);
      expect(cloned.driveFileId).toBeNull();
      expect(cloned.deleted).toBe(false);
      expect(cloned.createdAt).toBe('2026-11-10T12:00:00.000Z');
      expect(cloned.updatedAt).toBe('2026-11-10T12:00:00.000Z');

      const db = await getDb();
      const txAbort = db.transaction('bottles', 'readwrite');
      await txAbort.store.put(
        createNewBottle({ name: 'ロールバック確認酒', category: '日本酒' })
      );
      await abortTransactionSafely(txAbort);
      expect(await getAllBottles(true)).toEqual([]);

      // 既に完了済みの tx に対しても例外を投げないこと
      await expect(abortTransactionSafely(txAbort)).resolves.toBeUndefined();
    });
  });

  describe('syncDirty と未送信変更フラグ管理 (自動同期基盤)', () => {
    const samplePhotoBase = {
      mimeType: SAMPLE_PHOTOS[0]!.mimeType,
      dataUrl: SAMPLE_PHOTOS[0]!.dataUrl,
      width: SAMPLE_PHOTOS[0]!.width,
      height: SAMPLE_PHOTOS[0]!.height,
      byteSize: SAMPLE_PHOTOS[0]!.byteSize,
      contentHash: SAMPLE_PHOTOS[0]!.contentHash,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    const makePhoto = (id: string, bottleId: string): PhotoRecord => ({
      ...samplePhotoBase,
      id,
      bottleId,
      driveFileId: null,
      deleted: false,
    });

    it('初期状態および no-op 書き込みでは syncDirty が立たないこと', async () => {
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      await saveBottles([]);
      await savePhotos([]);
      await saveBottlesBatchWithPhotos([], [], []);
      await bulkOpenBottlesInDb([]);
      await bulkOpenBottlesInDb(['00000000-0000-4000-8000-000000009999']);
      await deleteBottle('00000000-0000-4000-8000-000000009999');

      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(false);
    });

    it('各ローカル書き込み操作で syncDirty と hasUnsyncedLocalChanges が true になり、commitSyncResultToDb で false にクリアされること', async () => {
      const b1 = createNewBottle(
        { name: '書き込みテスト酒1', category: '日本酒' },
        { id: '00000000-0000-4000-8000-000000003001', nowIso: '2026-12-01T00:00:00.000Z' }
      );
      await saveBottle(b1);
      expect(await getSyncDirtyFlag()).toBe(true);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await commitSyncResultToDb({
        bottles: [b1],
        syncedAtIso: '2026-12-01T01:00:00.000Z',
      });
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // bulkOpenBottlesInDb
      const bulkRes = await bulkOpenBottlesInDb([b1.id], {
        openedDate: '2026-12-01',
        nowIso: '2026-12-01T02:00:00.000Z',
      });
      expect(bulkRes.updatedBottles).toHaveLength(1);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await commitSyncResultToDb({
        bottles: bulkRes.updatedBottles,
        syncedAtIso: '2026-12-01T03:00:00.000Z',
      });
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // applyBottleCountAdjustmentInDb
      const adjRes = await applyBottleCountAdjustmentInDb(
        {
          groupKey: generateGroupKey(b1),
          targetTotal: 2,
          targetOpened: 1,
        },
        { nowIso: '2026-12-01T04:00:00.000Z' }
      );
      expect(adjRes.plan.addedBottles).toHaveLength(1);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await commitSyncResultToDb({
        bottles: [bulkRes.updatedBottles[0]!, adjRes.plan.addedBottles[0]!],
        syncedAtIso: '2026-12-01T05:00:00.000Z',
      });
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // saveBottleWithPhotos / saveBottlesBatchWithPhotos / deleteBottle
      const p1 = makePhoto('20000000-0000-4000-8000-000000003001', b1.id);
      await saveBottleWithPhotos({ ...b1, photoIds: [p1.id], primaryPhotoId: p1.id }, [p1]);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await commitSyncResultToDb({
        bottles: [
          { ...b1, photoIds: [p1.id], primaryPhotoId: p1.id },
          adjRes.plan.addedBottles[0]!,
        ],
        syncedAtIso: '2026-12-01T06:00:00.000Z',
      });
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      await deleteBottle(b1.id, '2026-12-01T07:00:00.000Z');
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await commitSyncResultToDb({
        bottles: [{ ...b1, deleted: true, photoIds: [], primaryPhotoId: null }],
        syncedAtIso: '2026-12-01T08:00:00.000Z',
      });
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // saveBottlesBatchWithPhotos (非空)
      const bBatch = createNewBottle(
        { name: '一括登録酒', category: 'ワイン' },
        { id: '00000000-0000-4000-8000-000000003002', nowIso: '2026-12-01T09:00:00.000Z' }
      );
      await saveBottlesBatchWithPhotos([bBatch], [], []);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await commitSyncResultToDb({
        bottles: [bBatch],
        syncedAtIso: '2026-12-01T10:00:00.000Z',
      });
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // savePhoto (非空)
      const pDirect = makePhoto('20000000-0000-4000-8000-000000003002', bBatch.id);
      await savePhoto(pDirect);
      expect(await hasUnsyncedLocalChanges()).toBe(true);
    });

    it('commitSyncResultToDb 中にローカル編集・別復元が発生した場合は syncDirty が true のまま保持されること', async () => {
      const b1 = createNewBottle(
        { name: '同期中保護酒', category: 'ウイスキー' },
        { id: '00000000-0000-4000-8000-000000003101', nowIso: '2026-12-01T00:00:00.000Z' }
      );
      await saveBottle({
        ...b1,
        name: '同期中に更新した名前',
        updatedAt: '2026-12-01T02:00:00.000Z',
      });

      const commitOut = await commitSyncResultToDb({
        bottles: [b1],
        syncedAtIso: '2026-12-01T03:00:00.000Z',
        snapshotBottleUpdatedAt: {
          [b1.id]: '2026-12-01T00:00:00.000Z',
        },
      });
      expect(commitOut.hasPendingLocalChanges).toBe(true);
      expect(await getSyncDirtyFlag()).toBe(true);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      // 同期中の別バックアップ復元ケース (pendingBackupRestoreAt が未処理で残存)
      await setMeta('pendingBackupRestoreAt', '2026-12-01T04:00:00.000Z', '2026-12-01T04:00:00.000Z');
      const commitWithRestore = await commitSyncResultToDb({
        bottles: [b1],
        syncedAtIso: '2026-12-01T05:00:00.000Z',
        consumedBackupRestoreAt: '2026-12-01T01:00:00.000Z',
      });
      expect(commitWithRestore.hasPendingLocalChanges).toBe(true);
      expect(await getSyncDirtyFlag()).toBe(true);
    });

    it('importBackupData / loadSampleData / clearDatabase および後方互換フォールバックが仕様どおり動作すること', async () => {
      const nonSampleBottle = createNewBottle(
        { name: '復元ボトル', category: '焼酎' },
        { id: '00000000-0000-4000-8000-000000003201', nowIso: '2026-12-01T00:00:00.000Z' }
      );
      const backup: BackupData = {
        schemaVersion: 1,
        exportedAt: '2026-12-01T01:00:00.000Z',
        bottles: [nonSampleBottle],
        photos: [],
      };

      const importRes = await importBackupData(backup, '2026-12-01T02:00:00.000Z');
      expect(importRes.success).toBe(true);
      expect(await getSyncDirtyFlag()).toBe(true);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      // loadSampleData では syncDirty === false になる
      await loadSampleData();
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // clearDatabase 後は false
      await saveBottle(nonSampleBottle);
      expect(await hasUnsyncedLocalChanges()).toBe(true);
      await clearDatabase();
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // 後方互換フォールバック: syncDirty 未設定でも pendingDeletedPhotos や pendingBackupRestoreAt があれば true
      await setMeta(
        'pendingDeletedPhotos',
        [toPhotoSyncMeta(makePhoto('20000000-0000-4000-8000-000000003202', nonSampleBottle.id))],
        '2026-12-01T03:00:00.000Z'
      );
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(true);

      await clearDatabase();
      await setMeta('pendingBackupRestoreAt', '2026-12-01T03:00:00.000Z', '2026-12-01T03:00:00.000Z');
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await hasUnsyncedLocalChanges()).toBe(true);
    });

    it('R-S9: サンプルデータ入りバックアップを importBackupData した場合は pendingBackupRestoreAt が削除され hasUnsyncedLocalChanges が false になること', async () => {
      await loadSampleData();
      const sampleBackup = await exportBackupData('2026-12-02T00:00:00.000Z');
      await clearDatabase();

      // 事前に pendingBackupRestoreAt が存在していた状態でもクリアされることを確認
      await setMeta('pendingBackupRestoreAt', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');

      const sampleImportRes = await importBackupData(sampleBackup, '2026-12-02T01:00:00.000Z');
      expect(sampleImportRes.success).toBe(true);
      expect(await getMeta('isSampleDataLoaded')).toBe(true);
      expect(await getSyncDirtyFlag()).toBe(false);
      expect(await getMeta('pendingBackupRestoreAt')).toBeUndefined();
      expect(await hasUnsyncedLocalChanges()).toBe(false);

      // 非サンプルの通常バックアップ復元では従来どおり pendingBackupRestoreAt が設定されること
      const userBottle = createNewBottle(
        { name: '通常復元ボトル', category: '日本酒' },
        { id: '00000000-0000-4000-8000-000000003301', nowIso: '2026-12-01T00:00:00.000Z' }
      );
      const userBackup: BackupData = {
        schemaVersion: 1,
        exportedAt: '2026-12-02T02:00:00.000Z',
        bottles: [userBottle],
        photos: [],
      };
      const userImportRes = await importBackupData(userBackup, '2026-12-02T03:00:00.000Z');
      expect(userImportRes.success).toBe(true);
      expect(await getMeta('isSampleDataLoaded')).toBe(false);
      expect(await getSyncDirtyFlag()).toBe(true);
      expect(await getMeta<string>('pendingBackupRestoreAt')).toBeDefined();
      expect(await hasUnsyncedLocalChanges()).toBe(true);
    });
  });

  describe('R-S4: runReadWriteTx 統一と異常系ロールバック保護', () => {
    const injectMidTxMetaPutFailure = (errorMessage: string) => {
      const origPut = IDBObjectStore.prototype.put;
      return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey
      ) {
        if (this.name === 'meta') {
          throw new Error(errorMessage);
        }
        return origPut.call(this, value, key);
      });
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('runReadWriteTx 内で例外が発生した場合、先行 put がロールバックされ tx.done の Unhandled Rejection を起こさず例外伝播すること', async () => {
      const existing = createNewBottle(
        { name: '既存維持ボトル', category: '日本酒' },
        { id: '00000000-0000-4000-8000-000000004001', nowIso: '2026-12-03T00:00:00.000Z' }
      );
      await saveBottle(existing);

      const newBottle = createNewBottle(
        { name: '途中失敗ボトル', category: '焼酎' },
        { id: '00000000-0000-4000-8000-000000004002', nowIso: '2026-12-03T01:00:00.000Z' }
      );

      const unhandledErrors: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandledErrors.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        await expect(
          runReadWriteTx(['bottles', 'meta'], async (tx) => {
            await tx.objectStore('bottles').put(newBottle);
            throw new Error('simulated mid-tx failure');
          })
        ).rejects.toThrow('simulated mid-tx failure');

        // イベントループを1拍待っても unhandledRejection が発生しないこと
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(unhandledErrors).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      const bottles = await getAllBottles(true);
      expect(bottles).toEqual([existing]);
    });

    it('saveBottleWithPhotos / deleteBottle / commitSyncResultToDb / loadSampleData が途中失敗時にロールバックし部分書き込みを残さないこと', async () => {
      const initialBottle = createNewBottle(
        { name: '保護対象ボトル', category: 'ウイスキー' },
        { id: '00000000-0000-4000-8000-000000004101', nowIso: '2026-12-03T00:00:00.000Z' }
      );
      await saveBottle(initialBottle);
      const initialLastSync = '2026-12-02T00:00:00.000Z';
      await setMeta('lastSyncAt', initialLastSync, initialLastSync);
      await setMeta('syncDirty', false, initialLastSync);

      const spy = injectMidTxMetaPutFailure('QuotaExceededError simulated');

      // 1. saveBottleWithPhotos（bottles への put 成功後、meta への put で失敗）
      const newBottle = createNewBottle(
        { name: '保存失敗ボトル', category: 'ジン' },
        { id: '00000000-0000-4000-8000-000000004102', nowIso: '2026-12-03T02:00:00.000Z' }
      );
      await expect(saveBottleWithPhotos(newBottle, [])).rejects.toThrow('QuotaExceededError simulated');
      expect(await getAllBottles(true)).toEqual([initialBottle]);

      // 2. deleteBottle（bottles の deleted=true 書込後、meta で失敗 → deleted=false のまま保護）
      await expect(deleteBottle(initialBottle.id, '2026-12-03T03:00:00.000Z')).rejects.toThrow(
        'QuotaExceededError simulated'
      );
      expect((await getBottle(initialBottle.id))?.deleted).toBe(false);

      // 3. commitSyncResultToDb（bottles put 後、meta で失敗 → 既存データと lastSyncAt を保護）
      await expect(
        commitSyncResultToDb({
          bottles: [
            initialBottle,
            createNewBottle(
              { name: '同期途中ボトル', category: 'ビール' },
              { id: '00000000-0000-4000-8000-000000004103', nowIso: '2026-12-03T04:00:00.000Z' }
            ),
          ],
          syncedAtIso: '2026-12-03T04:00:00.000Z',
        })
      ).rejects.toThrow('QuotaExceededError simulated');
      expect(await getAllBottles(true)).toEqual([initialBottle]);
      expect(await getMeta('lastSyncAt')).toBe(initialLastSync);

      // 4. loadSampleData（bottles/photos の clear + put 後、meta で失敗 → 既存データ保護）
      await expect(loadSampleData()).rejects.toThrow('QuotaExceededError simulated');
      expect(await getAllBottles(true)).toEqual([initialBottle]);
      expect(await getMeta('isSampleDataLoaded')).toBeUndefined();

      spy.mockRestore();
    });

    it('importBackupData のトランザクション途中失敗時は例外を送出せず { success: false, error } を返し既存データを保護すること', async () => {
      const existingBottle = createNewBottle(
        { name: '復元前既存ボトル', category: 'ワイン' },
        { id: '00000000-0000-4000-8000-000000004201', nowIso: '2026-12-03T00:00:00.000Z' }
      );
      await saveBottle(existingBottle);

      const backupToImport: BackupData = {
        schemaVersion: 1,
        exportedAt: '2026-12-03T05:00:00.000Z',
        bottles: [
          createNewBottle(
            { name: '復元対象ボトル', category: '日本酒' },
            { id: '00000000-0000-4000-8000-000000004202', nowIso: '2026-12-03T05:00:00.000Z' }
          ),
        ],
        photos: [],
      };

      const spy = injectMidTxMetaPutFailure('import tx write error');
      const res = await importBackupData(backupToImport, '2026-12-03T05:00:00.000Z');
      spy.mockRestore();

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error).toContain('データベースへの書き込み中にエラーが発生しました');
        expect(res.error).toContain('import tx write error');
      }
      expect(await getAllBottles(true)).toEqual([existingBottle]);
    });
  });

  describe('R-N3 / R-S5: 編集時未変更写真スキップ時の整合性と resolvePhotosWithCache', () => {
    it('saveBottleWithPhotos(updatedBottle, []) で既存写真を維持し、photoIds から外した写真のみ物理削除＋pendingDeletedPhotos 退避されること', async () => {
      const bottleId = '00000000-0000-4000-8000-000000004301';
      const photoBase = SAMPLE_PHOTOS[0]!;
      const p1: PhotoRecord = {
        ...photoBase,
        id: '00000000-0000-4000-8000-000000004311',
        bottleId,
        driveFileId: 'drive-photo-4311',
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        deleted: false,
      };
      const p2: PhotoRecord = {
        ...photoBase,
        id: '00000000-0000-4000-8000-000000004312',
        bottleId,
        driveFileId: null,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        deleted: false,
      };
      const bottle = createNewBottle(
        {
          name: '未変更写真維持テスト',
          category: '日本酒',
          photoIds: [p1.id, p2.id],
          primaryPhotoId: p1.id,
        },
        { id: bottleId, nowIso: '2026-12-03T00:00:00.000Z' }
      );

      await saveBottleWithPhotos(bottle, [p1, p2]);
      expect((await getPhotosByBottleId(bottleId, false)).map((p) => p.id)).toEqual([p1.id, p2.id]);

      // メモのみ更新して未変更写真を空配列で渡しても既存写真は維持される
      const editedTextOnly: BottleRecord = {
        ...bottle,
        tastingNote: 'テキストのみ編集',
        updatedAt: '2026-12-03T01:00:00.000Z',
      };
      await saveBottleWithPhotos(editedTextOnly, []);
      expect((await getPhotosByBottleId(bottleId, false)).map((p) => p.id)).toEqual([p1.id, p2.id]);

      // 1枚（Drive同期済み p1）を photoIds から外して保存すると、p1 のみ物理削除＋pendingDeletedPhotos 退避される
      const editedRemovedOne: BottleRecord = {
        ...editedTextOnly,
        photoIds: [p2.id],
        primaryPhotoId: p2.id,
        updatedAt: '2026-12-03T02:00:00.000Z',
      };
      await saveBottleWithPhotos(editedRemovedOne, []);

      expect((await getPhotosByBottleId(bottleId, false)).map((p) => p.id)).toEqual([p2.id]);
      expect(await getPhoto(p1.id)).toBeUndefined();
      const pendingDeleted = await getPendingDeletedPhotos();
      expect(pendingDeleted.map((p) => p.id)).toContain(p1.id);
    });

    it('resolvePhotosWithCache が全件キャッシュ時は IndexedDB I/O 0 回で返却し、部分キャッシュ時は不足 ID のみ取得して photoIds の順序で返すこと', async () => {
      const bottleId = '00000000-0000-4000-8000-000000004320';
      const photoBase = SAMPLE_PHOTOS[0]!;
      const p1: PhotoRecord = {
        ...photoBase,
        id: '00000000-0000-4000-8000-000000004321',
        bottleId,
        driveFileId: null,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        deleted: false,
      };
      const p2: PhotoRecord = {
        ...photoBase,
        id: '00000000-0000-4000-8000-000000004322',
        bottleId,
        driveFileId: null,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        deleted: false,
      };
      const p3: PhotoRecord = {
        ...photoBase,
        id: '00000000-0000-4000-8000-000000004323',
        bottleId,
        driveFileId: null,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        deleted: false,
      };
      await savePhotos([p1, p2, p3]);

      const requestedKeys: unknown[] = [];
      const originalGet = IDBObjectStore.prototype.get;
      const getSpy = vi
        .spyOn(IDBObjectStore.prototype, 'get')
        .mockImplementation(function (this: IDBObjectStore, query) {
          requestedKeys.push(query);
          return originalGet.call(this, query);
        });

      try {
        // 1. 全件キャッシュ済みなら IndexedDB I/O 0 回でそのまま順序維持返却
        const fullCache = new Map<string, PhotoRecord>([
          [p1.id, p1],
          [p2.id, p2],
        ]);
        const cachedResult = await resolvePhotosWithCache([p2.id, p1.id], fullCache);
        expect(cachedResult.map((p) => p.id)).toEqual([p2.id, p1.id]);
        expect(requestedKeys).toEqual([]);

        // 2. 一部だけキャッシュにある場合は不足 ID (p3, p2) のみ DB 取得し、p1 はキャッシュのまま photoIds 順で統合
        const p1Cached: PhotoRecord = {
          ...p1,
          updatedAt: '2026-12-03T12:00:00.000Z',
        };
        const partialCache = new Map<string, PhotoRecord>([[p1.id, p1Cached]]);
        const fetchedResult = await resolvePhotosWithCache([p3.id, p1.id, p2.id], partialCache);
        expect(requestedKeys).toEqual([p3.id, p2.id]);
        expect(fetchedResult.map((p) => p.id)).toEqual([p3.id, p1.id, p2.id]);
        expect(fetchedResult[1]).toBe(p1Cached);
      } finally {
        getSpy.mockRestore();
      }
    });
  });

  describe('Opus 再監査 PR 1: pendingRemotePhotos の削除・復元・初期化時整合クリア', () => {
    const seedPendingRemoteForTwoBottles = async () => {
      const b1 = createNewBottle(
        {
          name: '未到着写真あり1',
          category: '日本酒',
          photoIds: ['11111111-1111-4111-8111-111111111101'],
          primaryPhotoId: '11111111-1111-4111-8111-111111111101',
        },
        { id: '00000000-0000-4000-8000-000000004401', nowIso: '2026-12-03T00:00:00.000Z' }
      );
      const b2 = createNewBottle(
        {
          name: '未到着写真あり2',
          category: 'ワイン',
          photoIds: ['11111111-1111-4111-8111-111111111102'],
          primaryPhotoId: '11111111-1111-4111-8111-111111111102',
        },
        { id: '00000000-0000-4000-8000-000000004402', nowIso: '2026-12-03T00:00:00.000Z' }
      );

      await commitSyncResultToDb({
        bottles: [b1, b2],
        photosToPurge: [],
        photosToUpsert: [],
        syncedAtIso: '2026-12-03T01:00:00.000Z',
      });

      return { b1, b2 };
    };

    it('deleteBottle および applyBottleCountAdjustmentInDb (削除モード) で対象ボトルの pendingRemotePhotos のみが除去されること', async () => {
      const { b1, b2 } = await seedPendingRemoteForTwoBottles();

      expect(await getPendingRemotePhotos()).toEqual({
        [b1.id]: {
          photoIds: ['11111111-1111-4111-8111-111111111101'],
          primaryPhotoId: '11111111-1111-4111-8111-111111111101',
        },
        [b2.id]: {
          photoIds: ['11111111-1111-4111-8111-111111111102'],
          primaryPhotoId: '11111111-1111-4111-8111-111111111102',
        },
      });

      // b1 を deleteBottle で削除すると b1 のみ除去され b2 は残る
      await deleteBottle(b1.id, '2026-12-03T02:00:00.000Z');
      expect(await getPendingRemotePhotos()).toEqual({
        [b2.id]: {
          photoIds: ['11111111-1111-4111-8111-111111111102'],
          primaryPhotoId: '11111111-1111-4111-8111-111111111102',
        },
      });

      // b2 を applyBottleCountAdjustmentInDb (removalMode: 'delete') で削除するとキー自体が空になり解消
      await applyBottleCountAdjustmentInDb(
        {
          groupKey: generateGroupKey(b2),
          targetTotal: 0,
          targetOpened: 0,
          removalMode: 'delete',
        },
        { nowIso: '2026-12-03T03:00:00.000Z' }
      );
      expect(await getPendingRemotePhotos()).toEqual({});
      expect(await getMeta('pendingRemotePhotos')).toBeUndefined();
    });

    it('importBackupData・loadSampleData・clearDatabase の各操作で pendingRemotePhotos が整合クリアされること', async () => {
      // 1. importBackupData でクリア
      await seedPendingRemoteForTwoBottles();
      expect(Object.keys(await getPendingRemotePhotos())).toHaveLength(2);
      const backupRes = await importBackupData(
        {
          schemaVersion: 1,
          exportedAt: '2026-12-03T02:00:00.000Z',
          bottles: [
            createNewBottle(
              { name: '復元ボトル', category: '日本酒' },
              { id: '00000000-0000-4000-8000-000000004410', nowIso: '2026-12-03T02:00:00.000Z' }
            ),
          ],
          photos: [],
        },
        '2026-12-03T02:00:00.000Z'
      );
      expect(backupRes.success).toBe(true);
      expect(await getPendingRemotePhotos()).toEqual({});

      // 2. loadSampleData でクリア
      await seedPendingRemoteForTwoBottles();
      expect(Object.keys(await getPendingRemotePhotos())).toHaveLength(2);
      await loadSampleData();
      expect(await getPendingRemotePhotos()).toEqual({});

      // 3. clearDatabase でクリア
      await seedPendingRemoteForTwoBottles();
      expect(Object.keys(await getPendingRemotePhotos())).toHaveLength(2);
      await clearDatabase();
      expect(await getPendingRemotePhotos()).toEqual({});
    });
  });
});

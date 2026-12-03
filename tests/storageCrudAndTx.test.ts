import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  clearDatabase,
  getDb,
  closeDb,
  getAllBottles,
  getBottle,
  saveBottle,
  saveBottles,
  deleteBottle,
  getAllPhotos,
  getAllPhotoSyncEntries,
  getPhoto,
  getPhotosByBottleId,
  savePhoto,
  savePhotos,
  getMeta,
  setMeta,
  importBackupData,
  loadSampleData,
  saveBottleWithPhotos,
  commitSyncResultToDb,
} from '../src/storage/db';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import { runReadWriteTx } from '../src/storage/dbConnection';
import { createNewBottle } from '../src/domain/bottleUtils';
import { BackupData, PhotoRecord } from '../src/types/sake';

describe('storage CRUD・初期化・トランザクション保護 テスト', () => {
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

});

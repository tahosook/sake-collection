import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  closeDb,
  getDb,
  clearDatabase,
  getAllBottles,
  getBottle,
  saveBottle,
  saveBottles,
  deleteBottle,
  getAllPhotos,
  getPhoto,
  getPhotosByBottleId,
  getPhotosByIds,
  countPhotos,
  savePhotos,
  abortTransactionSafely,
  appendPendingDeletedPhotosInTx,
  buildClonedPhotoRecord,
  setMeta,
  exportBackupData,
  importBackupData,
  saveBottleWithPhotos,
  bulkOpenBottlesInDb,
  applyBottleCountAdjustmentInDb,
  getPendingDeletedPhotos,
} from '../src/storage/db';
import { SAMPLE_PHOTOS } from '../src/data/sampleData';
import { createNewBottle } from '../src/domain/bottleUtils';
import { generateGroupKey } from '../src/domain/sortAndGroup';
import { mergeBottleCollections, toPhotoSyncMeta } from '../src/domain/syncMerge';
import { validateBackupData } from '../src/domain/validation';
import { BottleRecord, PhotoRecord } from '../src/types/sake';
import { resolvePhotosWithCache } from '../src/storage/useBottlePhotos';

describe('storage 一括操作・写真ヘルパー・キャッシュ解決 テスト', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(() => {
    closeDb();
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

});

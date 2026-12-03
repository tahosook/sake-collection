import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  closeDb,
  clearDatabase,
  saveBottle,
  saveBottles,
  deleteBottle,
  savePhoto,
  savePhotos,
  getMeta,
  setMeta,
  exportBackupData,
  importBackupData,
  loadSampleData,
  saveBottleWithPhotos,
  saveBottlesBatchWithPhotos,
  bulkOpenBottlesInDb,
  applyBottleCountAdjustmentInDb,
  commitSyncResultToDb,
  getPendingRemotePhotos,
  getSyncDirtyFlag,
  hasUnsyncedLocalChanges,
} from '../src/storage/db';
import { SAMPLE_PHOTOS } from '../src/data/sampleData';
import { createNewBottle } from '../src/domain/bottleUtils';
import { generateGroupKey } from '../src/domain/sortAndGroup';
import { toPhotoSyncMeta } from '../src/domain/syncMerge';
import { BackupData, PhotoRecord } from '../src/types/sake';

describe('storage syncDirty・pendingRemotePhotos 同期メタ管理 テスト', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  afterEach(() => {
    closeDb();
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

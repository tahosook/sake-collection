import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  executeFullSync,
  OFFLINE_SYNC_ERROR_MESSAGE,
} from '../src/services/syncService';
import {
  getDb,
  clearDatabase,
  saveBottle,
  saveBottleWithPhotos,
  getBottle,
  getPhoto,
  saveSyncConfig,
  exportBackupData,
  getPendingRemotePhotos,
  commitSyncResultToDb,
} from '../src/storage/db';
import { validateBackupData } from '../src/domain/validation';
import { BottleRecord, PhotoRecord, SyncConnectionConfig } from '../src/types/sake';
import { SAMPLE_PHOTOS } from '../src/data/sampleData';
import { createGasTestHarness } from './helpers/gasTestHarness';
import {
  createTestBottle,
  createTestPhotoRecord,
  setupSyncServiceTestHooks,
} from './helpers/syncServiceFixtures';

describe('同期クライアントサービス × 本番 GAS 結合テスト: 未到着写真保護・写真消失連鎖の遮断', () => {
  setupSyncServiceTestHooks();

  describe('新規 2 (Opus 再監査 PR 1): 写真消失連鎖の遮断 (executeFullSync × GAS)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const setMockClock = (
      harness: ReturnType<typeof createGasTestHarness>,
      iso: string
    ): void => {
      vi.setSystemTime(new Date(iso));
      harness.setNowIso(iso);
    };

    interface ClientDbSnapshot {
      bottles: BottleRecord[];
      photos: PhotoRecord[];
      meta: Array<{ key: string; value: unknown; updatedAt: string }>;
    }

    const snapshotClientDb = async (): Promise<ClientDbSnapshot> => {
      const db = await getDb();
      const tx = db.transaction(['bottles', 'photos', 'meta'], 'readonly');
      const [bottles, photos, meta] = await Promise.all([
        tx.objectStore('bottles').getAll(),
        tx.objectStore('photos').getAll(),
        tx.objectStore('meta').getAll(),
      ]);
      await tx.done;
      return { bottles, photos, meta };
    };

    const restoreClientDb = async (snapshot: ClientDbSnapshot): Promise<void> => {
      await clearDatabase();
      const db = await getDb();
      const tx = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
      for (const b of snapshot.bottles) {
        await tx.objectStore('bottles').put(b);
      }
      for (const p of snapshot.photos) {
        await tx.objectStore('photos').put(p);
      }
      for (const m of snapshot.meta) {
        await tx.objectStore('meta').put(m);
      }
      await tx.done;
    };

    const createHarnessFetch = (
      harness: ReturnType<typeof createGasTestHarness>,
      options: { failUpload?: () => boolean } = {}
    ) => {
      return vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const payload = JSON.parse(init?.body as string) as { action: string };
        if (payload.action === 'upload_photo' && options.failUpload?.()) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });
    };

    const sharedConfig: SyncConnectionConfig = {
      gasUrl: 'https://mock-gas.local/sync',
      passphrase: 'reaudit-pr1-test-passphrase-32ch',
      source: 'manual',
      updatedAt: '2026-12-03T00:00:00.000Z',
    };

    it('順序 1: 端末B編集 → 端末A復旧アップロード → 端末B再同期 で Drive 写真・編集内容・バックアップ整合性がすべて保護されること', async () => {
      const t1 = '2026-12-03T01:00:00.000Z';
      const t2 = '2026-12-03T01:10:00.000Z';
      vi.setSystemTime(new Date(t1));
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: t1,
      });
      const bottleId = '00000000-0000-4000-8000-000000006101';
      const photoId = '11111111-0000-4000-8000-000000006101';

      const bA = createTestBottle({
        id: bottleId,
        name: '消失連鎖テスト酒',
        photoIds: [photoId],
        primaryPhotoId: photoId,
        tastingNote: '初期メモ',
        createdAt: t1,
        updatedAt: t1,
      });
      const pA = createTestPhotoRecord({
        id: photoId,
        bottleId,
        driveFileId: null,
        createdAt: t1,
        updatedAt: t1,
      });

      // 1. 端末A: Phase 2 upload_photo で通信断
      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(bA, [pA]);
      let failOnce = true;
      globalThis.fetch = createHarnessFetch(harness, {
        failUpload: () => {
          if (failOnce) {
            failOnce = false;
            return true;
          }
          return false;
        },
      });
      await expect(executeFullSync({ config: sharedConfig })).rejects.toThrow(
        OFFLINE_SYNC_ERROR_MESSAGE
      );
      const snapA1 = await snapshotClientDb();

      // 2. 端末B (空端末): 同期 → B.photoIds = [] かつ meta.pendingRemotePhotos に P1 退避
      await clearDatabase();
      await saveSyncConfig(sharedConfig);
      const syncB1 = await executeFullSync({ config: sharedConfig });
      expect(syncB1.success).toBe(true);
      expect(await getPendingRemotePhotos()).toEqual({
        [bottleId]: { photoIds: [photoId], primaryPhotoId: photoId },
      });

      const bottleOnB1 = await getBottle(bottleId);
      expect(bottleOnB1?.photoIds).toEqual([]);
      await saveBottle({
        ...bottleOnB1!,
        tastingNote: '端末Bでの編集メモ',
        updatedAt: t2,
      });
      const snapBEdited = await snapshotClientDb();

      // 3. 端末A: 復旧同期 → Drive アップロード完了
      await restoreClientDb(snapA1);
      setMockClock(harness, '2026-12-03T01:15:00.000Z');
      const syncA2 = await executeFullSync({ config: sharedConfig });
      expect(syncA2.uploadedCount).toBe(1);
      const snapA2 = await snapshotClientDb();
      const uploadedDriveFileId = (await getPhoto(photoId))?.driveFileId;
      expect(uploadedDriveFileId).toBeTruthy();

      // 4. 端末B: 再同期 → 編集と未到着 P1 を送信合流し P1 ダウンロード＆pendingRemotePhotos クリア
      await restoreClientDb(snapBEdited);
      setMockClock(harness, '2026-12-03T01:20:00.000Z');
      const syncB2 = await executeFullSync({ config: sharedConfig });
      expect(syncB2.downloadedCount).toBe(1);
      expect(syncB2.warnings).toBeUndefined();

      expect(harness.getDriveFile(uploadedDriveFileId!)?.trashed).toBe(false);
      const bottleOnB2 = await getBottle(bottleId);
      expect(bottleOnB2?.tastingNote).toBe('端末Bでの編集メモ');
      expect(bottleOnB2?.photoIds).toEqual([photoId]);
      expect(bottleOnB2?.primaryPhotoId).toBe(photoId);
      expect(await getPhoto(photoId)).toBeDefined();
      expect(await getPendingRemotePhotos()).toEqual({});
      expect(validateBackupData(await exportBackupData()).success).toBe(true);

      // 5. 端末A: 再同期しても写真と端末Bの編集内容が両方揃うこと
      await restoreClientDb(snapA2);
      setMockClock(harness, '2026-12-03T01:25:00.000Z');
      await executeFullSync({ config: sharedConfig });
      const bottleOnA3 = await getBottle(bottleId);
      expect(bottleOnA3?.tastingNote).toBe('端末Bでの編集メモ');
      expect(bottleOnA3?.photoIds).toEqual([photoId]);
      expect(await getPhoto(photoId)).toBeDefined();
      expect(harness.getDriveFile(uploadedDriveFileId!)?.trashed).toBe(false);
    });

    it('順序 2: 端末Bが編集して先に同期しても P1 が削除されず、端末A復旧後の再同期で全端末に揃うこと', async () => {
      const t1 = '2026-12-03T02:00:00.000Z';
      const t2 = '2026-12-03T02:10:00.000Z';
      vi.setSystemTime(new Date(t1));
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: t1,
      });
      const bottleId = '00000000-0000-4000-8000-000000006102';
      const photoId = '11111111-0000-4000-8000-000000006102';

      const bA = createTestBottle({
        id: bottleId,
        name: '先行同期テスト酒',
        photoIds: [photoId],
        primaryPhotoId: photoId,
        tastingNote: '初期メモ',
        createdAt: t1,
        updatedAt: t1,
      });
      const pA = createTestPhotoRecord({
        id: photoId,
        bottleId,
        driveFileId: null,
        createdAt: t1,
        updatedAt: t1,
      });

      // 1. 端末A: Phase 2 で停止
      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(bA, [pA]);
      let failOnce = true;
      globalThis.fetch = createHarnessFetch(harness, {
        failUpload: () => {
          if (failOnce) {
            failOnce = false;
            return true;
          }
          return false;
        },
      });
      await expect(executeFullSync({ config: sharedConfig })).rejects.toThrow(
        OFFLINE_SYNC_ERROR_MESSAGE
      );
      const snapA1 = await snapshotClientDb();

      // 2. 端末B: 初回同期 → テキスト編集 → 端末Aより先に同期
      await clearDatabase();
      await saveSyncConfig(sharedConfig);
      await executeFullSync({ config: sharedConfig });
      const bottleOnB1 = await getBottle(bottleId);
      await saveBottle({
        ...bottleOnB1!,
        tastingNote: '端末B先行同期メモ',
        updatedAt: t2,
      });

      setMockClock(harness, '2026-12-03T02:12:00.000Z');
      const syncBFirst = await executeFullSync({ config: sharedConfig });
      expect(syncBFirst.success).toBe(true);
      expect(syncBFirst.warnings).toBeDefined();
      expect(await getPendingRemotePhotos()).toEqual({
        [bottleId]: { photoIds: [photoId], primaryPhotoId: photoId },
      });
      const snapB2 = await snapshotClientDb();

      // 3. 端末A: 復旧同期 → P1 が deleted:false のまま生存しているので upload_photo が動き、端末Bの編集も受け取る
      await restoreClientDb(snapA1);
      setMockClock(harness, '2026-12-03T02:20:00.000Z');
      const syncA2 = await executeFullSync({ config: sharedConfig });
      expect(syncA2.uploadedCount).toBe(1);
      const driveFileId = (await getPhoto(photoId))?.driveFileId;
      expect(driveFileId).toBeTruthy();
      expect((await getBottle(bottleId))?.tastingNote).toBe('端末B先行同期メモ');

      // 4. 端末B: 再同期 → P1 ダウンロード・pendingRemotePhotos クリア
      await restoreClientDb(snapB2);
      setMockClock(harness, '2026-12-03T02:25:00.000Z');
      const syncB3 = await executeFullSync({ config: sharedConfig });
      expect(syncB3.downloadedCount).toBe(1);
      expect(await getPendingRemotePhotos()).toEqual({});
      expect((await getBottle(bottleId))?.photoIds).toEqual([photoId]);
      expect((await getBottle(bottleId))?.tastingNote).toBe('端末B先行同期メモ');
      expect(harness.getDriveFile(driveFileId!)?.trashed).toBe(false);
    });

    it('端末Bで新写真 P2 を追加して同期しても未到着の P1 が消失せず [P2, P1] の両方が保護されること', async () => {
      const t1 = '2026-12-03T03:00:00.000Z';
      const t2 = '2026-12-03T03:10:00.000Z';
      vi.setSystemTime(new Date(t1));
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: t1,
      });
      const bottleId = '00000000-0000-4000-8000-000000006103';
      const p1Id = '11111111-0000-4000-8000-000000006103';
      const p2Id = '22222222-0000-4000-8000-000000006103';

      const bA = createTestBottle({
        id: bottleId,
        name: '新写真共存テスト酒',
        photoIds: [p1Id],
        primaryPhotoId: p1Id,
        createdAt: t1,
        updatedAt: t1,
      });
      const p1 = createTestPhotoRecord({
        id: p1Id,
        bottleId,
        driveFileId: null,
        createdAt: t1,
        updatedAt: t1,
      });

      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(bA, [p1]);
      let failOnce = true;
      globalThis.fetch = createHarnessFetch(harness, {
        failUpload: () => {
          if (failOnce) {
            failOnce = false;
            return true;
          }
          return false;
        },
      });
      await expect(executeFullSync({ config: sharedConfig })).rejects.toThrow(
        OFFLINE_SYNC_ERROR_MESSAGE
      );
      const snapA1 = await snapshotClientDb();

      // 端末B: 初回同期後、B 上で新写真 P2 を追加保存
      await clearDatabase();
      await saveSyncConfig(sharedConfig);
      await executeFullSync({ config: sharedConfig });
      const bottleOnB = await getBottle(bottleId);
      const p2 = createTestPhotoRecord({
        id: p2Id,
        bottleId,
        dataUrl: SAMPLE_PHOTOS[1]!.dataUrl,
        contentHash: SAMPLE_PHOTOS[1]!.contentHash,
        byteSize: SAMPLE_PHOTOS[1]!.byteSize,
        width: SAMPLE_PHOTOS[1]!.width,
        height: SAMPLE_PHOTOS[1]!.height,
        driveFileId: null,
        createdAt: t2,
        updatedAt: t2,
      });
      await saveBottleWithPhotos(
        {
          ...bottleOnB!,
          photoIds: [p2Id],
          primaryPhotoId: p2Id,
          updatedAt: t2,
        },
        [p2]
      );
      const snapBWithP2 = await snapshotClientDb();

      // 端末A 復旧アップロード完了
      await restoreClientDb(snapA1);
      setMockClock(harness, '2026-12-03T03:15:00.000Z');
      await executeFullSync({ config: sharedConfig });
      const p1DriveId = (await getPhoto(p1Id))?.driveFileId;
      expect(p1DriveId).toBeTruthy();

      // 端末B 同期 → P2 アップロード＆P1 ダウンロードの両方が完了し [p2Id, p1Id] が揃う
      await restoreClientDb(snapBWithP2);
      setMockClock(harness, '2026-12-03T03:20:00.000Z');
      const syncB = await executeFullSync({ config: sharedConfig });
      expect(syncB.uploadedCount).toBe(1);
      expect(syncB.downloadedCount).toBe(1);

      const finalBottle = await getBottle(bottleId);
      expect(finalBottle?.photoIds).toEqual([p2Id, p1Id]);
      expect(finalBottle?.primaryPhotoId).toBe(p2Id);
      expect(await getPhoto(p1Id)).toBeDefined();
      expect(await getPhoto(p2Id)).toBeDefined();
      expect(await getPendingRemotePhotos()).toEqual({});
      expect(harness.listActiveDriveFileIds()).toHaveLength(2);
      expect(validateBackupData(await exportBackupData()).success).toBe(true);
    });

    it('端末A自身が未アップロード写真を削除して同期した場合、無編集の端末Bでゾンビ復活せず pendingRemotePhotos がクリアされること', async () => {
      const t1 = '2026-12-03T04:00:00.000Z';
      const t2 = '2026-12-03T04:10:00.000Z';
      vi.setSystemTime(new Date(t1));
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: t1,
      });
      const bottleId = '00000000-0000-4000-8000-000000006104';
      const p1Id = '11111111-0000-4000-8000-000000006104';

      const bA = createTestBottle({
        id: bottleId,
        name: 'ゾンビ防止テスト酒',
        photoIds: [p1Id],
        primaryPhotoId: p1Id,
        createdAt: t1,
        updatedAt: t1,
      });
      const p1 = createTestPhotoRecord({
        id: p1Id,
        bottleId,
        driveFileId: null,
        createdAt: t1,
        updatedAt: t1,
      });

      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(bA, [p1]);
      let failOnce = true;
      globalThis.fetch = createHarnessFetch(harness, {
        failUpload: () => {
          if (failOnce) {
            failOnce = false;
            return true;
          }
          return false;
        },
      });
      await expect(executeFullSync({ config: sharedConfig })).rejects.toThrow(
        OFFLINE_SYNC_ERROR_MESSAGE
      );
      const snapA1 = await snapshotClientDb();

      // 端末B: 同期して P1 を pendingRemotePhotos に退避
      await clearDatabase();
      await saveSyncConfig(sharedConfig);
      await executeFullSync({ config: sharedConfig });
      expect(await getPendingRemotePhotos()).toEqual({
        [bottleId]: { photoIds: [p1Id], primaryPhotoId: p1Id },
      });
      const snapB1 = await snapshotClientDb();

      // 端末A: 写真 P1 を自分で外して T2 で同期（GAS 上で写真削除確定）
      await restoreClientDb(snapA1);
      await saveBottleWithPhotos(
        {
          ...bA,
          photoIds: [],
          primaryPhotoId: null,
          updatedAt: t2,
        },
        []
      );
      setMockClock(harness, '2026-12-03T04:15:00.000Z');
      await executeFullSync({ config: sharedConfig });

      // 無編集の端末B（T1）が再同期: GAS の T2 (photoIds: []) が勝ち pendingRemotePhotos 自動クリア
      await restoreClientDb(snapB1);
      setMockClock(harness, '2026-12-03T04:20:00.000Z');
      const syncB2 = await executeFullSync({ config: sharedConfig });
      expect(syncB2.warnings).toBeUndefined();
      expect(await getPendingRemotePhotos()).toEqual({});
      expect((await getBottle(bottleId))?.photoIds).toEqual([]);
      expect((await getBottle(bottleId))?.updatedAt).toBe(t2);
    });

    it('S2 (同期中ローカル編集保護) が発動しても pendingRemotePhotos の未到着写真参照が維持されること', async () => {
      const bottleId = '00000000-0000-4000-8000-000000006105';
      const pendingPhotoId = '11111111-0000-4000-8000-000000006105';
      const t1 = '2026-12-03T05:00:00.000Z';
      const t2 = '2026-12-03T05:05:00.000Z';
      vi.setSystemTime(new Date(t1));

      await saveSyncConfig(sharedConfig);
      const localBottleAtStart = createTestBottle({
        id: bottleId,
        name: 'S2併用保護テスト酒',
        photoIds: [],
        primaryPhotoId: null,
        tastingNote: '同期前メモ',
        createdAt: t1,
        updatedAt: t1,
      });
      const remoteWithPending: BottleRecord = {
        ...localBottleAtStart,
        photoIds: [pendingPhotoId],
        primaryPhotoId: pendingPhotoId,
      };

      // 初期状態として未到着 P1 が pendingRemotePhotos にある状態を作る
      await saveBottleWithPhotos(localBottleAtStart, []);
      await commitSyncResultToDb({
        bottles: [remoteWithPending],
        photosToPurge: [],
        photosToUpsert: [],
        syncedAtIso: t1,
      });
      expect(await getPendingRemotePhotos()).toEqual({
        [bottleId]: { photoIds: [pendingPhotoId], primaryPhotoId: pendingPhotoId },
      });

      // 次回同期中に、Phase 1 応答直前にユーザーがローカル編集を行う（S2 発動）
      let sentBottlesInPhase1: BottleRecord[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as {
          action: string;
          bottles?: BottleRecord[];
        };
        if (body.action === 'sync_metadata') {
          sentBottlesInPhase1 = body.bottles ?? [];
          // 同期中にローカル編集を差し込む
          const current = await getBottle(bottleId);
          await saveBottle({
            ...current!,
            tastingNote: '同期中にローカル編集したメモ',
            updatedAt: t2,
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [remoteWithPending],
              photoMetas: [
                {
                  id: pendingPhotoId,
                  bottleId,
                  mimeType: 'image/jpeg',
                  width: 800,
                  height: 600,
                  byteSize: 1234,
                  contentHash: 'a'.repeat(64),
                  driveFileId: null,
                  createdAt: t1,
                  updatedAt: t1,
                  deleted: false,
                },
              ],
              photosToUpload: [],
              syncedAt: '2026-12-03T05:06:00.000Z',
            }),
          } as Response;
        }
        throw new Error(`Unexpected action: ${body.action}`);
      });

      const syncRes = await executeFullSync({ config: sharedConfig });
      expect(syncRes.hasPendingLocalChanges).toBe(true);
      expect(sentBottlesInPhase1.find((b) => b.id === bottleId)?.photoIds).toEqual([pendingPhotoId]);
      expect((await getBottle(bottleId))?.tastingNote).toBe('同期中にローカル編集したメモ');
      // S2 でローカル版が保持されても pendingRemotePhotos[bottleId] は失われないこと
      expect(await getPendingRemotePhotos()).toEqual({
        [bottleId]: { photoIds: [pendingPhotoId], primaryPhotoId: pendingPhotoId },
      });
    });
  });

});

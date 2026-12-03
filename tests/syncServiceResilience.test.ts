import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import {
  fetchAutoSyncConfig,
  testSyncConnection,
  executeFullSync,
  extractGasErrorMessage,
  isDestructiveOperationInProgress,
  tryAcquireDestructiveSyncLock,
  SyncProgress,
  OFFLINE_SYNC_ERROR_MESSAGE,
  OFFLINE_CONFIG_ERROR_MESSAGE,
  OFFLINE_PING_ERROR_MESSAGE,
  SYNC_IN_PROGRESS_ERROR_MESSAGE,
  DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE,
} from '../src/services/syncService';
import {
  clearDatabase,
  saveBottleWithPhotos,
  getAllBottles,
  getBottle,
  getPhoto,
  deleteBottle,
  saveSyncConfig,
  getSyncConfig,
  exportBackupData,
  importBackupData,
} from '../src/storage/db';
import { validateBackupData } from '../src/domain/validation';
import { SyncConnectionConfig } from '../src/types/sake';
import {
  dummyConfig,
  createTestBottle,
  createTestPhotoRecord,
  setupSyncServiceTestHooks,
} from './helpers/syncServiceFixtures';

describe('同期クライアントサービス: 削除復元整合・オフライン耐性・自動再取得・排他制御', () => {
  setupSyncServiceTestHooks();

  describe('削除済みボトルとバックアップ復元整合性 (監査指摘 1-1 Must)', () => {
    it('不具合再現シーケンス: 写真付きボトル登録 → 同期 → 削除 → 再同期 → バックアップ書き出し → 復元が完全に成功すること', async () => {
      await saveSyncConfig(dummyConfig);

      // 1. 写真付きボトル登録
      const bottleId = '00000000-0000-4000-8000-000000000001';
      const photoId = '11111111-0000-4000-8000-000000000001';
      const b1 = createTestBottle({
        id: bottleId,
        name: '消される酒',
        photoIds: [photoId],
        primaryPhotoId: photoId,
      });
      const p1 = createTestPhotoRecord({
        id: photoId,
        bottleId: b1.id,
        driveFileId: null, // 未同期
      });
      await saveBottleWithPhotos(b1, [p1]);

      // 2. 初回同期 (Phase 1: メタデータ同期, Phase 2: 写真アップロード)
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [b1],
              photoMetas: [
                {
                  id: p1.id,
                  bottleId: p1.bottleId,
                  mimeType: p1.mimeType,
                  width: p1.width,
                  height: p1.height,
                  byteSize: p1.byteSize,
                  contentHash: p1.contentHash,
                  driveFileId: null,
                  createdAt: p1.createdAt,
                  updatedAt: p1.updatedAt,
                  deleted: false,
                },
              ],
              photosToUpload: [p1.id],
              syncedAt: '2026-11-10T12:00:00.000Z',
            }),
          } as Response);
        }
        if (body.action === 'upload_photo') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              photoId: p1.id,
              driveFileId: 'drive-synced-p1',
              deduplicated: false,
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const syncRes1 = await executeFullSync({ config: dummyConfig });
      expect(syncRes1.success).toBe(true);
      expect(syncRes1.uploadedCount).toBe(1);

      // 初回同期完了の確認: driveFileId が確定していること
      const p1Synced = await getPhoto(photoId);
      expect(p1Synced?.driveFileId).toBe('drive-synced-p1');

      // 3. ボトルを論理削除
      const deleteTime = '2026-11-10T13:00:00.000Z';
      await deleteBottle(bottleId, deleteTime);

      // 削除直後の確認
      const b1Deleted = await getBottle(bottleId);
      expect(b1Deleted?.deleted).toBe(true);
      expect(b1Deleted?.photoIds).toEqual([]); // photoIds はクリアされる
      expect(await getPhoto(photoId)).toBeUndefined(); // ローカルからは即時物理削除

      // 4. 2回目の同期 (削除状態の伝播と同期確定)
      const remoteDeletedBottle = {
        ...b1,
        deleted: true,
        updatedAt: deleteTime,
        photoIds: [],
        primaryPhotoId: null,
      };
      const remoteDeletedPhotoMeta = {
        id: p1.id,
        bottleId: b1.id,
        mimeType: p1.mimeType,
        width: p1.width,
        height: p1.height,
        byteSize: p1.byteSize,
        contentHash: p1.contentHash,
        driveFileId: 'drive-synced-p1',
        createdAt: p1.createdAt,
        updatedAt: deleteTime,
        deleted: true,
      };

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [remoteDeletedBottle],
              photoMetas: [remoteDeletedPhotoMeta],
              photosToUpload: [],
              syncedAt: '2026-11-10T14:00:00.000Z',
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const syncRes2 = await executeFullSync({ config: dummyConfig });
      expect(syncRes2.success).toBe(true);

      // 5. バックアップ書き出し
      const backup = await exportBackupData();
      expect(backup.bottles).toHaveLength(1);
      expect(backup.bottles[0]?.deleted).toBe(true);
      expect(backup.bottles[0]?.photoIds).toEqual([]);
      expect(backup.photos).toHaveLength(0);

      // 6. バックアップ厳格検証 (validateBackupData) -> 成功すること！
      const valRes = validateBackupData(backup);
      expect(valRes.success).toBe(true);

      // 7. データベースをクリアして復元実行
      await clearDatabase();
      expect(await getAllBottles(true)).toHaveLength(0);

      const importRes = await importBackupData(backup);
      expect(importRes.success).toBe(true);

      // 8. 復元後の検証
      const restored = await getAllBottles(true);
      expect(restored).toHaveLength(1);
      expect(restored[0]?.id).toBe(bottleId);
      expect(restored[0]?.deleted).toBe(true);
      expect(restored[0]?.photoIds).toEqual([]);
      expect(restored[0]?.primaryPhotoId).toBeNull();
    });

    it('他端末から旧形式の削除済みボトル (photoIds が残っている) が流入した場合でも、同期コミットで正規化されバックアップ検証が通ること', async () => {
      await saveSyncConfig(dummyConfig);

      const legacyDeletedBottle = createTestBottle({
        id: '00000000-0000-4000-8000-000000000099',
        name: '他端末の旧削除酒',
        deleted: true,
        photoIds: ['11111111-0000-4000-8000-000000000099'],
        primaryPhotoId: '11111111-0000-4000-8000-000000000099',
      });

      const legacyDeletedPhotoMeta = {
        id: '11111111-0000-4000-8000-000000000099',
        bottleId: legacyDeletedBottle.id,
        mimeType: 'image/jpeg',
        width: 400,
        height: 500,
        byteSize: 1024,
        contentHash: '99'.repeat(32),
        driveFileId: 'drive-legacy-99',
        createdAt: '2026-11-09T10:00:00.000Z',
        updatedAt: '2026-11-09T12:00:00.000Z',
        deleted: true,
      };

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [legacyDeletedBottle],
              photoMetas: [legacyDeletedPhotoMeta],
              photosToUpload: [],
              syncedAt: '2026-11-10T12:00:00.000Z',
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);

      // ローカル DB に保存されたボトルは正規化されていること
      const localBottle = await getBottle(legacyDeletedBottle.id);
      expect(localBottle?.deleted).toBe(true);
      expect(localBottle?.photoIds).toEqual([]);
      expect(localBottle?.primaryPhotoId).toBeNull();

      // バックアップ書き出しと厳格検証が成功すること
      const backup = await exportBackupData();
      const valRes = validateBackupData(backup);
      expect(valRes.success).toBe(true);
    });

    it('空端末保護: サーバー上に削除済みボトルと有効ボトルが存在する場合、空端末への初回復元後にバックアップ検証が通ること', async () => {
      await saveSyncConfig(dummyConfig);

      // 有効なボトルと写真
      const activeBottle = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        name: '有効な酒',
        photoIds: ['11111111-0000-4000-8000-000000000001'],
        primaryPhotoId: '11111111-0000-4000-8000-000000000001',
      });
      const activePhoto = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000001',
        bottleId: activeBottle.id,
        driveFileId: 'drive-active-photo-1',
      });

      // 削除済みボトル（旧形式で photoIds が残っているサーバーデータ）
      const deletedBottle = createTestBottle({
        id: '00000000-0000-4000-8000-000000000002',
        name: '削除済み酒',
        deleted: true,
        photoIds: ['11111111-0000-4000-8000-000000000002'],
        primaryPhotoId: '11111111-0000-4000-8000-000000000002',
      });
      const deletedPhotoMeta = {
        id: '11111111-0000-4000-8000-000000000002',
        bottleId: deletedBottle.id,
        mimeType: 'image/jpeg',
        width: 400,
        height: 500,
        byteSize: 1024,
        contentHash: 'd2'.repeat(32),
        driveFileId: 'drive-del-2',
        createdAt: '2026-11-09T10:00:00.000Z',
        updatedAt: '2026-11-09T12:00:00.000Z',
        deleted: true,
      };

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [activeBottle, deletedBottle],
              photoMetas: [
                {
                  id: activePhoto.id,
                  bottleId: activePhoto.bottleId,
                  mimeType: activePhoto.mimeType,
                  width: activePhoto.width,
                  height: activePhoto.height,
                  byteSize: activePhoto.byteSize,
                  contentHash: activePhoto.contentHash,
                  driveFileId: activePhoto.driveFileId,
                  createdAt: activePhoto.createdAt,
                  updatedAt: activePhoto.updatedAt,
                  deleted: false,
                },
                deletedPhotoMeta,
              ],
              photosToUpload: [],
              syncedAt: '2026-11-10T12:00:00.000Z',
            }),
          } as Response);
        }
        if (body.action === 'download_photos') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              photos: [activePhoto], // 有効な写真のみダウンロードされる
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      // 空端末から初回復元を実行
      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);
      expect(res.downloadedCount).toBe(1);

      // 有効なボトルは写真参照を維持し、削除済みボトルは正規化されていること
      const localActive = await getBottle(activeBottle.id);
      expect(localActive?.deleted).toBe(false);
      expect(localActive?.photoIds).toEqual(['11111111-0000-4000-8000-000000000001']);

      const localDeleted = await getBottle(deletedBottle.id);
      expect(localDeleted?.deleted).toBe(true);
      expect(localDeleted?.photoIds).toEqual([]);
      expect(localDeleted?.primaryPhotoId).toBeNull();

      // バックアップ書き出しと厳格検証が通ること
      const backup = await exportBackupData();
      const valRes = validateBackupData(backup);
      expect(valRes.success).toBe(true);
      expect(backup.bottles).toHaveLength(2);
      expect(backup.photos).toHaveLength(1);
    });
  });


  describe('オフライン／通信エラー時の日本語エラーメッセージ (PWA PR 2)', () => {
    it('fetchAutoSyncConfig: 通信失敗時 (TypeError) はオフライン用日本語メッセージを返すこと', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

      const res = await fetchAutoSyncConfig();
      expect(res.success).toBe(false);
      expect(res.error).toBe(OFFLINE_CONFIG_ERROR_MESSAGE);
    });

    it('testSyncConnection: 通信失敗時 (TypeError) はオフライン用日本語メッセージを返すこと', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));

      const res = await testSyncConnection(dummyConfig);
      expect(res.success).toBe(false);
      expect(res.error).toBe(OFFLINE_PING_ERROR_MESSAGE);
    });

    it('executeFullSync: 設定保存済みの状態で通信失敗時、オフライン用日本語エラーを返すこと', async () => {
      await saveSyncConfig(dummyConfig);
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

      const progressEvents: SyncProgress[] = [];
      await expect(
        executeFullSync({
          config: dummyConfig,
          onProgress: (p) => progressEvents.push(p),
        })
      ).rejects.toThrow(OFFLINE_SYNC_ERROR_MESSAGE);

      expect(progressEvents.some((p) => p.step === 'error' && p.message === OFFLINE_SYNC_ERROR_MESSAGE)).toBe(
        true
      );
    });

    it('executeFullSync: 設定未取得の端末がオフラインのとき「未設定です」ではなくオフライン用日本語エラーを返すこと', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(executeFullSync()).rejects.toThrow(OFFLINE_SYNC_ERROR_MESSAGE);
    });
  });


  describe('S1: GAS message 優先表示と UNAUTHORIZED 時 1回自動再取得', () => {
    it('extractGasErrorMessage および各フェーズで GAS の message 欄が優先表示され、未設定時は error 欄にフォールバックすること', async () => {
      expect(
        extractGasErrorMessage({ message: 'GAS詳細理由', error: '旧エラー' }, '汎用エラー')
      ).toBe('GAS詳細理由');
      expect(extractGasErrorMessage({ error: '旧エラー' }, '汎用エラー')).toBe('旧エラー');
      expect(extractGasErrorMessage({}, '汎用エラー')).toBe('汎用エラー');

      await saveSyncConfig(dummyConfig);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: false,
          errorCode: 'DRIVE_TEMPORARY_ERROR',
          message: 'Google Drive への一時的なアクセスエラーが発生しました。',
        }),
      } as unknown as Response);

      await expect(executeFullSync({ config: dummyConfig })).rejects.toThrow(
        'Google Drive への一時的なアクセスエラーが発生しました。'
      );
    });

    it('source === "auto" で UNAUTHORIZED を受けた場合、/api/sync-config を1回だけ再取得してリトライ成功すること', async () => {
      const autoOldConfig: SyncConnectionConfig = {
        gasUrl: 'https://mock-gas.local/sync',
        passphrase: 'old-passphrase-1111111111111111111',
        source: 'auto',
        updatedAt: '2026-11-18T10:00:00.000Z',
      };
      await saveSyncConfig(autoOldConfig);

      let syncConfigFetchCount = 0;
      const seenPassphrases: string[] = [];

      globalThis.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/sync-config') {
          syncConfigFetchCount++;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              gasUrl: 'https://mock-gas.local/sync',
              passphrase: 'new-passphrase-2222222222222222222',
            }),
          } as Response);
        }

        const body = JSON.parse(init?.body as string) as { action: string; passphrase: string };
        seenPassphrases.push(body.passphrase);

        if (body.passphrase !== 'new-passphrase-2222222222222222222') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: false,
              errorCode: 'UNAUTHORIZED',
              message: '認証に失敗しました（合言葉が正しくありません）',
            }),
          } as Response);
        }

        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            bottles: [],
            photoMetas: [],
            photosToUpload: [],
            syncedAt: '2026-11-19T12:00:00.000Z',
          }),
        } as Response);
      });

      const res = await executeFullSync({ config: autoOldConfig });
      expect(res.success).toBe(true);
      expect(syncConfigFetchCount).toBe(1);
      expect(seenPassphrases).toEqual([
        'old-passphrase-1111111111111111111',
        'new-passphrase-2222222222222222222',
      ]);

      const updatedConfig = await getSyncConfig();
      expect(updatedConfig?.passphrase).toBe('new-passphrase-2222222222222222222');
    });

    it('再取得しても同じ合言葉または再試行も UNAUTHORIZED の場合は無限ループせずエラーになること', async () => {
      const autoConfig: SyncConnectionConfig = {
        gasUrl: 'https://mock-gas.local/sync',
        passphrase: 'unchanged-passphrase-111111111111',
        source: 'auto',
        updatedAt: '2026-11-18T10:00:00.000Z',
      };
      await saveSyncConfig(autoConfig);

      let syncConfigFetchCount = 0;
      let gasCallCount = 0;

      globalThis.fetch = vi.fn().mockImplementation((url: string) => {
        if (url === '/api/sync-config') {
          syncConfigFetchCount++;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              gasUrl: 'https://mock-gas.local/sync',
              passphrase: 'unchanged-passphrase-111111111111',
            }),
          } as Response);
        }
        gasCallCount++;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: false,
            errorCode: 'UNAUTHORIZED',
            message: '認証に失敗しました（合言葉が正しくありません）',
          }),
        } as Response);
      });

      await expect(executeFullSync({ config: autoConfig })).rejects.toThrow(
        '認証に失敗しました（合言葉が正しくありません）'
      );
      expect(syncConfigFetchCount).toBe(1);
      expect(gasCallCount).toBe(1);
    });
  });


  describe('S2: 二重同期の排他制御と同期中編集保護', () => {
    it('同期実行中に再度 executeFullSync を呼ぶと二重実行が排他されること', async () => {
      await saveSyncConfig(dummyConfig);

      let resolveSyncMeta!: (value: Response) => void;
      const syncMetaPromise = new Promise<Response>((resolve) => {
        resolveSyncMeta = resolve;
      });

      globalThis.fetch = vi.fn().mockImplementation(() => syncMetaPromise);

      const firstRun = executeFullSync({ config: dummyConfig });
      await new Promise((r) => setTimeout(r, 10));

      await expect(executeFullSync({ config: dummyConfig })).rejects.toThrow(
        SYNC_IN_PROGRESS_ERROR_MESSAGE
      );
      expect(tryAcquireDestructiveSyncLock()).toBeNull();

      resolveSyncMeta({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          bottles: [],
          photoMetas: [],
          photosToUpload: [],
          syncedAt: '2026-11-19T12:00:00.000Z',
        }),
      } as Response);

      const res = await firstRun;
      expect(res.success).toBe(true);

      // 同期完了後は破壊的操作ロックを取得・解放できること
      const releaseAfterSync = tryAcquireDestructiveSyncLock();
      expect(releaseAfterSync).not.toBeNull();
      expect(isDestructiveOperationInProgress()).toBe(true);
      releaseAfterSync!();
      expect(isDestructiveOperationInProgress()).toBe(false);
    });

    it('破壊的操作の共有排他ロック中は executeFullSync と二重取得がブロックされ、解放後（べき等）に再開できること', async () => {
      await saveSyncConfig(dummyConfig);

      const releaseLock = tryAcquireDestructiveSyncLock();
      expect(releaseLock).not.toBeNull();
      expect(isDestructiveOperationInProgress()).toBe(true);

      // 二重取得は null
      expect(tryAcquireDestructiveSyncLock()).toBeNull();

      // 手動・自動を問わず executeFullSync 開始はブロックされる
      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy;
      await expect(executeFullSync({ config: dummyConfig })).rejects.toThrow(
        DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE
      );
      expect(fetchSpy).not.toHaveBeenCalled();

      // べき等に解放でき、解放後は通常同期できる
      releaseLock!();
      releaseLock!();
      expect(isDestructiveOperationInProgress()).toBe(false);

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          bottles: [],
          photoMetas: [],
          photosToUpload: [],
          syncedAt: '2026-12-03T00:00:00.000Z',
        }),
      } as Response);

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);
    });

    it('同期中（Phase 1 完了〜Phase 4 コミット間）に行われたローカル編集が上書きされず hasPendingLocalChanges: true が返ること', async () => {
      await saveSyncConfig(dummyConfig);

      const b1 = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        name: '同期前の酒',
        updatedAt: '2026-11-18T10:00:00.000Z',
      });
      await saveBottleWithPhotos(b1, []);

      let editedDuringSync = false;
      globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          if (!editedDuringSync) {
            editedDuringSync = true;
            // ネットワーク応答待ちの間にユーザーがローカル編集・新規追加を行う
            await saveBottleWithPhotos(
              createTestBottle({
                id: b1.id,
                name: '同期中に更新した酒',
                updatedAt: '2026-11-18T12:00:00.000Z',
              }),
              []
            );
            await saveBottleWithPhotos(
              createTestBottle({
                id: '00000000-0000-4000-8000-000000000002',
                name: '同期中に新規追加した酒',
                updatedAt: '2026-11-18T12:00:00.000Z',
              }),
              []
            );
          }

          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [b1],
              photoMetas: [],
              photosToUpload: [],
              syncedAt: '2026-11-18T11:00:00.000Z',
            }),
          } as Response;
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);
      expect(res.hasPendingLocalChanges).toBe(true);

      const saved1 = await getBottle('00000000-0000-4000-8000-000000000001');
      const saved2 = await getBottle('00000000-0000-4000-8000-000000000002');
      expect(saved1?.name).toBe('同期中に更新した酒');
      expect(saved2?.name).toBe('同期中に新規追加した酒');
    });
  });

});

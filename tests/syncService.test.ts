import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  fetchAutoSyncConfig,
  testSyncConnection,
  executeFullSync,
  extractGasErrorMessage,
  isDestructiveOperationInProgress,
  tryAcquireDestructiveSyncLock,
  SyncError,
  SyncProgress,
  OFFLINE_SYNC_ERROR_MESSAGE,
  OFFLINE_CONFIG_ERROR_MESSAGE,
  OFFLINE_PING_ERROR_MESSAGE,
  SYNC_IN_PROGRESS_ERROR_MESSAGE,
  DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE,
} from '../src/services/syncService';
import {
  resetAutoSyncFailureCooldown,
  triggerAutoSync,
} from '../src/services/autoSyncService';
import {
  getDb,
  closeDb,
  clearDatabase,
  saveBottle,
  saveBottleWithPhotos,
  getAllBottles,
  getAllPhotos,
  getBottle,
  getPhoto,
  deleteBottle,
  saveSyncConfig,
  getSyncConfig,
  getLastSyncAt,
  loadSampleData,
  getSyncDownloadCache,
  saveSyncDownloadCache,
  exportBackupData,
  importBackupData,
  getMeta,
  getPendingRemotePhotos,
  commitSyncResultToDb,
} from '../src/storage/db';
import { createNewBottle } from '../src/domain/bottleUtils';
import { validateBackupData } from '../src/domain/validation';
import { BottleRecord, PhotoRecord, SyncConnectionConfig } from '../src/types/sake';
import { SAMPLE_PHOTOS } from '../src/data/sampleData';
import { createGasTestHarness } from './helpers/gasTestHarness';

describe('同期クライアントサービス統合テスト (PR #13)', () => {
  const originalFetch = globalThis.fetch;

  const dummyConfig: SyncConnectionConfig = {
    gasUrl: 'https://mock-gas.local/sync',
    passphrase: 'test-secret-passphrase-123',
    source: 'manual',
    updatedAt: '2026-11-10T10:00:00.000Z',
  };

  const createTestBottle = (overrides: Partial<BottleRecord<'日本酒'>> = {}): BottleRecord => {
    const base = createNewBottle(
      {
        name: overrides.name ?? 'テスト酒',
        category: '日本酒',
        status: overrides.status ?? 'unopened',
        photoIds: overrides.photoIds ? [...overrides.photoIds] : [],
        primaryPhotoId: overrides.primaryPhotoId ?? null,
        tastingNote: overrides.tastingNote ?? '',
        wantToBuyAgain: overrides.wantToBuyAgain ?? false,
      },
      {
        id: overrides.id ?? '00000000-0000-4000-8000-000000000001',
        nowIso: overrides.updatedAt ?? overrides.createdAt ?? '2026-11-10T10:00:00.000Z',
      }
    );

    return {
      ...base,
      ...overrides,
      createdAt: overrides.createdAt ?? base.createdAt,
      updatedAt: overrides.updatedAt ?? base.updatedAt,
      deleted: overrides.deleted ?? base.deleted,
    };
  };

  const createTestPhotoRecord = (overrides: Partial<PhotoRecord> = {}): PhotoRecord => {
    return {
      id: overrides.id ?? '11111111-0000-4000-8000-000000000001',
      bottleId: overrides.bottleId ?? '00000000-0000-4000-8000-000000000001',
      mimeType: overrides.mimeType ?? 'image/jpeg',
      dataUrl: overrides.dataUrl ?? SAMPLE_PHOTOS[0]!.dataUrl,
      width: overrides.width ?? 400,
      height: overrides.height ?? 500,
      byteSize: overrides.byteSize ?? 1024,
      contentHash: overrides.contentHash ?? '5b5fb70ef1caa9e30dc86acc6ace2cc51950471127e5e8f40b86e578de09da3d',
      driveFileId: overrides.driveFileId ?? null,
      createdAt: overrides.createdAt ?? '2026-11-10T10:00:00.000Z',
      updatedAt: overrides.updatedAt ?? '2026-11-10T10:00:00.000Z',
      deleted: overrides.deleted ?? false,
    };
  };

  beforeEach(async () => {
    closeDb();
    await clearDatabase();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    closeDb();
    await clearDatabase();
    globalThis.fetch = originalFetch;
  });

  describe('fetchAutoSyncConfig (Pages Functions 設定自動取得)', () => {
    it('正常系: /api/sync-config から設定を取得し、IndexedDB に保存すること', () => {
      return new Promise<void>((resolve, reject) => {
        globalThis.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            gasUrl: 'https://mock-gas.local/auto-sync',
            passphrase: 'auto-passphrase-xyz',
          }),
        } as unknown as Response);

        fetchAutoSyncConfig()
          .then(async (res) => {
            expect(res.success).toBe(true);
            expect(res.config?.gasUrl).toBe('https://mock-gas.local/auto-sync');
            expect(res.config?.source).toBe('auto');

            const saved = await getSyncConfig();
            expect(saved?.gasUrl).toBe('https://mock-gas.local/auto-sync');
            expect(saved?.passphrase).toBe('auto-passphrase-xyz');
            resolve();
          })
          .catch(reject);
      });
    });

    it('403 Forbidden の場合は日本語エラーを返すこと', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
      } as unknown as Response);

      const res = await fetchAutoSyncConfig();
      expect(res.success).toBe(false);
      expect(res.error).toContain('Cloudflare Access の認証が必要です');
    });
  });

  describe('testSyncConnection (ping 疎通確認)', () => {
    it('正常系: ping が成功しサーバー件数と lastSyncedAt を取得できること', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          appIdentifier: 'sake-collection',
          serverTime: '2026-11-10T12:00:00.000Z',
          counts: {
            bottlesTotal: 10,
            bottlesActive: 8,
            photosTotal: 15,
            photosActive: 12,
          },
          lastSyncedAt: '2026-11-09T18:00:00.000Z',
        }),
      } as unknown as Response);

      const res = await testSyncConnection(dummyConfig);
      expect(res.success).toBe(true);
      expect(res.response?.appIdentifier).toBe('sake-collection');
      expect(res.response?.counts?.bottlesActive).toBe(8);
    });

    it('appIdentifier 不一致のときはエラーを返すこと', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          appIdentifier: 'other-app',
        }),
      } as unknown as Response);

      const res = await testSyncConnection(dummyConfig);
      expect(res.success).toBe(false);
      expect(res.error).toContain('sake-collection 用ではありません');
    });
  });

  describe('executeFullSync (4フェーズ同期オーケストレーター)', () => {
    it('サンプルデータ混入防止ガード: サンプルデータが存在する場合は同期実行をブロックすること', async () => {
      await loadSampleData();

      await expect(executeFullSync({ config: dummyConfig })).rejects.toThrow(
        'サンプルデータが読み込まれています。『全データを削除して初期化』してから同期してください'
      );
    });

    it('設定未登録ガード: 同期設定がない場合はエラーとなること', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
      } as unknown as Response);

      await expect(executeFullSync()).rejects.toThrow(
        '同期設定（GAS URL・合言葉）が未設定です'
      );
    });

    it('空端末からの初回復元: サーバーからボトルと写真をダウンロードし完全復元すること', async () => {
      await saveSyncConfig(dummyConfig);

      const remoteBottle = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        name: 'サーバー上の酒',
        photoIds: ['11111111-0000-4000-8000-000000000001'],
      });
      const remotePhoto = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000001',
        bottleId: remoteBottle.id,
        driveFileId: 'drive-remote-photo-1',
      });

      // fetch モック (Phase 1: sync_metadata, Phase 3: download_photos)
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };

        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [remoteBottle],
              photoMetas: [
                {
                  id: remotePhoto.id,
                  bottleId: remotePhoto.bottleId,
                  mimeType: remotePhoto.mimeType,
                  width: remotePhoto.width,
                  height: remotePhoto.height,
                  byteSize: remotePhoto.byteSize,
                  contentHash: remotePhoto.contentHash,
                  driveFileId: remotePhoto.driveFileId,
                  createdAt: remotePhoto.createdAt,
                  updatedAt: remotePhoto.updatedAt,
                  deleted: false,
                },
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
              photos: [remotePhoto],
            }),
          } as Response);
        }

        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const progressSteps: string[] = [];
      const res = await executeFullSync({
        config: dummyConfig,
        onProgress: (p: SyncProgress) => progressSteps.push(p.step),
      });

      expect(res.success).toBe(true);
      expect(res.downloadedCount).toBe(1);
      expect(res.uploadedCount).toBe(0);

      // IndexedDB に復元されたか検証
      const localBottles = await getAllBottles(true);
      expect(localBottles).toHaveLength(1);
      expect(localBottles[0]!.name).toBe('サーバー上の酒');

      const localPhotos = await getAllPhotos();
      expect(localPhotos).toHaveLength(1);
      expect(localPhotos[0]!.driveFileId).toBe('drive-remote-photo-1');
      expect(localPhotos[0]!.dataUrl).toBe(remotePhoto.dataUrl);

      // lastSyncAt が更新されたこと
      const lastSync = await getLastSyncAt();
      expect(lastSync).toBe('2026-11-10T12:00:00.000Z');

      // 進捗ステップが順序正しく進行したこと
      expect(progressSteps).toContain('phase1_metadata');
      expect(progressSteps).toContain('phase3_download');
      expect(progressSteps).toContain('phase4_commit');
      expect(progressSteps).toContain('completed');
    });

    it('写真アップロードと即時 driveFileId 保存 (Phase 2): アップロード成功ごとに即時保存されること', async () => {
      await saveSyncConfig(dummyConfig);

      const b1 = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        photoIds: ['11111111-0000-4000-8000-000000000001'],
      });
      const p1 = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000001',
        bottleId: b1.id,
        driveFileId: null, // 未アップロード
      });

      await saveBottleWithPhotos(b1, [p1]);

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
              driveFileId: 'drive-uploaded-id-999',
              deduplicated: false,
            }),
          } as Response);
        }

        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);
      expect(res.uploadedCount).toBe(1);

      // ローカルの写真の driveFileId が保存されていること
      const savedPhoto = await getPhoto(p1.id);
      expect(savedPhoto?.driveFileId).toBe('drive-uploaded-id-999');
    });

    it('ダウンロードのレジューム: 一時キャッシュがある場合、残りの写真のみダウンロードすること', async () => {
      await saveSyncConfig(dummyConfig);

      const b1 = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        photoIds: ['11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002'],
      });

      const p1Cached = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000001',
        bottleId: b1.id,
        driveFileId: 'drive-cached-1',
      });
      const p2Pending = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000002',
        bottleId: b1.id,
        driveFileId: 'drive-pending-2',
      });

      // 前回の途中実行で p1Cached がすでにキャッシュされている状態を模擬
      const { saveSyncDownloadCache } = await import('../src/storage/db');
      await saveSyncDownloadCache([p1Cached]);

      const downloadedPhotoIds: string[] = [];

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string; photoIds?: string[] };

        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [b1],
              photoMetas: [
                { ...p1Cached, dataUrl: undefined },
                { ...p2Pending, dataUrl: undefined },
              ],
              photosToUpload: [],
              syncedAt: '2026-11-10T12:00:00.000Z',
            }),
          } as Response);
        }

        if (body.action === 'download_photos') {
          if (body.photoIds) {
            downloadedPhotoIds.push(...body.photoIds);
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              photos: [p2Pending],
            }),
          } as Response);
        }

        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);

      // p1Cached はキャッシュにあったためダウンロード要求されず、p2Pending のみ要求されたこと
      expect(downloadedPhotoIds).toEqual(['11111111-0000-4000-8000-000000000002']);

      // 確定コミット後、キャッシュは消去されていること
      const cacheAfter = await getSyncDownloadCache();
      expect(cacheAfter).toHaveLength(0);

      // ローカル photos に両方の写真が保存されていること
      const photosInDb = await getAllPhotos();
      expect(photosInDb).toHaveLength(2);
    });

    it('キャッシュ検証: 今回の photosToDownload に含まれない古いキャッシュは確定に混ざらず破棄されること', async () => {
      await saveSyncConfig(dummyConfig);

      const b1 = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        photoIds: ['11111111-0000-4000-8000-000000000001'],
      });

      const p1Target = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000001',
        bottleId: b1.id,
        driveFileId: 'drive-target-1',
      });

      // 前回の失敗等でキャッシュに残った、今回の同期対象外の写真（リモートで削除されたか別ボトル）
      const pOldOrphan = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000099',
        bottleId: '00000000-0000-4000-8000-000000000099',
        driveFileId: 'drive-orphan-99',
        contentHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      });

      await saveSyncDownloadCache([pOldOrphan]);

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string; photoIds?: string[] };

        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [b1],
              photoMetas: [{ ...p1Target, dataUrl: undefined }],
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
              photos: [p1Target],
            }),
          } as Response);
        }

        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);

      // p1Target のみが photos ストアに保存され、pOldOrphan は混入しないこと
      const photosInDb = await getAllPhotos(true);
      expect(photosInDb).toHaveLength(1);
      expect(photosInDb[0]?.id).toBe(p1Target.id);

      // キャッシュはクリアされていること
      const cacheAfter = await getSyncDownloadCache();
      expect(cacheAfter).toHaveLength(0);
    });

    it('キャッシュ検証: contentHash / bottleId / driveFileId が不一致のキャッシュは破棄され再ダウンロードされること', async () => {
      await saveSyncConfig(dummyConfig);

      const b1 = createTestBottle({
        id: '00000000-0000-4000-8000-000000000001',
        photoIds: ['11111111-0000-4000-8000-000000000001'],
      });

      // キャッシュにある古い写真（古い contentHash と古い dataUrl）
      const p1StaleCache = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000001',
        bottleId: b1.id,
        driveFileId: 'drive-target-1',
        contentHash: '0000000000000000000000000000000000000000000000000000000000000001',
        dataUrl: 'data:image/jpeg;base64,c3RhbGU=',
      });

      // リモートの最新写真メタデータ（新しい contentHash）
      const p1FreshMeta = {
        ...p1StaleCache,
        contentHash: '0000000000000000000000000000000000000000000000000000000000000002',
        dataUrl: undefined,
      };

      // リモートからダウンロードされる最新写真
      const p1FreshPhoto = {
        ...p1StaleCache,
        contentHash: p1FreshMeta.contentHash,
        dataUrl: 'data:image/jpeg;base64,ZnJlc2g=',
      };

      await saveSyncDownloadCache([p1StaleCache]);

      const requestedDownloadIds: string[] = [];

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string; photoIds?: string[] };

        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [b1],
              photoMetas: [p1FreshMeta],
              photosToUpload: [],
              syncedAt: '2026-11-10T12:00:00.000Z',
            }),
          } as Response);
        }

        if (body.action === 'download_photos') {
          if (body.photoIds) {
            requestedDownloadIds.push(...body.photoIds);
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              photos: [p1FreshPhoto],
            }),
          } as Response);
        }

        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);

      // 古いキャッシュは再利用されず、GAS にダウンロード要求されたこと
      expect(requestedDownloadIds).toEqual([p1StaleCache.id]);

      // DB に保存された写真は最新のものであること
      const savedPhoto = await getPhoto(p1StaleCache.id);
      expect(savedPhoto?.contentHash).toBe(p1FreshMeta.contentHash);
      expect(savedPhoto?.dataUrl).toBe('data:image/jpeg;base64,ZnJlc2g=');
    });
  });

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

  describe('D3 + M4 + S1: クライアント (executeFullSync) × 本番 GAS (gas/Code.gs) 結合テスト', () => {
    it('M4: 端末Aが写真アップロード途中で失敗した後、端末Bが同期しても双方向整合が保たれ、端末A復旧後の再同期で端末Bにも写真が復元されること', async () => {
      const gasPassphrase = 'integration-test-passphrase-32chars';
      const harness = createGasTestHarness({
        passphrase: gasPassphrase,
        nowIso: '2026-11-19T10:00:00.000Z',
      });
      const sharedConfig: SyncConnectionConfig = {
        gasUrl: 'https://mock-gas.local/sync',
        passphrase: gasPassphrase,
        source: 'manual',
        updatedAt: '2026-11-19T09:00:00.000Z',
      };

      const bottleId = '00000000-0000-4000-8000-000000000011';
      const photoId = '11111111-0000-4000-8000-000000000011';
      const bottleTime = '2026-11-19T09:30:00.000Z';

      const b1 = createTestBottle({
        id: bottleId,
        name: '途中停止テスト酒',
        photoIds: [photoId],
        primaryPhotoId: photoId,
        createdAt: bottleTime,
        updatedAt: bottleTime,
      });
      const p1 = createTestPhotoRecord({
        id: photoId,
        bottleId,
        driveFileId: null,
        createdAt: bottleTime,
        updatedAt: bottleTime,
      });

      // 1. 端末A: ボトルと写真を登録し、Phase 2 (upload_photo) で通信失敗させる
      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(b1, [p1]);

      let failUploadOnce = true;
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const payload = JSON.parse(init?.body as string) as { action: string };
        if (payload.action === 'upload_photo' && failUploadOnce) {
          failUploadOnce = false;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });

      await expect(executeFullSync({ config: sharedConfig })).rejects.toThrow(OFFLINE_SYNC_ERROR_MESSAGE);

      // 2. 端末B (空端末状態に切替): 同期しても壊れず、warnings 付きで成功し、バックアップ検証が通ること
      await clearDatabase();
      await saveSyncConfig(sharedConfig);

      const syncB1 = await executeFullSync({ config: sharedConfig });
      expect(syncB1.success).toBe(true);
      expect(syncB1.warnings).toBeDefined();
      expect(syncB1.warnings?.[0]).toContain('他端末で送信未完了の写真');

      const bottleOnB1 = await getBottle(bottleId);
      expect(bottleOnB1?.photoIds).toEqual([]);
      expect(bottleOnB1?.updatedAt).toBe(bottleTime);

      const backupB1 = await exportBackupData();
      expect(validateBackupData(backupB1).success).toBe(true);

      // 3. 端末A に戻して再同期: upload_photo が完了し Drive に写真が上がる
      await clearDatabase();
      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(b1, [p1]);

      const syncA2 = await executeFullSync({ config: sharedConfig });
      expect(syncA2.success).toBe(true);
      expect(syncA2.uploadedCount).toBe(1);

      // 4. 端末B (syncB1 時点の端末状態を復元) が再同期: 写真が自動復元されバックアップ整合も維持
      await clearDatabase();
      await saveSyncConfig(sharedConfig);
      await saveBottleWithPhotos(bottleOnB1!, []);

      const syncB2 = await executeFullSync({ config: sharedConfig });
      expect(syncB2.success).toBe(true);
      expect(syncB2.downloadedCount).toBe(1);
      expect(syncB2.warnings).toBeUndefined();

      const bottleOnB2 = await getBottle(bottleId);
      expect(bottleOnB2?.photoIds).toEqual([photoId]);
      expect(await getPhoto(photoId)).toBeDefined();

      const backupB2 = await exportBackupData();
      expect(validateBackupData(backupB2).success).toBe(true);
      expect(backupB2.photos).toHaveLength(1);
    });

    it('S1 + D3: 本番 GAS 側の合言葉変更後、auto 端末が /api/sync-config を自動再取得し、GAS のエラー message も取得できること', async () => {
      const oldPass = 'old-integration-pass-32-characters';
      const newPass = 'new-integration-pass-32-characters';
      const harness = createGasTestHarness({
        passphrase: newPass,
        nowIso: '2026-11-19T10:00:00.000Z',
      });

      const autoConfig: SyncConnectionConfig = {
        gasUrl: 'https://mock-gas.local/sync',
        passphrase: oldPass,
        source: 'auto',
        updatedAt: '2026-11-19T09:00:00.000Z',
      };
      await saveSyncConfig(autoConfig);

      globalThis.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === '/api/sync-config') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              gasUrl: 'https://mock-gas.local/sync',
              passphrase: newPass,
            }),
          } as Response);
        }
        const payload = JSON.parse(init?.body as string) as unknown;
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });

      const res = await executeFullSync({ config: autoConfig });
      expect(res.success).toBe(true);
      expect((await getSyncConfig())?.passphrase).toBe(newPass);

      // GAS 側の LOCK_TIMEOUT の日本語 message がそのまま表面化すること
      harness.faults.forceLockTimeout = true;
      await expect(executeFullSync()).rejects.toThrow(
        '他の同期処理が実行中のためタイムアウトしました'
      );
    });

    it('M1 + D3: バックアップ復元後、クラウド側の新しい版や削除記録に巻き戻らず復元内容が優先反映され、クロックスキューも補正されること', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-19T10:00:00.000Z'));
      try {
        const gasPassphrase = 'm1-restore-test-passphrase-32chars';
        const harness = createGasTestHarness({
          passphrase: gasPassphrase,
          nowIso: '2026-11-19T12:00:00.000Z',
        });
        const sharedConfig: SyncConnectionConfig = {
          gasUrl: 'https://mock-gas.local/sync',
          passphrase: gasPassphrase,
          source: 'manual',
          updatedAt: '2026-11-19T09:00:00.000Z',
        };

        globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
          const payload = JSON.parse(init?.body as string) as unknown;
          const gasRes = harness.post(payload);
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => gasRes,
          } as Response);
        });

        const b1Id = '00000000-0000-4000-8000-000000000101';
        const b2Id = '00000000-0000-4000-8000-000000000102';
        const p1Id = '11111111-0000-4000-8000-000000000101';

        // 1. 初期状態: b1(写真付き) と b2 を同期し、バックアップを取得
        const tInitial = '2026-11-18T10:00:00.000Z';
        const b1 = createTestBottle({
          id: b1Id,
          name: '復元したい銘柄A',
          photoIds: [p1Id],
          primaryPhotoId: p1Id,
          createdAt: tInitial,
          updatedAt: tInitial,
        });
        const p1 = createTestPhotoRecord({
          id: p1Id,
          bottleId: b1Id,
          driveFileId: null,
          createdAt: tInitial,
          updatedAt: tInitial,
        });
        const b2 = createTestBottle({
          id: b2Id,
          name: '復元したい銘柄B',
          createdAt: tInitial,
          updatedAt: tInitial,
        });

        await saveSyncConfig(sharedConfig);
        await saveBottleWithPhotos(b1, [p1]);
        await saveBottleWithPhotos(b2, []);
        await executeFullSync({ config: sharedConfig });

        const backupBeforeMistake = await exportBackupData('2026-11-18T10:05:00.000Z');

        // 2. その後クラウド側で誤編集・削除が発生（時計がサーバー時刻 12:00:00 付近まで進んだ状態）
        const tCloudLater = '2026-11-19T11:50:00.000Z';
        await saveBottleWithPhotos(
          createTestBottle({
            id: b1Id,
            name: '誤って上書きされた銘柄A',
            photoIds: [],
            primaryPhotoId: null,
            createdAt: tInitial,
            updatedAt: tCloudLater,
          }),
          []
        );
        await deleteBottle(b2Id, tCloudLater);
        await executeFullSync({ config: sharedConfig });

        // 3. 端末時計がサーバー時刻(12:00:00)より遅れている別端末(10:00:00)でバックアップを復元する模擬
        await clearDatabase();
        await saveSyncConfig(sharedConfig);
        const importRes = await importBackupData(backupBeforeMistake, '2026-11-19T10:00:00.000Z');
        expect(importRes.success).toBe(true);
        expect(await getMeta<string>('pendingBackupRestoreAt')).toBeDefined();

        // 4. 復元直後に同期: ping.serverTime によるクロックスキュー補正で 12:00:01 へ昇格し、
        //    クラウド側の誤編集・削除記録に勝って復元内容と写真が復旧すること
        const syncAfterRestore = await executeFullSync({ config: sharedConfig });
        expect(syncAfterRestore.success).toBe(true);

        const restoredB1 = await getBottle(b1Id);
        const restoredB2 = await getBottle(b2Id);
        expect(restoredB1?.name).toBe('復元したい銘柄A');
        expect(restoredB1?.photoIds).toEqual([p1Id]);
        expect(restoredB2?.deleted).toBe(false);
        expect(restoredB2?.name).toBe('復元したい銘柄B');
        expect(await getPhoto(p1Id)).toBeDefined();
        expect(await getMeta('pendingBackupRestoreAt')).toBeUndefined();

        // サーバー側(GAS)にも復元内容が勝者として保存されていること
        const pingAfter = harness.post<{ ok: boolean; counts: { bottlesActive: number } }>({
          action: 'ping',
          passphrase: gasPassphrase,
        });
        expect(pingAfter.ok).toBe(true);
        expect(pingAfter.counts.bottlesActive).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('R-M3: sync_metadata 送信時の photoMetas に dataUrl や hasLocalData 等のローカル補助キーが混入しないこと', async () => {
      await saveSyncConfig(dummyConfig);

      const b1 = createTestBottle({
        id: '00000000-0000-4000-8000-000000000201',
        photoIds: ['11111111-0000-4000-8000-000000000201'],
      });
      const p1 = createTestPhotoRecord({
        id: '11111111-0000-4000-8000-000000000201',
        bottleId: b1.id,
        driveFileId: 'drive-existing-201',
      });
      await saveBottleWithPhotos(b1, [p1]);

      let capturedPhotoMetas: Array<Record<string, unknown>> = [];

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as {
          action: string;
          photoMetas?: Array<Record<string, unknown>>;
        };

        if (body.action === 'sync_metadata') {
          capturedPhotoMetas = body.photoMetas ?? [];
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [b1],
              photoMetas: capturedPhotoMetas,
              photosToUpload: [],
              syncedAt: '2026-12-02T12:00:00.000Z',
            }),
          } as Response);
        }

        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);
      expect(capturedPhotoMetas).toHaveLength(1);
      const sentMeta = capturedPhotoMetas[0]!;
      expect('dataUrl' in sentMeta).toBe(false);
      expect('hasLocalData' in sentMeta).toBe(false);
      expect(Object.keys(sentMeta).sort()).toEqual([
        'bottleId',
        'byteSize',
        'contentHash',
        'createdAt',
        'deleted',
        'driveFileId',
        'height',
        'id',
        'mimeType',
        'updatedAt',
        'width',
      ]);
    });
  });

  describe('R-S1: Phase 1 受信ボトル厳密検証 (fail-closed)', () => {
    const seedExistingLocalState = async () => {
      await saveSyncConfig(dummyConfig);
      const localBottleId = '00000000-0000-4000-8000-000000000301';
      const localPhotoId = '11111111-0000-4000-8000-000000000301';
      const localBottle = createTestBottle({
        id: localBottleId,
        name: 'ローカル既存酒',
        photoIds: [localPhotoId],
        primaryPhotoId: localPhotoId,
        createdAt: '2026-11-10T09:00:00.000Z',
        updatedAt: '2026-11-10T09:00:00.000Z',
      });
      const localPhoto = createTestPhotoRecord({
        id: localPhotoId,
        bottleId: localBottleId,
        driveFileId: 'drive-local-301',
        createdAt: '2026-11-10T09:00:00.000Z',
        updatedAt: '2026-11-10T09:00:00.000Z',
      });
      await saveBottleWithPhotos(localBottle, [localPhoto]);

      // 初回正常同期を通して lastSyncAt を確立
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [localBottle],
              photoMetas: [
                {
                  id: localPhoto.id,
                  bottleId: localPhoto.bottleId,
                  mimeType: localPhoto.mimeType,
                  width: localPhoto.width,
                  height: localPhoto.height,
                  byteSize: localPhoto.byteSize,
                  contentHash: localPhoto.contentHash,
                  driveFileId: localPhoto.driveFileId,
                  createdAt: localPhoto.createdAt,
                  updatedAt: localPhoto.updatedAt,
                  deleted: false,
                },
              ],
              photosToUpload: [],
              syncedAt: '2026-11-10T10:00:00.000Z',
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });
      await executeFullSync({ config: dummyConfig });

      return { localBottle, localPhoto, initialLastSyncAt: await getLastSyncAt() };
    };

    it.each([
      {
        label: '未知の category',
        mutate: (base: BottleRecord) => ({ ...base, category: '未定義カテゴリ' }),
      },
      {
        label: '状態 (unopened) と開封日ありの不整合',
        mutate: (base: BottleRecord) => ({
          ...base,
          status: 'unopened',
          openedDate: '2026-11-11',
        }),
      },
      {
        label: 'primaryPhotoId が photoIds に含まれない',
        mutate: (base: BottleRecord) => ({
          ...base,
          photoIds: [],
          primaryPhotoId: '11111111-0000-4000-8000-000000000399',
        }),
      },
      {
        label: '必須項目 name 欠落',
        mutate: (base: BottleRecord) => ({
          ...base,
          name: '',
        }),
      },
    ])(
      '不正な受信ボトル（$label）が含まれる場合、fail-closed でエラーになり Phase 2/3 や DB 更新を行わないこと',
      async ({ mutate }) => {
        const { localBottle, localPhoto, initialLastSyncAt } = await seedExistingLocalState();
        const validRemoteBottle = createTestBottle({
          id: '00000000-0000-4000-8000-000000000302',
          name: '正常な別ボトル',
        });
        const invalidRemoteBottle = mutate(
          createTestBottle({
            id: '00000000-0000-4000-8000-000000000303',
            name: '壊れたボトル',
          })
        );

        const calledActions: string[] = [];
        globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
          const body = JSON.parse(init?.body as string) as { action: string };
          calledActions.push(body.action);
          if (body.action === 'sync_metadata') {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                bottles: [validRemoteBottle, invalidRemoteBottle],
                photoMetas: [],
                photosToUpload: [],
                syncedAt: '2026-12-03T09:00:00.000Z',
              }),
            } as Response);
          }
          return Promise.reject(new Error(`Unexpected action: ${body.action}`));
        });

        const progresses: SyncProgress[] = [];
        await expect(
          executeFullSync({
            config: dummyConfig,
            onProgress: (p) => progresses.push(p),
          })
        ).rejects.toThrow('受信したボトルレコードが不正です:');

        // Phase 2 / Phase 3 へは進まないこと
        expect(calledActions).toEqual(['sync_metadata']);
        expect(progresses[progresses.length - 1]?.step).toBe('error');

        // ローカル IndexedDB（既存ボトル・新規混入なし・既存写真・lastSyncAt）が無変更であること
        const bottlesAfter = await getAllBottles(true);
        expect(bottlesAfter).toEqual([localBottle]);
        const photosAfter = await getAllPhotos(true);
        expect(photosAfter).toEqual([localPhoto]);
        expect(await getLastSyncAt()).toBe(initialLastSyncAt);
      }
    );

    it.each([
      { label: 'bottles が非配列 (null)', bottles: null, photoMetas: [] },
      { label: 'bottles が非配列 (オブジェクト)', bottles: {}, photoMetas: [] },
      { label: 'photoMetas が非配列 (null)', bottles: [], photoMetas: null },
    ])(
      'Phase 1 応答で $label の場合も fail-closed で同期中止しローカル DB を変更しないこと',
      async ({ bottles, photoMetas }) => {
        const { localBottle, localPhoto, initialLastSyncAt } = await seedExistingLocalState();
        const calledActions: string[] = [];

        globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
          const body = JSON.parse(init?.body as string) as { action: string };
          calledActions.push(body.action);
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles,
              photoMetas,
              photosToUpload: [],
              syncedAt: '2026-12-03T09:00:00.000Z',
            }),
          } as Response);
        });

        await expect(executeFullSync({ config: dummyConfig })).rejects.toThrow(
          'サーバーから受信したメタデータの形式が不正です'
        );

        expect(calledActions).toEqual(['sync_metadata']);
        expect(await getAllBottles(true)).toEqual([localBottle]);
        expect(await getAllPhotos(true)).toEqual([localPhoto]);
        expect(await getLastSyncAt()).toBe(initialLastSyncAt);
      }
    );

    it('正常な論理削除済みボトル (deleted: true, photoIds: [], primaryPhotoId: null) を含む応答は正常同期できること', async () => {
      await saveSyncConfig(dummyConfig);
      const deletedBottle = createTestBottle({
        id: '00000000-0000-4000-8000-000000000304',
        name: '正常な削除済みボトル',
        deleted: true,
        photoIds: [],
        primaryPhotoId: null,
        updatedAt: '2026-12-03T09:00:00.000Z',
      });

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [deletedBottle],
              photoMetas: [],
              photosToUpload: [],
              syncedAt: '2026-12-03T09:00:00.000Z',
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const res = await executeFullSync({ config: dummyConfig });
      expect(res.success).toBe(true);
      const saved = await getBottle(deletedBottle.id);
      expect(saved?.deleted).toBe(true);
      expect(saved?.photoIds).toEqual([]);
      expect(saved?.primaryPhotoId).toBeNull();
    });
  });

  describe('新規 2 (Opus 再監査 PR 1): 写真消失連鎖の遮断 (executeFullSync × GAS)', () => {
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
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T01:00:00.000Z',
      });
      const bottleId = '00000000-0000-4000-8000-000000006101';
      const photoId = '11111111-0000-4000-8000-000000006101';
      const t1 = '2026-12-03T01:00:00.000Z';
      const t2 = '2026-12-03T01:10:00.000Z';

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
      harness.setNowIso('2026-12-03T01:15:00.000Z');
      const syncA2 = await executeFullSync({ config: sharedConfig });
      expect(syncA2.uploadedCount).toBe(1);
      const snapA2 = await snapshotClientDb();
      const uploadedDriveFileId = (await getPhoto(photoId))?.driveFileId;
      expect(uploadedDriveFileId).toBeTruthy();

      // 4. 端末B: 再同期 → 編集と未到着 P1 を送信合流し P1 ダウンロード＆pendingRemotePhotos クリア
      await restoreClientDb(snapBEdited);
      harness.setNowIso('2026-12-03T01:20:00.000Z');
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
      harness.setNowIso('2026-12-03T01:25:00.000Z');
      await executeFullSync({ config: sharedConfig });
      const bottleOnA3 = await getBottle(bottleId);
      expect(bottleOnA3?.tastingNote).toBe('端末Bでの編集メモ');
      expect(bottleOnA3?.photoIds).toEqual([photoId]);
      expect(await getPhoto(photoId)).toBeDefined();
      expect(harness.getDriveFile(uploadedDriveFileId!)?.trashed).toBe(false);
    });

    it('順序 2: 端末Bが編集して先に同期しても P1 が削除されず、端末A復旧後の再同期で全端末に揃うこと', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T02:00:00.000Z',
      });
      const bottleId = '00000000-0000-4000-8000-000000006102';
      const photoId = '11111111-0000-4000-8000-000000006102';
      const t1 = '2026-12-03T02:00:00.000Z';
      const t2 = '2026-12-03T02:10:00.000Z';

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

      harness.setNowIso('2026-12-03T02:12:00.000Z');
      const syncBFirst = await executeFullSync({ config: sharedConfig });
      expect(syncBFirst.success).toBe(true);
      expect(syncBFirst.warnings).toBeDefined();
      expect(await getPendingRemotePhotos()).toEqual({
        [bottleId]: { photoIds: [photoId], primaryPhotoId: photoId },
      });
      const snapB2 = await snapshotClientDb();

      // 3. 端末A: 復旧同期 → P1 が deleted:false のまま生存しているので upload_photo が動き、端末Bの編集も受け取る
      await restoreClientDb(snapA1);
      harness.setNowIso('2026-12-03T02:20:00.000Z');
      const syncA2 = await executeFullSync({ config: sharedConfig });
      expect(syncA2.uploadedCount).toBe(1);
      const driveFileId = (await getPhoto(photoId))?.driveFileId;
      expect(driveFileId).toBeTruthy();
      expect((await getBottle(bottleId))?.tastingNote).toBe('端末B先行同期メモ');

      // 4. 端末B: 再同期 → P1 ダウンロード・pendingRemotePhotos クリア
      await restoreClientDb(snapB2);
      harness.setNowIso('2026-12-03T02:25:00.000Z');
      const syncB3 = await executeFullSync({ config: sharedConfig });
      expect(syncB3.downloadedCount).toBe(1);
      expect(await getPendingRemotePhotos()).toEqual({});
      expect((await getBottle(bottleId))?.photoIds).toEqual([photoId]);
      expect((await getBottle(bottleId))?.tastingNote).toBe('端末B先行同期メモ');
      expect(harness.getDriveFile(driveFileId!)?.trashed).toBe(false);
    });

    it('端末Bで新写真 P2 を追加して同期しても未到着の P1 が消失せず [P2, P1] の両方が保護されること', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T03:00:00.000Z',
      });
      const bottleId = '00000000-0000-4000-8000-000000006103';
      const p1Id = '11111111-0000-4000-8000-000000006103';
      const p2Id = '22222222-0000-4000-8000-000000006103';
      const t1 = '2026-12-03T03:00:00.000Z';
      const t2 = '2026-12-03T03:10:00.000Z';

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
      harness.setNowIso('2026-12-03T03:15:00.000Z');
      await executeFullSync({ config: sharedConfig });
      const p1DriveId = (await getPhoto(p1Id))?.driveFileId;
      expect(p1DriveId).toBeTruthy();

      // 端末B 同期 → P2 アップロード＆P1 ダウンロードの両方が完了し [p2Id, p1Id] が揃う
      await restoreClientDb(snapBWithP2);
      harness.setNowIso('2026-12-03T03:20:00.000Z');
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
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T04:00:00.000Z',
      });
      const bottleId = '00000000-0000-4000-8000-000000006104';
      const p1Id = '11111111-0000-4000-8000-000000006104';
      const t1 = '2026-12-03T04:00:00.000Z';
      const t2 = '2026-12-03T04:10:00.000Z';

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
      harness.setNowIso('2026-12-03T04:15:00.000Z');
      await executeFullSync({ config: sharedConfig });

      // 無編集の端末B（T1）が再同期: GAS の T2 (photoIds: []) が勝ち pendingRemotePhotos 自動クリア
      await restoreClientDb(snapB1);
      harness.setNowIso('2026-12-03T04:20:00.000Z');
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

  describe('新規 1 (Opus 再監査 PR 5): 大量削除一時許可クライアント結合・互換テスト', () => {
    const sharedConfig: SyncConnectionConfig = {
      gasUrl: 'https://mock-gas.local/sync',
      passphrase: 'reaudit-pr5-test-passphrase-32ch',
      source: 'manual',
      updatedAt: '2026-12-03T09:00:00.000Z',
    };

    it('1. 正規のまとめ削除で MASS_DELETE_BLOCKED 停止 → MASS_DELETE_OVERRIDE 設定後に 1 回限り同期完遂 → 2 回目同トークン拒否', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T10:00:00.000Z',
      });

      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const payload = JSON.parse(init?.body as string) as unknown;
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });

      await saveSyncConfig(sharedConfig);

      // 10本のアクティブボトル（うち先頭2本は写真付き）を登録して初回同期
      const tInit = '2026-12-03T09:30:00.000Z';
      const bottleIds: string[] = [];
      const drivePhotoIds: string[] = [];
      for (let i = 1; i <= 10; i++) {
        const suffix = String(i).padStart(4, '0');
        const bottleId = `00000000-0000-4000-8000-00000000${suffix}`;
        bottleIds.push(bottleId);
        if (i <= 2) {
          const photoId = `11111111-0000-4000-8000-00000000${suffix}`;
          drivePhotoIds.push(photoId);
          await saveBottleWithPhotos(
            createTestBottle({
              id: bottleId,
              name: `整理対象酒${i}`,
              photoIds: [photoId],
              primaryPhotoId: photoId,
              createdAt: tInit,
              updatedAt: tInit,
            }),
            [
              createTestPhotoRecord({
                id: photoId,
                bottleId,
                driveFileId: null,
                createdAt: tInit,
                updatedAt: tInit,
              }),
            ]
          );
        } else {
          await saveBottleWithPhotos(
            createTestBottle({
              id: bottleId,
              name: `整理対象酒${i}`,
              createdAt: tInit,
              updatedAt: tInit,
            }),
            []
          );
        }
      }

      const initialSync = await executeFullSync({ config: sharedConfig });
      expect(initialSync.success).toBe(true);
      expect(initialSync.uploadedCount).toBe(2);
      const driveIdsBefore = [
        (await getPhoto(drivePhotoIds[0]!))?.driveFileId,
        (await getPhoto(drivePhotoIds[1]!))?.driveFileId,
      ];
      expect(driveIdsBefore.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);

      // ローカルで 8 本をまとめ削除（10本中8本 > 過半数・5本以上）
      const tDelete = '2026-12-03T09:50:00.000Z';
      for (let i = 0; i < 8; i++) {
        await deleteBottle(bottleIds[i]!, tDelete);
      }

      // 通常同期では SyncError (errorCode === 'MASS_DELETE_BLOCKED') で停止すること
      let blockedError: unknown;
      try {
        await executeFullSync({ config: sharedConfig });
      } catch (err) {
        blockedError = err;
      }
      expect(blockedError).toBeInstanceOf(Error);
      expect(blockedError).toBeInstanceOf(SyncError);
      expect((blockedError as SyncError).errorCode).toBe('MASS_DELETE_BLOCKED');

      // GAS 側の状態は変わらず 10 本アクティブ・Drive ファイルも未ゴミ箱のまま保護されていること
      const pingBlocked = harness.post<{ ok: boolean; counts: { bottlesActive: number } }>({
        action: 'ping',
        passphrase: sharedConfig.passphrase,
      });
      expect(pingBlocked.counts.bottlesActive).toBe(10);
      expect(harness.getDriveFile(driveIdsBefore[0]!)?.trashed).toBe(false);

      // 所有者が GAS スクリプトプロパティ MASS_DELETE_OVERRIDE を設定し、クライアントから 1 回だけ同期
      const overrideToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
      harness.properties['MASS_DELETE_OVERRIDE'] = `${overrideToken}|2026-12-03T10:15:00.000Z`;

      const overrideSync = await executeFullSync({
        config: sharedConfig,
        massDeleteOverrideToken: overrideToken,
      });
      expect(overrideSync.success).toBe(true);

      // ローカル・サーバー整合・バックアップ検証・一時許可自動消費を確認
      const localActiveBottles = await getAllBottles(false);
      const localAllBottles = await getAllBottles(true);
      expect(localActiveBottles).toHaveLength(2);
      expect(localAllBottles).toHaveLength(10);
      expect(validateBackupData(await exportBackupData()).success).toBe(true);

      const pingAfter = harness.post<{ ok: boolean; counts: { bottlesActive: number } }>({
        action: 'ping',
        passphrase: sharedConfig.passphrase,
      });
      expect(pingAfter.counts.bottlesActive).toBe(2);
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBeUndefined();
      expect(harness.getDriveFile(driveIdsBefore[0]!)?.trashed).toBe(true);
      expect(harness.getDriveFile(driveIdsBefore[1]!)?.trashed).toBe(true);

      // 同じトークンで 2 回目を送信しても MASS_DELETE_OVERRIDE_INVALID で拒否されること
      let replayError: unknown;
      try {
        await executeFullSync({
          config: sharedConfig,
          massDeleteOverrideToken: overrideToken,
        });
      } catch (err) {
        replayError = err;
      }
      expect(replayError).toBeInstanceOf(SyncError);
      expect((replayError as SyncError).errorCode).toBe('MASS_DELETE_OVERRIDE_INVALID');
    });

    it('2. 通常同期および自動同期のペイロード完全互換: massDeleteOverrideToken 未指定時はキー自体を送らず、指定時も ping/写真通信には含めないこと', async () => {
      resetAutoSyncFailureCooldown();
      await saveSyncConfig(sharedConfig);

      const bottleId = '00000000-0000-4000-8000-000000007201';
      const photoId = '11111111-0000-4000-8000-000000007201';
      const t1 = '2026-12-03T09:30:00.000Z';
      const bottle = createTestBottle({
        id: bottleId,
        name: '互換確認酒',
        photoIds: [photoId],
        primaryPhotoId: photoId,
        createdAt: t1,
        updatedAt: t1,
      });
      const photo = createTestPhotoRecord({
        id: photoId,
        bottleId,
        driveFileId: null,
        createdAt: t1,
        updatedAt: t1,
      });
      await saveBottleWithPhotos(bottle, [photo]);

      const capturedPayloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const parsed = JSON.parse(init?.body as string) as Record<string, unknown>;
        capturedPayloads.push(parsed);
        if (parsed['action'] === 'ping') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              appIdentifier: 'sake-collection',
              serverTime: '2026-12-03T10:00:00.000Z',
            }),
          } as Response);
        }
        if (parsed['action'] === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [bottle],
              photoMetas: [
                {
                  id: photo.id,
                  bottleId: photo.bottleId,
                  mimeType: photo.mimeType,
                  width: photo.width,
                  height: photo.height,
                  byteSize: photo.byteSize,
                  contentHash: photo.contentHash,
                  driveFileId: null,
                  createdAt: photo.createdAt,
                  updatedAt: photo.updatedAt,
                  deleted: false,
                },
              ],
              photosToUpload: [photo.id],
              syncedAt: '2026-12-03T10:00:00.000Z',
            }),
          } as Response);
        }
        if (parsed['action'] === 'upload_photo') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              photoId: photo.id,
              driveFileId: 'drive-7201',
              deduplicated: false,
            }),
          } as Response);
        }
        throw new Error(`Unexpected action: ${String(parsed['action'])}`);
      });

      // (a) 通常同期 (massDeleteOverrideToken 未指定)
      const normalRes = await executeFullSync({ config: sharedConfig });
      expect(normalRes.success).toBe(true);
      const normalSyncMeta = capturedPayloads.find((p) => p['action'] === 'sync_metadata');
      expect(normalSyncMeta).toBeDefined();
      expect(
        Object.prototype.hasOwnProperty.call(normalSyncMeta, 'massDeleteOverrideToken')
      ).toBe(false);

      // (b) 自動同期経路からも massDeleteOverrideToken は一切送信されないこと
      capturedPayloads.length = 0;
      const autoRes = await triggerAutoSync('foreground', {
        now: () => Date.parse('2026-12-03T12:00:00.000Z'),
        isOnline: () => true,
      });
      expect(autoRes.status).toBe('synced');
      const autoSyncMeta = capturedPayloads.find((p) => p['action'] === 'sync_metadata');
      expect(autoSyncMeta).toBeDefined();
      expect(
        Object.prototype.hasOwnProperty.call(autoSyncMeta, 'massDeleteOverrideToken')
      ).toBe(false);

      // (c) 明示的 override 指定時: sync_metadata のみに含まれ、upload_photo には含まれないこと
      capturedPayloads.length = 0;
      await saveBottleWithPhotos(bottle, [{ ...photo, driveFileId: null }]);
      await executeFullSync({
        config: sharedConfig,
        massDeleteOverrideToken: '0123456789abcdef0123456789abcdef',
      });
      const overrideSyncMeta = capturedPayloads.find((p) => p['action'] === 'sync_metadata');
      const overrideUpload = capturedPayloads.find((p) => p['action'] === 'upload_photo');
      expect(overrideSyncMeta?.['massDeleteOverrideToken']).toBe(
        '0123456789abcdef0123456789abcdef'
      );
      expect(
        overrideUpload &&
          Object.prototype.hasOwnProperty.call(overrideUpload, 'massDeleteOverrideToken')
      ).toBe(false);
    });
  });

  describe('[R2-M1] Phase 1 送信前ボトル検証と既存不正レコードの回復', () => {
    const sharedConfig: SyncConnectionConfig = {
      gasUrl: 'https://mock-gas.local/sync',
      passphrase: 'r2-m1-pre-sync-test-passphrase-32',
      source: 'manual',
      updatedAt: '2026-12-03T09:00:00.000Z',
    };

    it('アクティブボトルに不正日付 (20260-05-01) または小数 vintageYear (2020.5) がある場合、GAS 通信前に LOCAL_BOTTLE_INVALID で停止し、編集修正後に同期が回復すること', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T10:00:00.000Z',
      });
      await saveSyncConfig(sharedConfig);

      const badDateId = '00000000-0000-4000-8000-000000008101';
      const badVintageId = '00000000-0000-4000-8000-000000008102';
      const tInit = '2026-12-03T09:30:00.000Z';

      const badDateBottle = createTestBottle({
        id: badDateId,
        name: '不正開封日テスト酒',
        status: 'opened',
        openedDate: '20260-05-01',
        createdAt: tInit,
        updatedAt: tInit,
      });

      const badVintageWine = createNewBottle(
        {
          name: '小数年号テストワイン',
          category: 'ワイン',
          status: 'unopened',
          categoryAttributes: { vintageYear: 2020.5 } as unknown as BottleRecord<'ワイン'>['categoryAttributes'],
        },
        { id: badVintageId, nowIso: tInit }
      );

      await saveBottleWithPhotos(badDateBottle, []);

      const fetchSpy = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const payload = JSON.parse(init?.body as string) as unknown;
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });
      globalThis.fetch = fetchSpy;

      // 1. 不正開封日: fetch 0回で LOCAL_BOTTLE_INVALID 停止（銘柄名を含む案内）
      let dateErr: unknown;
      try {
        await executeFullSync({ config: sharedConfig });
      } catch (err) {
        dateErr = err;
      }
      expect(dateErr).toBeInstanceOf(SyncError);
      expect((dateErr as SyncError).errorCode).toBe('LOCAL_BOTTLE_INVALID');
      expect((dateErr as SyncError).message).toContain('不正開封日テスト酒');
      expect(fetchSpy).not.toHaveBeenCalled();

      // 2. 日付を修正保存すると badVintageWine の検証に進み、それも fetch 0回で停止
      await saveBottle({
        ...badDateBottle,
        openedDate: '2026-05-01',
        updatedAt: '2026-12-03T09:40:00.000Z',
      });
      await saveBottleWithPhotos(badVintageWine, []);

      let vintageErr: unknown;
      try {
        await executeFullSync({ config: sharedConfig });
      } catch (err) {
        vintageErr = err;
      }
      expect(vintageErr).toBeInstanceOf(SyncError);
      expect((vintageErr as SyncError).errorCode).toBe('LOCAL_BOTTLE_INVALID');
      expect((vintageErr as SyncError).message).toContain('小数年号テストワイン');
      expect(fetchSpy).not.toHaveBeenCalled();

      // 3. vintageYear を整数へ修正保存すると GAS 同期とバックアップ検証が回復する
      await saveBottle({
        ...badVintageWine,
        categoryAttributes: { vintageYear: 2020 },
        updatedAt: '2026-12-03T09:45:00.000Z',
      });
      const recoveredRes = await executeFullSync({ config: sharedConfig });
      expect(recoveredRes.success).toBe(true);
      expect(fetchSpy).toHaveBeenCalled();
      expect(validateBackupData(await exportBackupData()).success).toBe(true);
    });

    it('deleted: true トームストーンに不正な任意日付・小数属性が残留しても限定修復で同期回復し、骨格破損時は LOCAL_BOTTLE_INVALID で停止すること', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T10:00:00.000Z',
      });
      await saveSyncConfig(sharedConfig);

      const tombstoneId = '00000000-0000-4000-8000-000000008201';
      const tInit = '2026-12-03T09:30:00.000Z';
      const corruptedOptionalTombstone = createNewBottle(
        {
          name: '任意項目不正の削除済ワイン',
          category: 'ワイン',
          status: 'opened',
          openedDate: '20260-05-01',
          purchaseInfo: {
            purchaseDate: '0206-05-01',
            purchasePlace: '',
            purchasePriceYen: null,
          },
          referencePrice: {
            estimatedPriceYen: 3000,
            fetchedDate: '2026-02-30',
          },
          categoryAttributes: { vintageYear: 2020.5 } as unknown as BottleRecord<'ワイン'>['categoryAttributes'],
          photoIds: ['11111111-0000-4000-8000-000000008201'],
          primaryPhotoId: '11111111-0000-4000-8000-000000008201',
        },
        { id: tombstoneId, nowIso: tInit }
      );
      await saveBottleWithPhotos(
        { ...corruptedOptionalTombstone, deleted: true },
        []
      );

      const fetchSpy = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const payload = JSON.parse(init?.body as string) as unknown;
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });
      globalThis.fetch = fetchSpy;

      // 1. 任意項目のみの破損トームストーンは限定修復されて同期成功・ローカルも正常化
      const res = await executeFullSync({ config: sharedConfig });
      expect(res.success).toBe(true);
      expect(fetchSpy).toHaveBeenCalled();

      const savedTombstone = await getBottle(tombstoneId);
      expect(savedTombstone?.deleted).toBe(true);
      expect(savedTombstone?.openedDate).toBeNull();
      expect(savedTombstone?.photoIds).toEqual([]);
      expect(savedTombstone?.primaryPhotoId).toBeNull();
      expect(validateBackupData(await exportBackupData()).success).toBe(true);

      // 2. 必須骨格 (category) が破損している deleted: true ボトルは LOCAL_BOTTLE_INVALID で fail-closed 停止
      fetchSpy.mockClear();
      const brokenSkeletonTombstone = {
        ...createTestBottle({
          id: '00000000-0000-4000-8000-000000008202',
          name: '骨格破損削除済ボトル',
          deleted: true,
          createdAt: tInit,
          updatedAt: tInit,
        }),
        category: '未定義カテゴリ',
      } as unknown as BottleRecord;
      await saveBottle(brokenSkeletonTombstone);

      let skeletonErr: unknown;
      try {
        await executeFullSync({ config: sharedConfig });
      } catch (err) {
        skeletonErr = err;
      }
      expect(skeletonErr).toBeInstanceOf(SyncError);
      expect((skeletonErr as SyncError).errorCode).toBe('LOCAL_BOTTLE_INVALID');
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('PR #78 Codex 指摘 (audit2 pkg2 PR 3): 受信 photoMetas・相互参照整合の fail-closed 検証', () => {
    const sharedConfig: SyncConnectionConfig = {
      gasUrl: 'https://mock-gas.local/sync',
      passphrase: 'audit2-pkg2-pr3-passphrase-32ch',
      source: 'manual',
      updatedAt: '2026-12-03T10:00:00.000Z',
    };

    const seedLocalStateWithPendingDeduplicationCandidate = async () => {
      await saveSyncConfig(sharedConfig);
      const localBottleId = '00000000-0000-4000-8000-000000009301';
      const localPhotoId = '11111111-0000-4000-8000-000000009301';
      const sharedHash = 'c'.repeat(64);
      const tInit = '2026-12-03T09:00:00.000Z';

      const initialSyncedBottle = createTestBottle({
        id: localBottleId,
        name: '保護対象ローカルボトル',
        photoIds: [],
        primaryPhotoId: null,
        createdAt: tInit,
        updatedAt: tInit,
      });
      await saveBottleWithPhotos(initialSyncedBottle, []);

      // 先行同期で lastSyncAt を設定済みにしておく
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { action: string };
        if (body.action === 'sync_metadata') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              bottles: [initialSyncedBottle],
              photoMetas: [],
              photosToUpload: [],
              syncedAt: '2026-12-03T09:10:00.000Z',
            }),
          } as Response);
        }
        return Promise.reject(new Error(`Unexpected action: ${body.action}`));
      });

      const initialSync = await executeFullSync({ config: sharedConfig });
      expect(initialSync.success).toBe(true);

      // 不正応答テスト直前に、未アップロード (driveFileId: null) のローカル写真を紐付けて保存する
      const localBottle: BottleRecord = {
        ...initialSyncedBottle,
        photoIds: [localPhotoId],
        primaryPhotoId: localPhotoId,
        updatedAt: '2026-12-03T09:15:00.000Z',
      };
      const localPhoto = createTestPhotoRecord({
        id: localPhotoId,
        bottleId: localBottleId,
        contentHash: sharedHash,
        driveFileId: null, // 不整合時に重複排除で updatePhotoDriveFileId が走らないことも検証する
        createdAt: '2026-12-03T09:15:00.000Z',
        updatedAt: '2026-12-03T09:15:00.000Z',
      });
      await saveBottleWithPhotos(localBottle, [localPhoto]);

      return {
        localBottle,
        localPhoto,
        sharedHash,
        initialLastSyncAt: await getLastSyncAt(),
      };
    };

    it.each([
      {
        label: 'photoMetas 要素の contentHash 不正（64桁 hex 違反）',
        buildResponse: (localBottle: BottleRecord, localPhoto: PhotoRecord) => ({
          bottles: [localBottle],
          photoMetas: [
            {
              id: localPhoto.id,
              bottleId: localPhoto.bottleId,
              mimeType: localPhoto.mimeType,
              width: localPhoto.width,
              height: localPhoto.height,
              byteSize: localPhoto.byteSize,
              contentHash: 'not-a-sha256-hex',
              driveFileId: 'drive-remote-1',
              createdAt: localPhoto.createdAt,
              updatedAt: localPhoto.updatedAt,
              deleted: false,
            },
          ],
        }),
      },
      {
        label: 'photoMetas 要素の byteSize 非整数',
        buildResponse: (localBottle: BottleRecord, localPhoto: PhotoRecord) => ({
          bottles: [localBottle],
          photoMetas: [
            {
              id: localPhoto.id,
              bottleId: localPhoto.bottleId,
              mimeType: localPhoto.mimeType,
              width: localPhoto.width,
              height: localPhoto.height,
              byteSize: 12.5,
              contentHash: localPhoto.contentHash,
              driveFileId: 'drive-remote-1',
              createdAt: localPhoto.createdAt,
              updatedAt: localPhoto.updatedAt,
              deleted: false,
            },
          ],
        }),
      },
      {
        label: 'photoMetas 要素の driveFileId 空文字',
        buildResponse: (localBottle: BottleRecord, localPhoto: PhotoRecord) => ({
          bottles: [localBottle],
          photoMetas: [
            {
              id: localPhoto.id,
              bottleId: localPhoto.bottleId,
              mimeType: localPhoto.mimeType,
              width: localPhoto.width,
              height: localPhoto.height,
              byteSize: localPhoto.byteSize,
              contentHash: localPhoto.contentHash,
              driveFileId: '   ',
              createdAt: localPhoto.createdAt,
              updatedAt: localPhoto.updatedAt,
              deleted: false,
            },
          ],
        }),
      },
      {
        label: '孤立した有効写真メタ（重複排除が発火しうる状態でも updatePhotoDriveFileId 前に停止すること）',
        buildResponse: (localBottle: BottleRecord, localPhoto: PhotoRecord, sharedHash: string) => {
          const validOtherBottleId = '00000000-0000-4000-8000-000000009398';
          const validOtherPhotoId = '11111111-0000-4000-8000-000000009398';
          return {
            bottles: [
              localBottle,
              createTestBottle({
                id: validOtherBottleId,
                name: '同一ハッシュ既アップロードボトル',
                photoIds: [validOtherPhotoId],
                primaryPhotoId: validOtherPhotoId,
              }),
            ],
            photoMetas: [
              {
                id: localPhoto.id,
                bottleId: localPhoto.bottleId,
                mimeType: localPhoto.mimeType,
                width: localPhoto.width,
                height: localPhoto.height,
                byteSize: localPhoto.byteSize,
                contentHash: sharedHash,
                driveFileId: null,
                createdAt: localPhoto.createdAt,
                updatedAt: localPhoto.updatedAt,
                deleted: false,
              },
              {
                id: validOtherPhotoId,
                bottleId: validOtherBottleId,
                mimeType: 'image/jpeg',
                width: 800,
                height: 600,
                byteSize: 2048,
                contentHash: sharedHash,
                driveFileId: 'drive-valid-dedup-candidate',
                createdAt: localPhoto.createdAt,
                updatedAt: localPhoto.updatedAt,
                deleted: false,
              },
              {
                id: '11111111-0000-4000-8000-000000009399',
                bottleId: '00000000-0000-4000-8000-000000009399',
                mimeType: 'image/jpeg',
                width: 800,
                height: 600,
                byteSize: 2048,
                contentHash: 'd'.repeat(64),
                driveFileId: 'drive-orphan-9399',
                createdAt: localPhoto.createdAt,
                updatedAt: localPhoto.updatedAt,
                deleted: false,
              },
            ],
          };
        },
      },
      {
        label: '有効ボトルの photoIds に対応する photoMeta 欠損',
        buildResponse: (localBottle: BottleRecord) => ({
          bottles: [localBottle],
          photoMetas: [],
        }),
      },
      {
        label: '別ボトル間の photoId 重複所有（bottleId 不一致）',
        buildResponse: (localBottle: BottleRecord, localPhoto: PhotoRecord) => ({
          bottles: [
            localBottle,
            createTestBottle({
              id: '00000000-0000-4000-8000-000000009302',
              name: '別ボトル',
              photoIds: [localPhoto.id],
              primaryPhotoId: localPhoto.id,
            }),
          ],
          photoMetas: [
            {
              id: localPhoto.id,
              bottleId: localPhoto.bottleId,
              mimeType: localPhoto.mimeType,
              width: localPhoto.width,
              height: localPhoto.height,
              byteSize: localPhoto.byteSize,
              contentHash: localPhoto.contentHash,
              driveFileId: 'drive-valid-9301',
              createdAt: localPhoto.createdAt,
              updatedAt: localPhoto.updatedAt,
              deleted: false,
            },
          ],
        }),
      },
    ])(
      '不正応答（$label）に対し SyncError(INVALID_REMOTE_METADATA) で停止し、DB と Phase 2/3 へ波及しないこと',
      async ({ buildResponse }) => {
        const { localBottle, localPhoto, sharedHash, initialLastSyncAt } =
          await seedLocalStateWithPendingDeduplicationCandidate();

        const calledActions: string[] = [];
        globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
          const body = JSON.parse(init?.body as string) as { action: string };
          calledActions.push(body.action);
          if (body.action === 'sync_metadata') {
            const payload = buildResponse(localBottle, localPhoto, sharedHash);
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                ...payload,
                photosToUpload: [],
                syncedAt: '2026-12-03T09:20:00.000Z',
              }),
            } as Response);
          }
          return Promise.reject(new Error(`Unexpected action: ${body.action}`));
        });

        const progresses: SyncProgress[] = [];
        let caughtErr: unknown;
        try {
          await executeFullSync({
            config: sharedConfig,
            onProgress: (p) => progresses.push(p),
          });
        } catch (err) {
          caughtErr = err;
        }

        expect(caughtErr).toBeInstanceOf(SyncError);
        expect((caughtErr as SyncError).errorCode).toBe('INVALID_REMOTE_METADATA');
        expect(calledActions).toEqual(['sync_metadata']);
        expect(progresses[progresses.length - 1]?.step).toBe('error');

        // ローカル DB（ボトル・写真の driveFileId: null・lastSyncAt）が一切変更されていないこと
        expect(await getAllBottles(true)).toEqual([localBottle]);
        expect(await getAllPhotos(true)).toEqual([localPhoto]);
        expect(await getLastSyncAt()).toBe(initialLastSyncAt);
      }
    );

    it('本番 GAS ハーネス結合（driveFileId: null 未到着写真・削除済みトームストーン混在）が成功すること', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-03T10:00:00.000Z',
      });

      const t1 = '2026-12-03T09:00:00.000Z';
      const t2 = '2026-12-03T09:30:00.000Z';
      const pendingBottleId = '00000000-0000-4000-8000-000000009401';
      const pendingPhotoId = '11111111-0000-4000-8000-000000009401';
      const deletedBottleId = '00000000-0000-4000-8000-000000009402';
      const deletedPhotoId = '11111111-0000-4000-8000-000000009402';

      // 他端末Aが pendingPhoto（driveFileId: null）と削除済みトームストーンを GAS に投入した状態を作る
      const setupSyncRes = harness.post<{ ok: boolean }>({
        action: 'sync_metadata',
        passphrase: sharedConfig.passphrase,
        isInitialEmptyClient: false,
        bottles: [
          createTestBottle({
            id: pendingBottleId,
            name: '他端末未送信写真つき酒',
            photoIds: [pendingPhotoId],
            primaryPhotoId: pendingPhotoId,
            createdAt: t1,
            updatedAt: t1,
          }),
          createTestBottle({
            id: deletedBottleId,
            name: '削除済み酒',
            deleted: true,
            photoIds: [],
            primaryPhotoId: null,
            createdAt: t1,
            updatedAt: t2,
          }),
        ],
        photoMetas: [
          {
            id: pendingPhotoId,
            bottleId: pendingBottleId,
            mimeType: 'image/jpeg',
            width: 800,
            height: 600,
            byteSize: 1234,
            contentHash: 'e'.repeat(64),
            driveFileId: null,
            createdAt: t1,
            updatedAt: t1,
            deleted: false,
          },
          {
            id: deletedPhotoId,
            bottleId: deletedBottleId,
            mimeType: 'image/jpeg',
            width: 800,
            height: 600,
            byteSize: 1234,
            contentHash: 'f'.repeat(64),
            driveFileId: 'drive-deleted-9402',
            createdAt: t1,
            updatedAt: t2,
            deleted: true,
          },
        ],
      });
      expect(setupSyncRes.ok).toBe(true);

      await saveSyncConfig(sharedConfig);
      globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const payload = JSON.parse(init?.body as string) as unknown;
        const gasRes = harness.post(payload);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => gasRes,
        } as Response);
      });

      const syncRes = await executeFullSync({ config: sharedConfig });
      expect(syncRes.success).toBe(true);
      expect(await getPendingRemotePhotos()).toEqual({
        [pendingBottleId]: { photoIds: [pendingPhotoId], primaryPhotoId: pendingPhotoId },
      });
      expect(validateBackupData(await exportBackupData()).success).toBe(true);
    });
  });
});

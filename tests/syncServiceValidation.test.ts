import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import {
  executeFullSync,
  SyncError,
  SyncProgress,
} from '../src/services/syncService';
import {
  saveBottle,
  saveBottleWithPhotos,
  getAllBottles,
  getAllPhotos,
  getBottle,
  saveSyncConfig,
  getLastSyncAt,
  exportBackupData,
  getPendingRemotePhotos,
} from '../src/storage/db';
import { createNewBottle } from '../src/domain/bottleUtils';
import { BOTTLE_TEXT_MAX_LENGTHS, validateBackupData } from '../src/domain/validation';
import { BottleRecord, PhotoRecord, SyncConnectionConfig } from '../src/types/sake';
import { createGasTestHarness } from './helpers/gasTestHarness';
import {
  dummyConfig,
  createTestBottle,
  createTestPhotoRecord,
  setupSyncServiceTestHooks,
} from './helpers/syncServiceFixtures';

describe('同期クライアントサービス: Phase 1 送受信厳密検証・回復・写真相互参照整合', () => {
  setupSyncServiceTestHooks();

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

    it('自由記述フィールドが文字数上限を超えるボトルは GAS 通信前に LOCAL_BOTTLE_INVALID で銘柄名付きで停止すること', async () => {
      await saveSyncConfig(sharedConfig);

      const targetName = '長文メモテスト酒';
      const overLimitBottle = createTestBottle({
        id: '00000000-0000-4000-8000-000000008301',
        name: targetName,
        tastingNote: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.tastingNote + 1),
        createdAt: '2026-12-03T09:30:00.000Z',
        updatedAt: '2026-12-03T09:30:00.000Z',
      });
      await saveBottle(overLimitBottle);

      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy;

      let errCaught: unknown;
      try {
        await executeFullSync({ config: sharedConfig });
      } catch (err) {
        errCaught = err;
      }

      expect(errCaught).toBeInstanceOf(SyncError);
      expect((errCaught as SyncError).errorCode).toBe('LOCAL_BOTTLE_INVALID');
      expect((errCaught as SyncError).message).toContain(targetName);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('null の文字列カテゴリ属性（grapeVarieties: null 等）を持つボトルは Phase 1 送信前検証で LOCAL_BOTTLE_INVALID にならず同期処理に進むこと', async () => {
      const harness = createGasTestHarness({
        passphrase: sharedConfig.passphrase,
        nowIso: '2026-12-04T07:30:00.000Z',
      });
      await saveSyncConfig(sharedConfig);

      const tInit = '2026-12-04T07:00:00.000Z';
      const wineWithNullTextAttr = createNewBottle(
        {
          name: '品種nullテストワイン',
          category: 'ワイン',
          status: 'unopened',
          categoryAttributes: {
            grapeVarieties: null,
            region: 'ブルゴーニュ',
          } as unknown as BottleRecord<'ワイン'>['categoryAttributes'],
        },
        { id: '00000000-0000-4000-8000-000000008302', nowIso: tInit }
      );
      await saveBottle(wineWithNullTextAttr);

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

      const syncRes = await executeFullSync({ config: sharedConfig });
      expect(syncRes.success).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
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

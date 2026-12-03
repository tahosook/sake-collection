import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import {
  executeFullSync,
  SyncError,
  OFFLINE_SYNC_ERROR_MESSAGE,
} from '../src/services/syncService';
import {
  resetAutoSyncFailureCooldown,
  triggerAutoSync,
} from '../src/services/autoSyncService';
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
  getMeta,
} from '../src/storage/db';
import { validateBackupData } from '../src/domain/validation';
import { SyncConnectionConfig } from '../src/types/sake';
import { createGasTestHarness } from './helpers/gasTestHarness';
import {
  dummyConfig,
  createTestBottle,
  createTestPhotoRecord,
  setupSyncServiceTestHooks,
} from './helpers/syncServiceFixtures';

describe('同期クライアントサービス × 本番 GAS 結合テスト: 整合・復旧・大量削除一時許可', () => {
  setupSyncServiceTestHooks();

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

});

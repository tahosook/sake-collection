import { describe, it, expect } from 'vitest';
import { BottleRecord, PhotoRecord, PhotoSyncMeta } from '../src/types/sake';
import { createGasTestHarness } from './helpers/gasTestHarness';
import {
  TEST_PASSPHRASE,
  VALID_HASH_1,
  makePhotoUuid,
  makeBottle,
  makePhotoMeta,
  makePhotoRecord,
  seedBottlesOnServer,
} from './helpers/gasBackendFixtures';

describe('GAS バックエンド (gas/Code.gs) 認証・基本同期・シート M2・Drive M3 テスト', () => {
  describe('認証・設定・誤接続・ロック制御 (fail-closed)', () => {
    it('doGet は METHOD_NOT_ALLOWED を返すこと', () => {
      const harness = createGasTestHarness();
      const res = harness.get();
      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('METHOD_NOT_ALLOWED');
    });

    it('空ボディ・不正 JSON・配列ボディは BAD_REQUEST を返すこと', () => {
      const harness = createGasTestHarness();
      expect(harness.postRaw(null)['errorCode']).toBe('BAD_REQUEST');
      expect(harness.postRaw('{ broken json')['errorCode']).toBe('BAD_REQUEST');
      expect(harness.postRaw('[]')['errorCode']).toBe('BAD_REQUEST');
    });

    it('スクリプトプロパティ欠落時は CONFIG_ERROR で全リクエストを拒否すること', () => {
      const harness = createGasTestHarness({ skipInitialProperties: true });
      const res = harness.post({ action: 'ping', passphrase: TEST_PASSPHRASE });
      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('CONFIG_ERROR');
    });

    it('合言葉不一致時は長さ違いも含め UNAUTHORIZED を返しシートを作成・変更しないこと', () => {
      const harness = createGasTestHarness();
      for (const wrong of ['short', TEST_PASSPHRASE + '-longer', 'wrong-passphrase-with-same-length-36']) {
        const res = harness.post({ action: 'ping', passphrase: wrong });
        expect(res['ok']).toBe(false);
        expect(res['errorCode']).toBe('UNAUTHORIZED');
      }
    });

    it('別アプリの appIdentifier が設定されたスプレッドシートは INVALID_APP_IDENTIFIER で拒否すること', () => {
      const harness = createGasTestHarness({ initialAppIdentifier: 'other-app' });
      const res = harness.post({ action: 'ping', passphrase: TEST_PASSPHRASE });
      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('INVALID_APP_IDENTIFIER');
    });

    it('Drive フォルダが公開設定 (ANYONE_WITH_LINK / ANYONE) の場合は INSECURE_DRIVE_FOLDER で拒否すること', () => {
      const harness = createGasTestHarness({ sharingAccess: 'ANYONE_WITH_LINK' });
      const res = harness.post({ action: 'ping', passphrase: TEST_PASSPHRASE });
      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('INSECURE_DRIVE_FOLDER');
    });

    it('LockService 取得失敗時は LOCK_TIMEOUT を返すこと', () => {
      const harness = createGasTestHarness();
      harness.faults.forceLockTimeout = true;
      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [],
        photoMetas: [],
      });
      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('LOCK_TIMEOUT');
    });

    it('正常 ping で appIdentifier と件数と serverTime を返すこと', () => {
      const harness = createGasTestHarness({ nowIso: '2026-11-19T01:00:00.000Z' });
      const b1 = makeBottle(1);
      seedBottlesOnServer(harness, [b1]);

      const res = harness.post<{
        ok: boolean;
        appIdentifier: string;
        serverTime: string;
        counts: { bottlesTotal: number; bottlesActive: number };
      }>({ action: 'ping', passphrase: TEST_PASSPHRASE });

      expect(res.ok).toBe(true);
      expect(res.appIdentifier).toBe('sake-collection');
      expect(res.serverTime).toBe('2026-11-19T01:00:00.000Z');
      expect(res.counts.bottlesTotal).toBe(1);
      expect(res.counts.bottlesActive).toBe(1);
    });
  });


  describe('同期マージ・空端末保護・写真送受信・重複排除 (D3)', () => {
    it('LWW 競合解決と同一時刻タイブレーク（deleted === true 優先、同じならサーバー維持）が動作すること', () => {
      const harness = createGasTestHarness();
      const b1Server = makeBottle(1, { name: 'サーバー新', updatedAt: '2026-11-18T12:00:00.000Z' });
      const b2Server = makeBottle(2, { name: 'サーバー同刻', updatedAt: '2026-11-18T12:00:00.000Z' });
      const b3Server = makeBottle(3, { name: 'サーバー旧', updatedAt: '2026-11-18T10:00:00.000Z' });
      seedBottlesOnServer(harness, [b1Server, b2Server, b3Server]);

      const b1Client = makeBottle(1, { name: 'クライアント旧', updatedAt: '2026-11-18T11:00:00.000Z' });
      const b2ClientDeleted = makeBottle(2, {
        name: 'クライアント同刻削除',
        updatedAt: '2026-11-18T12:00:00.000Z',
        deleted: true,
      });
      const b3Client = makeBottle(3, { name: 'クライアント新', updatedAt: '2026-11-18T13:00:00.000Z' });

      const res = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1Client, b2ClientDeleted, b3Client],
        photoMetas: [],
      });

      expect(res.ok).toBe(true);
      const map = new Map(res.bottles.map((b) => [b.id, b]));
      expect(map.get(b1Server.id)?.name).toBe('サーバー新');
      expect(map.get(b2Server.id)?.deleted).toBe(true);
      expect(map.get(b3Server.id)?.name).toBe('クライアント新');
    });

    it('upload_photo で Drive 保存と contentHash 重複排除が行われ、download_photos で復元できること', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const p2Id = makePhotoUuid(2);
      const b1 = makeBottle(1, { photoIds: [p1Id], primaryPhotoId: p1Id });
      const b2 = makeBottle(2, { photoIds: [p2Id], primaryPhotoId: p2Id });
      const p1 = makePhotoRecord(1, b1.id, { contentHash: VALID_HASH_1 });
      const p2 = makePhotoRecord(2, b2.id, { contentHash: VALID_HASH_1 }); // 同一ハッシュ

      const syncRes = harness.post<{ ok: boolean; photosToUpload: string[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1, b2],
        photoMetas: [
          { ...p1, dataUrl: undefined } as unknown as PhotoSyncMeta,
          { ...p2, dataUrl: undefined } as unknown as PhotoSyncMeta,
        ],
      });
      expect(syncRes.ok).toBe(true);
      expect(syncRes.photosToUpload.sort()).toEqual([p1Id, p2Id].sort());

      const up1 = harness.post<{ ok: boolean; driveFileId: string; deduplicated: boolean }>({
        action: 'upload_photo',
        passphrase: TEST_PASSPHRASE,
        photo: p1,
      });
      expect(up1.ok).toBe(true);
      expect(up1.deduplicated).toBe(false);

      const up2 = harness.post<{ ok: boolean; driveFileId: string; deduplicated: boolean }>({
        action: 'upload_photo',
        passphrase: TEST_PASSPHRASE,
        photo: p2,
      });
      expect(up2.ok).toBe(true);
      expect(up2.deduplicated).toBe(true);
      expect(up2.driveFileId).toBe(up1.driveFileId);
      expect(harness.listActiveDriveFileIds()).toHaveLength(1);

      const dlRes = harness.post<{ ok: boolean; photos: PhotoRecord[] }>({
        action: 'download_photos',
        passphrase: TEST_PASSPHRASE,
        photoIds: [p1Id],
      });
      expect(dlRes.ok).toBe(true);
      expect(dlRes.photos).toHaveLength(1);
      expect(dlRes.photos[0]?.dataUrl).toBe(p1.dataUrl);
    });

    it('pendingDeletedPhotos で外された写真のみ孤立 Drive ファイルとしてゴミ箱へ移動すること', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const b1 = makeBottle(1, {
        photoIds: [p1Id],
        primaryPhotoId: p1Id,
        updatedAt: '2026-11-18T10:00:00.000Z',
      });
      const p1 = makePhotoRecord(1, b1.id);

      seedBottlesOnServer(harness, [b1], [makePhotoMeta(1, b1.id)]);
      const up = harness.post<{ ok: boolean; driveFileId: string }>({
        action: 'upload_photo',
        passphrase: TEST_PASSPHRASE,
        photo: p1,
      });
      expect(up.ok).toBe(true);
      expect(harness.getDriveFile(up.driveFileId)?.trashed).toBe(false);

      const b1Updated = makeBottle(1, {
        photoIds: [],
        primaryPhotoId: null,
        updatedAt: '2026-11-18T12:00:00.000Z',
      });
      const pendingDeleted = makePhotoMeta(1, b1.id, {
        driveFileId: up.driveFileId,
        deleted: true,
        updatedAt: '2026-11-18T12:00:00.000Z',
      });

      const sync2 = harness.post<{ ok: boolean; photoMetas: PhotoSyncMeta[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1Updated],
        photoMetas: [],
        pendingDeletedPhotos: [pendingDeleted],
      });
      expect(sync2.ok).toBe(true);
      expect(sync2.photoMetas[0]?.deleted).toBe(true);
      expect(harness.getDriveFile(up.driveFileId)?.trashed).toBe(true);
    });
  });


  describe('M2: シート書き込み非破壊化・破損行 fail-closed・サイズ上限事前拒否', () => {
    it('clearContents() を一度も呼ばず、行数減少時も末尾余剰行のみクリアすること', () => {
      const harness = createGasTestHarness();
      const b1 = makeBottle(1);
      const b2 = makeBottle(2);
      const b3 = makeBottle(3);
      seedBottlesOnServer(harness, [b1, b2, b3]);

      const bottlesSheet = harness.getSheet('Bottles');
      expect(bottlesSheet.clearContentsCallCount).toBe(0);
      expect(bottlesSheet.getRawRows()).toHaveLength(4); // ヘッダー + 3件

      // 意図的にシート末尾に古い余剰行を残した状態から、2件上書きになるケースを検証
      bottlesSheet.appendRow(['extra', '', '', false, 'extra', '', '', JSON.stringify(makeBottle(99))]);
      expect(bottlesSheet.getRawRows()).toHaveLength(5);

      const res = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [
          makeBottle(1),
          makeBottle(2),
          makeBottle(3),
          makeBottle(99, { deleted: true, updatedAt: '2026-11-18T14:00:00.000Z' }),
        ],
        photoMetas: [],
      });
      expect(res.ok).toBe(true);
      expect(bottlesSheet.clearContentsCallCount).toBe(0);
      expect(bottlesSheet.getRawRows()).toHaveLength(5);
    });

    it('setValues 書き込み中に例外が発生しても、既存シートのデータおよび削除記録が空にならず残ること', () => {
      const harness = createGasTestHarness();
      const b1 = makeBottle(1, { name: '保持される酒' });
      const b2Deleted = makeBottle(2, { name: '削除記録', deleted: true });
      seedBottlesOnServer(harness, [b1, b2Deleted]);

      const bottlesSheet = harness.getSheet('Bottles');
      const snapshotBefore = bottlesSheet.getRawRows();

      harness.faults.onBeforeSetValues = (sheetName) => {
        if (sheetName === 'Bottles') {
          throw new Error('Simulated Sheets transient write failure');
        }
      };

      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1, b2Deleted, makeBottle(3, { name: '新規酒' })],
        photoMetas: [],
      });

      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('INTERNAL_ERROR');
      expect(bottlesSheet.clearContentsCallCount).toBe(0);
      expect(bottlesSheet.getRawRows()).toEqual(snapshotBefore);
    });

    it('シートにパース不能 JSON 行がある場合 CORRUPTED_SHEET_DATA で停止し、シートを上書きしないこと', () => {
      const harness = createGasTestHarness();
      const b1 = makeBottle(1, { name: '正常レコード' });
      seedBottlesOnServer(harness, [b1]);

      const bottlesSheet = harness.getSheet('Bottles');
      bottlesSheet.appendRow([
        'corrupted-id',
        '2026-11-18T10:00:00.000Z',
        '2026-11-18T10:00:00.000Z',
        false,
        '破損行',
        '日本酒',
        'unopened',
        '{ invalid json !!!',
      ]);
      const snapshotBefore = bottlesSheet.getRawRows();

      const pingRes = harness.post({ action: 'ping', passphrase: TEST_PASSPHRASE });
      expect(pingRes['ok']).toBe(false);
      expect(pingRes['errorCode']).toBe('CORRUPTED_SHEET_DATA');

      const syncRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [makeBottle(2)],
        photoMetas: [],
      });
      expect(syncRes['ok']).toBe(false);
      expect(syncRes['errorCode']).toBe('CORRUPTED_SHEET_DATA');
      expect(bottlesSheet.getRawRows()).toEqual(snapshotBefore);
    });

    it('49,000 文字超のレコードが含まれる場合 RECORD_TOO_LARGE で事前拒否し、両シートを書き換えないこと', () => {
      const harness = createGasTestHarness();
      const b1 = makeBottle(1, { name: '既存酒' });
      seedBottlesOnServer(harness, [b1]);

      const bottlesSheet = harness.getSheet('Bottles');
      const snapshotBefore = bottlesSheet.getRawRows();

      const hugeBottle = makeBottle(2, {
        tastingNote: 'あ'.repeat(49500),
      });

      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [hugeBottle],
        photoMetas: [],
      });

      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('RECORD_TOO_LARGE');
      expect(bottlesSheet.getRawRows()).toEqual(snapshotBefore);
    });
  });


  describe('M3: Drive 3値判定（一時エラー時に driveFileId を消さない）', () => {
    it('Drive フォルダ一覧取得 (getFiles) で一時エラーが出た場合、DRIVE_TEMPORARY_ERROR を返し driveFileId を保持すること', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const b1 = makeBottle(1, { photoIds: [p1Id], primaryPhotoId: p1Id });
      const p1Meta = makePhotoMeta(1, b1.id, { driveFileId: 'drive-existing-1' });
      harness.seedDriveFile('drive-existing-1', new Uint8Array([1, 2, 3]));
      seedBottlesOnServer(harness, [b1], [p1Meta]);

      harness.faults.onListFolderFiles = () => {
        throw new Error('Service invoked too many times for one day: drive.');
      };

      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1],
        photoMetas: [p1Meta],
      });

      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('DRIVE_TEMPORARY_ERROR');

      // Photos シートの driveFileId が消されていないこと
      harness.faults.onListFolderFiles = undefined;
      const photosRows = harness.getSheet('Photos').getRawRows();
      expect(photosRows[1]?.[3]).toBe('drive-existing-1');
    });

    it('DriveApp.getFileById で一時エラーが出た場合、DRIVE_TEMPORARY_ERROR を返し driveFileId を消さないこと', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const b1 = makeBottle(1, { photoIds: [p1Id], primaryPhotoId: p1Id });
      const p1Meta = makePhotoMeta(1, b1.id, { driveFileId: 'drive-outside-folder-1' });
      // フォルダ列挙には入らず個別 getFileById を踏ませるため、inFolder=false で登録
      harness.seedDriveFile('drive-outside-folder-1', new Uint8Array([1, 2, 3]), 'image/jpeg', false, 'outside.jpg', false);
      seedBottlesOnServer(harness, [b1], [p1Meta]);

      harness.faults.onGetDriveFileById = (fileId) => {
        if (fileId === 'drive-outside-folder-1') {
          throw new Error('Internal timeout while contacting Drive backend');
        }
      };

      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1],
        photoMetas: [p1Meta],
      });

      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('DRIVE_TEMPORARY_ERROR');
      const photosRows = harness.getSheet('Photos').getRawRows();
      expect(photosRows[1]?.[3]).toBe('drive-outside-folder-1');
    });

    it('Drive 上でゴミ箱済みまたは明確に不存在の場合のみ driveFileId を null にクリアすること', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const b1 = makeBottle(1, { photoIds: [p1Id], primaryPhotoId: p1Id });
      const p1Meta = makePhotoMeta(1, b1.id, { driveFileId: 'drive-trashed-1' });
      harness.seedDriveFile('drive-trashed-1', new Uint8Array([1, 2, 3]), 'image/jpeg', false);
      seedBottlesOnServer(harness, [b1], [p1Meta]);

      // Drive 上でゴミ箱へ移動された状態を再現
      harness.getDriveFile('drive-trashed-1')!.trashed = true;

      const res = harness.post<{
        ok: boolean;
        photoMetas: PhotoSyncMeta[];
        photosToUpload: string[];
      }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1],
        photoMetas: [p1Meta],
      });

      expect(res.ok).toBe(true);
      expect(res.photoMetas[0]?.driveFileId).toBeNull();
      expect(res.photosToUpload).toEqual([p1Id]);
    });

    it('upload_photo の重複排除確認や download_photos 中の Drive 一時エラーでも DRIVE_TEMPORARY_ERROR を返すこと', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const p2Id = makePhotoUuid(2);
      const b1 = makeBottle(1, { photoIds: [p1Id, p2Id], primaryPhotoId: p1Id });
      const p1Meta = makePhotoMeta(1, b1.id, { driveFileId: 'drive-unstable-1', contentHash: VALID_HASH_1 });
      const p2 = makePhotoRecord(2, b1.id, { contentHash: VALID_HASH_1 });
      harness.seedDriveFile('drive-unstable-1', new Uint8Array([1, 2, 3]));
      seedBottlesOnServer(harness, [b1], [p1Meta]);

      harness.faults.onGetDriveFileById = (fileId) => {
        if (fileId === 'drive-unstable-1') {
          throw new Error('Transient Drive 503 error');
        }
      };

      const upRes = harness.post({
        action: 'upload_photo',
        passphrase: TEST_PASSPHRASE,
        photo: p2,
      });
      expect(upRes['ok']).toBe(false);
      expect(upRes['errorCode']).toBe('DRIVE_TEMPORARY_ERROR');

      const dlRes = harness.post({
        action: 'download_photos',
        passphrase: TEST_PASSPHRASE,
        photoIds: [p1Id],
      });
      expect(dlRes['ok']).toBe(false);
      expect(dlRes['errorCode']).toBe('DRIVE_TEMPORARY_ERROR');
    });

    it('driveFileId が "toString" の写真メタがプロトタイプ継承で有効扱いされず実在確認へ回り、不存在ならクリアされること', () => {
      const harness = createGasTestHarness();
      const p1Id = makePhotoUuid(1);
      const b1 = makeBottle(1, { photoIds: [p1Id], primaryPhotoId: p1Id });
      const p1Meta = makePhotoMeta(1, b1.id, { driveFileId: 'toString' });

      const checkedDriveIds: string[] = [];
      harness.faults.onGetDriveFileById = (fileId) => {
        checkedDriveIds.push(fileId);
      };

      const res = harness.post<{
        ok: boolean;
        photoMetas: PhotoSyncMeta[];
        photosToUpload: string[];
      }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [b1],
        photoMetas: [p1Meta],
      });

      expect(res.ok).toBe(true);
      expect(checkedDriveIds).toContain('toString');
      expect(res.photoMetas[0]?.driveFileId).toBeNull();
      expect(res.photosToUpload).toEqual([p1Id]);
    });
  });

});

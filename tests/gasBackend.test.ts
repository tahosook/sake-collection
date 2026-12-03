import { describe, it, expect } from 'vitest';
import { createNewBottle } from '../src/domain/bottleUtils';
import { BottleRecord, PhotoRecord, PhotoSyncMeta, SAKE_CATEGORIES } from '../src/types/sake';
import { SAMPLE_PHOTOS } from '../src/data/sampleData';
import { createGasTestHarness, GasHarness } from './helpers/gasTestHarness';

const TEST_PASSPHRASE = 'super-secret-test-passphrase-32chars';
const VALID_HASH_1 = '5b5fb70ef1caa9e30dc86acc6ace2cc51950471127e5e8f40b86e578de09da3d';

function makeBottleUuid(n: number): string {
  const suffix = String(n).padStart(12, '0');
  return `00000000-0000-4000-8000-${suffix}`;
}

function makePhotoUuid(n: number): string {
  const suffix = String(n).padStart(12, '0');
  return `11111111-0000-4000-8000-${suffix}`;
}

function makeBottle(n: number, overrides: Partial<BottleRecord<'日本酒'>> = {}): BottleRecord {
  const base = createNewBottle(
    {
      name: overrides.name ?? `テスト銘柄 ${n}`,
      category: '日本酒',
      status: overrides.status ?? 'unopened',
      photoIds: overrides.photoIds ? [...overrides.photoIds] : [],
      primaryPhotoId: overrides.primaryPhotoId ?? null,
      tastingNote: overrides.tastingNote ?? '',
      wantToBuyAgain: overrides.wantToBuyAgain ?? false,
    },
    {
      id: overrides.id ?? makeBottleUuid(n),
      nowIso: overrides.updatedAt ?? overrides.createdAt ?? '2026-11-18T10:00:00.000Z',
    }
  );
  return {
    ...base,
    ...overrides,
    createdAt: overrides.createdAt ?? base.createdAt,
    updatedAt: overrides.updatedAt ?? base.updatedAt,
    deleted: overrides.deleted ?? base.deleted,
  };
}

function makePhotoMeta(
  n: number,
  bottleId: string,
  overrides: Partial<PhotoSyncMeta> = {}
): PhotoSyncMeta {
  return {
    id: overrides.id ?? makePhotoUuid(n),
    bottleId,
    mimeType: overrides.mimeType ?? 'image/jpeg',
    width: overrides.width ?? 400,
    height: overrides.height ?? 500,
    byteSize: overrides.byteSize ?? 144,
    contentHash: overrides.contentHash ?? VALID_HASH_1,
    driveFileId: overrides.driveFileId !== undefined ? overrides.driveFileId : null,
    createdAt: overrides.createdAt ?? '2026-11-18T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-11-18T10:00:00.000Z',
    deleted: overrides.deleted ?? false,
  };
}

function makePhotoRecord(
  n: number,
  bottleId: string,
  overrides: Partial<PhotoRecord> = {}
): PhotoRecord {
  const meta = makePhotoMeta(n, bottleId, overrides);
  return {
    ...meta,
    dataUrl: overrides.dataUrl ?? SAMPLE_PHOTOS[0]!.dataUrl,
  };
}

function seedBottlesOnServer(
  harness: GasHarness,
  bottles: BottleRecord[],
  photoMetas: PhotoSyncMeta[] = []
): Record<string, unknown> {
  return harness.post({
    action: 'sync_metadata',
    passphrase: TEST_PASSPHRASE,
    isInitialEmptyClient: false,
    bottles,
    photoMetas,
  });
}

describe('GAS バックエンド (gas/Code.gs) 恒常テスト (M2 / M3 / M5 / D3)', () => {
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

  describe('M5: スキーマ検証・未来日時ガード (+24h)・大量削除ガード', () => {
    it('不正なペイロード（非配列、不正 UUID、未知種類、不正 MIME、download 上限超）を拒否すること', () => {
      const harness = createGasTestHarness();

      expect(
        harness.post({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          bottles: 'not-an-array',
          photoMetas: [],
        })['errorCode']
      ).toBe('INVALID_PAYLOAD');

      const badBottle = makeBottle(1);
      expect(
        harness.post({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          bottles: [{ ...badBottle, category: '存在しない酒類' }],
          photoMetas: [],
        })['errorCode']
      ).toBe('INVALID_PAYLOAD');

      expect(
        harness.post({
          action: 'upload_photo',
          passphrase: TEST_PASSPHRASE,
          photo: {
            ...makePhotoRecord(1, makeBottleUuid(1)),
            mimeType: 'image/png',
            dataUrl: 'data:image/png;base64,AAAA',
          },
        })['errorCode']
      ).toBe('INVALID_PHOTO_PAYLOAD');

      expect(
        harness.post({
          action: 'upload_photo',
          passphrase: TEST_PASSPHRASE,
          photo: {
            ...makePhotoRecord(1, makeBottleUuid(1)),
            width: 0,
          },
        })['errorCode']
      ).toBe('INVALID_PHOTO_PAYLOAD');

      expect(
        harness.post({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          bottles: [makeBottle(1)],
          photoMetas: [makePhotoMeta(1, makeBottleUuid(1), { byteSize: 0 })],
        })['errorCode']
      ).toBe('INVALID_PAYLOAD');

      const tooManyIds = Array.from({ length: 11 }, (_, i) => makePhotoUuid(i + 1));
      expect(
        harness.post({
          action: 'download_photos',
          passphrase: TEST_PASSPHRASE,
          photoIds: tooManyIds,
        })['errorCode']
      ).toBe('INVALID_PAYLOAD');
    });

    it('SAKE_CATEGORIES 全12種が sync_metadata で受理され、未定義種類は INVALID_PAYLOAD で拒否されること', () => {
      const harness = createGasTestHarness();
      const bottles = SAKE_CATEGORIES.map((cat, idx) => ({
        ...makeBottle(idx + 1, { name: `テスト_${cat}` }),
        category: cat,
      }));

      const okRes = harness.post<{
        ok: boolean;
        bottles: Array<{ id: string; category: string }>;
      }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.bottles).toHaveLength(SAKE_CATEGORIES.length);
      const syncedCategories = okRes.bottles.map((b) => b.category);
      for (const cat of SAKE_CATEGORIES) {
        expect(syncedCategories).toContain(cat);
      }

      for (const unknownCat of ['テキーラ', '存在しない酒類']) {
        const rejectRes = harness.post({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: [{ ...makeBottle(99), category: unknownCat }],
          photoMetas: [],
        });
        expect(rejectRes['ok']).toBe(false);
        expect(rejectRes['errorCode']).toBe('INVALID_PAYLOAD');
      }
    });

    it('サーバー時刻 +24時間を超える未来の updatedAt は INVALID_TIMESTAMP で拒否し、+23時間は許可すること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-11-19T00:00:00.000Z' });

      const future25h = makeBottle(1, { updatedAt: '2026-11-20T01:00:00.000Z' });
      const rejectRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [future25h],
        photoMetas: [],
      });
      expect(rejectRes['ok']).toBe(false);
      expect(rejectRes['errorCode']).toBe('INVALID_TIMESTAMP');

      const future23h = makeBottle(1, { updatedAt: '2026-11-19T23:00:00.000Z' });
      const allowRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [future23h],
        photoMetas: [],
      });
      expect(allowRes['ok']).toBe(true);
    });

    it('10本存在時に6本以上（過半数かつ5本以上）または3本以上全消去を MASS_DELETE_BLOCKED で阻止し、シート・Drive を変更しないこと', () => {
      const harness = createGasTestHarness();
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      const snapshotBefore = harness.getSheet('Bottles').getRawRows();

      // 6本を同時削除しようとする攻撃的リクエスト
      const attackSix = bottles.map((b, i) =>
        i < 6
          ? { ...b, deleted: true, updatedAt: '2026-11-18T15:00:00.000Z' }
          : b
      );
      const resSix = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attackSix,
        photoMetas: [],
      });
      expect(resSix['ok']).toBe(false);
      expect(resSix['errorCode']).toBe('MASS_DELETE_BLOCKED');
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(snapshotBefore);

      // 3本だけのコレクションで全3本削除 (100% 消去) も阻止されること
      const harness3 = createGasTestHarness();
      const threeBottles = [makeBottle(1), makeBottle(2), makeBottle(3)];
      seedBottlesOnServer(harness3, threeBottles);
      const resAllThree = harness3.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: threeBottles.map((b) => ({
          ...b,
          deleted: true,
          updatedAt: '2026-11-18T15:00:00.000Z',
        })),
        photoMetas: [],
      });
      expect(resAllThree['ok']).toBe(false);
      expect(resAllThree['errorCode']).toBe('MASS_DELETE_BLOCKED');
    });

    it('通常の少数削除（10本中4本）および正規操作「全データを削除して初期化」後の同期は阻害されないこと', () => {
      const harness = createGasTestHarness();
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      // 1. 通常の4本削除は許可される
      const fourDeleted = bottles.map((b, i) =>
        i < 4
          ? { ...b, deleted: true, updatedAt: '2026-11-18T15:00:00.000Z' }
          : b
      );
      const normalDelRes = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: fourDeleted,
        photoMetas: [],
      });
      expect(normalDelRes.ok).toBe(true);
      expect(normalDelRes.bottles.filter((b) => !b.deleted)).toHaveLength(6);

      // 2. 端末側で「全データを削除して初期化」(clearDatabase) 実行後の再同期 (isInitialEmptyClient: true)
      const restoreRes = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: true,
        bottles: [],
        photoMetas: [],
        pendingDeletedPhotos: [],
      });
      expect(restoreRes.ok).toBe(true);
      expect(restoreRes.bottles.filter((b) => !b.deleted)).toHaveLength(6);

      // 3. 「全データを削除して初期化」後に新規1本を登録して同期してもサーバー既存6本は守られ成功すること
      const newLocalBottle = makeBottle(99, { name: '初期化後に登録した酒' });
      const afterClearAddRes = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [newLocalBottle],
        photoMetas: [],
      });
      expect(afterClearAddRes.ok).toBe(true);
      expect(afterClearAddRes.bottles.filter((b) => !b.deleted)).toHaveLength(7);
    });

    it('1回の同期で20件超の Drive ファイルをゴミ箱移動しようとした場合は MASS_DELETE_BLOCKED で阻止されること', () => {
      const harness = createGasTestHarness();
      // 4本のボトルに計21枚の同期済み写真を紐付ける（ボトル削除は4本だが Drive ゴミ箱が21件）
      const bottles: BottleRecord[] = [];
      const metas: PhotoSyncMeta[] = [];
      let photoSeq = 1;
      for (let bIdx = 1; bIdx <= 4; bIdx++) {
        const bId = makeBottleUuid(bIdx);
        const count = bIdx === 1 ? 6 : 5;
        const pIds: string[] = [];
        for (let k = 0; k < count; k++) {
          const pId = makePhotoUuid(photoSeq);
          const driveId = `drive-bulk-${photoSeq}`;
          harness.seedDriveFile(driveId, new Uint8Array([1, 2, 3]));
          pIds.push(pId);
          metas.push(makePhotoMeta(photoSeq, bId, { driveFileId: driveId }));
          photoSeq++;
        }
        bottles.push(makeBottle(bIdx, { photoIds: pIds, primaryPhotoId: pIds[0] ?? null }));
      }
      // 既存の有効ボトルを10本にしてボトル側過半数ルールを回避し、Drive 21件ルール単独をテスト
      for (let extra = 5; extra <= 10; extra++) {
        bottles.push(makeBottle(extra));
      }

      seedBottlesOnServer(harness, bottles, metas);

      const updatedBottles = bottles.map((b, idx) =>
        idx < 4
          ? {
              ...b,
              deleted: true,
              photoIds: [],
              primaryPhotoId: null,
              updatedAt: '2026-11-18T16:00:00.000Z',
            }
          : b
      );

      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: updatedBottles,
        photoMetas: [],
      });

      expect(res['ok']).toBe(false);
      expect(res['errorCode']).toBe('MASS_DELETE_BLOCKED');
      // 21件の Drive ファイルが1件もゴミ箱移動されていないこと
      expect(harness.listActiveDriveFileIds()).toHaveLength(21);
    });
  });

  describe('M5 残件 (Opus 再監査 PR 3): 24時間累積削除ガード（分割削除攻撃の阻止）', () => {
    it('1. 分割による過半数削除攻撃の阻止: 10本から 4本削除成功 → 2本削除(累積6本 > 過半数)で MASS_DELETE_BLOCKED となり2回目が反映されないこと', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T01:00:00.000Z' });
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      // 1回目: 4本削除 → 単一も累積も 4 < 5 のため通過
      const step1 = bottles.map((b, i) =>
        i < 4 ? { ...b, deleted: true, updatedAt: '2026-12-03T01:00:00.000Z' } : b
      );
      const res1 = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: step1,
        photoMetas: [],
      });
      expect(res1.ok).toBe(true);
      expect(res1.bottles.filter((b) => !b.deleted)).toHaveLength(6);

      const snapshotAfterStep1 = harness.getSheet('Bottles').getRawRows();

      // 2回目: 10分後に追加で2本削除（累積 6/10 = 過半数）→ MASS_DELETE_BLOCKED で拒否
      harness.setNowIso('2026-12-03T01:10:00.000Z');
      const step2 = step1.map((b, i) =>
        i >= 4 && i < 6 ? { ...b, deleted: true, updatedAt: '2026-12-03T01:10:00.000Z' } : b
      );
      const res2 = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: step2,
        photoMetas: [],
      });
      expect(res2['ok']).toBe(false);
      expect(res2['errorCode']).toBe('MASS_DELETE_BLOCKED');
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(snapshotAfterStep1);
    });

    it('2. 分割による全消去攻撃の阻止: 有効3本を 1→1→1 本と分割削除しても最終0本化が MASS_DELETE_BLOCKED で阻止されること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T02:00:00.000Z' });
      const bottles = [makeBottle(1), makeBottle(2), makeBottle(3)];
      seedBottlesOnServer(harness, bottles);

      // 1本目削除
      const del1 = bottles.map((b, i) =>
        i === 0 ? { ...b, deleted: true, updatedAt: '2026-12-03T02:00:00.000Z' } : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: del1,
          photoMetas: [],
        }).ok
      ).toBe(true);

      // 2本目削除
      harness.setNowIso('2026-12-03T02:05:00.000Z');
      const del2 = del1.map((b, i) =>
        i === 1 ? { ...b, deleted: true, updatedAt: '2026-12-03T02:05:00.000Z' } : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: del2,
          photoMetas: [],
        }).ok
      ).toBe(true);

      const snapshotBeforeFinal = harness.getSheet('Bottles').getRawRows();

      // 3本目（全消去）は累積初期基準 3本 >= 3 により G1 で阻止
      harness.setNowIso('2026-12-03T02:10:00.000Z');
      const del3 = del2.map((b, i) =>
        i === 2 ? { ...b, deleted: true, updatedAt: '2026-12-03T02:10:00.000Z' } : b
      );
      const res3 = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: del3,
        photoMetas: [],
      });
      expect(res3['ok']).toBe(false);
      expect(res3['errorCode']).toBe('MASS_DELETE_BLOCKED');
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(snapshotBeforeFinal);
    });

    it('3. 大規模コレクション／偽装水増し後の分割削除阻止 (G3): 60本から 4本ずつ削除しても累積20本超で MASS_DELETE_BLOCKED になること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T03:00:00.000Z' });
      let currentBottles = Array.from({ length: 60 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, currentBottles);

      // 4本ずつ 5回（計20本）までは許可
      for (let round = 0; round < 5; round++) {
        const ts = `2026-12-03T03:${String(round * 5).padStart(2, '0')}:00.000Z`;
        harness.setNowIso(ts);
        const start = round * 4;
        const end = start + 4;
        currentBottles = currentBottles.map((b, idx) =>
          idx >= start && idx < end ? { ...b, deleted: true, updatedAt: ts } : b
        );
        const res = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: currentBottles,
          photoMetas: [],
        });
        expect(res.ok).toBe(true);
      }

      const snapshotAt20 = harness.getSheet('Bottles').getRawRows();

      // 6回目（さらに4本 = 累積24本 > 20本）は G3 で阻止
      const tsBlock = '2026-12-03T03:30:00.000Z';
      harness.setNowIso(tsBlock);
      const attempt24 = currentBottles.map((b, idx) =>
        idx >= 20 && idx < 24 ? { ...b, deleted: true, updatedAt: tsBlock } : b
      );
      const resBlock = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attempt24,
        photoMetas: [],
      });
      expect(resBlock['ok']).toBe(false);
      expect(resBlock['errorCode']).toBe('MASS_DELETE_BLOCKED');
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(snapshotAt20);

      // さらに途中から偽装ボトルを大量追加して分母を水増ししようとしても、windowInitialActive 基準・G3 上限は破れないこと
      const paddedHarness = createGasTestHarness({ nowIso: '2026-12-03T03:00:00.000Z' });
      const initialTen = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(paddedHarness, initialTen);
      // まず4本削除（ウィンドウ開始時 beforeActiveCount = 10 を固定）
      const delFour = initialTen.map((b, i) =>
        i < 4 ? { ...b, deleted: true, updatedAt: '2026-12-03T03:00:00.000Z' } : b
      );
      expect(
        paddedHarness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: delFour,
          photoMetas: [],
        }).ok
      ).toBe(true);

      // 偽装ボトルを40本追加し、追加で2本削除（現在有効数ベースなら 2/46 < 過半数 だが、初期基準10本で 6/10 = 過半数 のため阻止）
      paddedHarness.setNowIso('2026-12-03T03:10:00.000Z');
      const fakePadding = Array.from({ length: 40 }, (_, i) =>
        makeBottle(100 + i, { updatedAt: '2026-12-03T03:10:00.000Z' })
      );
      const paddedAttempt = [
        ...delFour.map((b, i) =>
          i >= 4 && i < 6 ? { ...b, deleted: true, updatedAt: '2026-12-03T03:10:00.000Z' } : b
        ),
        ...fakePadding,
      ];
      const resPadded = paddedHarness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: paddedAttempt,
        photoMetas: [],
      });
      expect(resPadded['ok']).toBe(false);
      expect(resPadded['errorCode']).toBe('MASS_DELETE_BLOCKED');
    });

    it('4. ボトル非削除の写真剥がし分割攻撃の阻止 (G4): Drive写真を10枚ずつ3回外すと累積30件>20件で3回目が阻止されること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T04:00:00.000Z' });
      const bottles: BottleRecord[] = [];
      const metas: PhotoSyncMeta[] = [];

      // 3本のボトルに各10枚ずつ計30枚の同期済み写真を紐付ける
      let seq = 1;
      for (let bIdx = 1; bIdx <= 3; bIdx++) {
        const bId = makeBottleUuid(bIdx);
        const pIds: string[] = [];
        for (let k = 0; k < 10; k++) {
          const pId = makePhotoUuid(seq);
          const driveId = `drive-cum-trash-${seq}`;
          harness.seedDriveFile(driveId, new Uint8Array([1, 2, 3]));
          pIds.push(pId);
          metas.push(makePhotoMeta(seq, bId, { driveFileId: driveId }));
          seq++;
        }
        bottles.push(makeBottle(bIdx, { photoIds: pIds, primaryPhotoId: pIds[0] ?? null }));
      }
      seedBottlesOnServer(harness, bottles, metas);

      // 1回目: ボトル1の10枚を外す → 成功 (累積ゴミ箱 10件)
      let current = bottles.map((b, idx) =>
        idx === 0
          ? { ...b, photoIds: [], primaryPhotoId: null, updatedAt: '2026-12-03T04:00:00.000Z' }
          : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: current,
          photoMetas: [],
        }).ok
      ).toBe(true);
      expect(harness.listActiveDriveFileIds()).toHaveLength(20);

      // 2回目: ボトル2の10枚を外す → 成功 (累積ゴミ箱 20件)
      harness.setNowIso('2026-12-03T04:10:00.000Z');
      current = current.map((b, idx) =>
        idx === 1
          ? { ...b, photoIds: [], primaryPhotoId: null, updatedAt: '2026-12-03T04:10:00.000Z' }
          : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: current,
          photoMetas: [],
        }).ok
      ).toBe(true);
      expect(harness.listActiveDriveFileIds()).toHaveLength(10);

      // 3回目: ボトル3の10枚を外そうとする → 累積30件 > 20件で MASS_DELETE_BLOCKED
      harness.setNowIso('2026-12-03T04:20:00.000Z');
      const attempt30 = current.map((b, idx) =>
        idx === 2
          ? { ...b, photoIds: [], primaryPhotoId: null, updatedAt: '2026-12-03T04:20:00.000Z' }
          : b
      );
      const res3 = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attempt30,
        photoMetas: [],
      });
      expect(res3['ok']).toBe(false);
      expect(res3['errorCode']).toBe('MASS_DELETE_BLOCKED');
      expect(harness.listActiveDriveFileIds()).toHaveLength(10);
    });

    it('5. 削除 0 件の通常同期は累積削除上限付近でも阻害されないこと', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T05:00:00.000Z' });
      const bottles = Array.from({ length: 50 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      // 4本ずつ4回 + 2本 = 計18本を削除済みの状態を作る
      let current = bottles;
      const chunks = [4, 4, 4, 4, 2];
      let offset = 0;
      chunks.forEach((size, idx) => {
        const ts = `2026-12-03T05:${String(idx * 5).padStart(2, '0')}:00.000Z`;
        harness.setNowIso(ts);
        current = current.map((b, bIdx) =>
          bIdx >= offset && bIdx < offset + size ? { ...b, deleted: true, updatedAt: ts } : b
        );
        offset += size;
        expect(
          harness.post<{ ok: boolean }>({
            action: 'sync_metadata',
            passphrase: TEST_PASSPHRASE,
            isInitialEmptyClient: false,
            bottles: current,
            photoMetas: [],
          }).ok
        ).toBe(true);
      });

      // 新規追加＆テキスト編集（削除0件）は正常通過すること
      harness.setNowIso('2026-12-03T05:30:00.000Z');
      const newBottle = makeBottle(999, {
        name: '上限付近での新規登録',
        updatedAt: '2026-12-03T05:30:00.000Z',
      });
      const editedExisting = {
        ...current[30]!,
        tastingNote: '編集更新',
        updatedAt: '2026-12-03T05:30:00.000Z',
      };
      const normalRes = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: [editedExisting, newBottle],
        photoMetas: [],
      });
      expect(normalRes.ok).toBe(true);
      expect(normalRes.bottles.filter((b) => !b.deleted)).toHaveLength(33);
    });

    it('6. 24時間経過後のウィンドウ自然失効により、古い削除履歴が剪定され通常範囲の削除が再び許可されること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T06:00:00.000Z' });
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      // 1日目: 4本削除（残6本）
      const day1 = bottles.map((b, i) =>
        i < 4 ? { ...b, deleted: true, updatedAt: '2026-12-03T06:00:00.000Z' } : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: day1,
          photoMetas: [],
        }).ok
      ).toBe(true);

      // 24時間1秒後: 旧イベントが自然失効し、残6本から2本削除（2/6、2<5 かつ過半数未満）が許可されること
      harness.setNowIso('2026-12-04T06:00:01.000Z');
      const day2 = day1.map((b, i) =>
        i >= 4 && i < 6 ? { ...b, deleted: true, updatedAt: '2026-12-04T06:00:01.000Z' } : b
      );
      const day2Res = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: day2,
        photoMetas: [],
      });
      expect(day2Res.ok).toBe(true);
      expect(day2Res.bottles.filter((b) => !b.deleted)).toHaveLength(4);
    });

    it('7. SyncMeta の deletionWindowLog が破損している場合は fail-closed (CORRUPTED_SHEET_DATA) で停止すること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T07:00:00.000Z' });
      const bottles = [makeBottle(1), makeBottle(2)];
      seedBottlesOnServer(harness, bottles);

      const syncMetaSheet = harness.getSheet('SyncMeta');
      syncMetaSheet.appendRow(['deletionWindowLog', '{broken json', '2026-12-03T07:00:00.000Z']);

      const res1 = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
      });
      expect(res1['ok']).toBe(false);
      expect(res1['errorCode']).toBe('CORRUPTED_SHEET_DATA');

      // 要素型不正（文字列が混入）でも CORRUPTED_SHEET_DATA で停止すること
      const rows = syncMetaSheet.getRawRows();
      const logRowIdx = rows.findIndex((r) => String(r[0]).trim() === 'deletionWindowLog');
      syncMetaSheet.getRange(logRowIdx + 1, 2, 1, 1).setValue(JSON.stringify([{ at: 'invalid-date' }]));

      const res2 = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
      });
      expect(res2['ok']).toBe(false);
      expect(res2['errorCode']).toBe('CORRUPTED_SHEET_DATA');
    });

    it('8. deletionWindowLog の書き込みに失敗した場合、Bottles・Photos・Drive ファイルを変更せず同期がエラーで中止されること (fail-closed)', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T08:00:00.000Z' });
      const bottles: BottleRecord[] = [];
      const metas: PhotoSyncMeta[] = [];
      for (let i = 1; i <= 5; i++) {
        const bId = makeBottleUuid(i);
        const pId = makePhotoUuid(i);
        const driveId = `drive-log-fail-${i}`;
        harness.seedDriveFile(driveId, new Uint8Array([1, 2, 3]));
        metas.push(makePhotoMeta(i, bId, { driveFileId: driveId }));
        bottles.push(makeBottle(i, { photoIds: [pId], primaryPhotoId: pId }));
      }
      seedBottlesOnServer(harness, bottles, metas);

      const bottlesBefore = harness.getSheet('Bottles').getRawRows();
      const photosBefore = harness.getSheet('Photos').getRawRows();

      // SyncMeta への deletionWindowLog 書き込み時だけ例外を発生させる
      harness.faults.onBeforeSetValues = (sheetName) => {
        if (sheetName === 'SyncMeta') {
          throw new Error('SyncMeta write permission/quota error');
        }
      };

      const attemptDeleteOne = bottles.map((b, i) =>
        i === 0
          ? {
              ...b,
              deleted: true,
              photoIds: [],
              primaryPhotoId: null,
              updatedAt: '2026-12-03T08:05:00.000Z',
            }
          : b
      );
      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attemptDeleteOne,
        photoMetas: [],
      });

      expect(res['ok']).toBe(false);
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(bottlesBefore);
      expect(harness.getSheet('Photos').getRawRows()).toEqual(photosBefore);
      expect(harness.listActiveDriveFileIds()).toHaveLength(5);
    });
  });

  describe('新規 1 (Opus 再監査 PR 4): MASS_DELETE_OVERRIDE ワンタイム一時許可', () => {
    it('1. 正規のまとめ削除の完遂: 通常時 MASS_DELETE_BLOCKED → MASS_DELETE_OVERRIDE 設定＋トークン送信で成功し、1回限り消費＆deletionWindowLog リセット＆2回目拒否されること', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T10:00:00.000Z' });
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      // 事前に2本削除して deletionWindowLog に履歴を作っておく
      const preDelete = bottles.map((b, i) =>
        i < 2 ? { ...b, deleted: true, updatedAt: '2026-12-03T10:00:00.000Z' } : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: preDelete,
          photoMetas: [],
        }).ok
      ).toBe(true);

      // 残り8本から6本を追加削除（計8本削除）→ 通常は MASS_DELETE_BLOCKED
      harness.setNowIso('2026-12-03T10:05:00.000Z');
      const bulkDelete = preDelete.map((b, i) =>
        i >= 2 && i < 8 ? { ...b, deleted: true, updatedAt: '2026-12-03T10:05:00.000Z' } : b
      );
      const blockedRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: bulkDelete,
        photoMetas: [],
      });
      expect(blockedRes['ok']).toBe(false);
      expect(blockedRes['errorCode']).toBe('MASS_DELETE_BLOCKED');

      // GAS スクリプトプロパティに 15分期限の有効な MASS_DELETE_OVERRIDE を設定し再送
      const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
      harness.properties['MASS_DELETE_OVERRIDE'] = `${validToken}|2026-12-03T10:20:00.000Z`;

      const overrideRes = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: bulkDelete,
        photoMetas: [],
        massDeleteOverrideToken: validToken,
      });
      expect(overrideRes.ok).toBe(true);
      expect(overrideRes.bottles.filter((b) => !b.deleted)).toHaveLength(2);

      // 1回限り自動消費され、deletionWindowLog が [] にリセットされていること
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBeUndefined();
      const syncMetaRows = harness.getSheet('SyncMeta').getRawRows();
      const logRow = syncMetaRows.find((r) => String(r[0]).trim() === 'deletionWindowLog');
      expect(logRow?.[1]).toBe('[]');

      // 同じトークンで2回目を送ると MASS_DELETE_OVERRIDE_INVALID で拒否されること
      harness.setNowIso('2026-12-03T10:06:00.000Z');
      const replayRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: bulkDelete,
        photoMetas: [],
        massDeleteOverrideToken: validToken,
      });
      expect(replayRes['ok']).toBe(false);
      expect(replayRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_INVALID');
    });

    it('2. 合言葉のみ攻撃者の拒否: 未設定時・不一致トークン時に MASS_DELETE_OVERRIDE_INVALID で拒否し、不一致試行で正規の一時許可を消去しないこと', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T11:00:00.000Z' });
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);
      const snapshotBefore = harness.getSheet('Bottles').getRawRows();

      const attackDeleteAll = bottles.map((b) => ({
        ...b,
        deleted: true,
        updatedAt: '2026-12-03T11:00:00.000Z',
      }));

      // 1. 未設定時に攻撃者が推測トークンを送信しても拒否
      const unsetRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attackDeleteAll,
        photoMetas: [],
        massDeleteOverrideToken: 'attacker-guessed-token-1234567890',
      });
      expect(unsetRes['ok']).toBe(false);
      expect(unsetRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_INVALID');
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(snapshotBefore);

      // 2. 所有者が一時許可を設定中に攻撃者が不一致トークンを試行 → 拒否しつつ正規プロパティは残存
      const ownerToken = 'owner-secret-override-token-32chars';
      const propVal = `${ownerToken}|2026-12-03T11:15:00.000Z`;
      harness.properties['MASS_DELETE_OVERRIDE'] = propVal;

      const mismatchRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attackDeleteAll,
        photoMetas: [],
        massDeleteOverrideToken: 'wrong-secret-override-token-32chars',
      });
      expect(mismatchRes['ok']).toBe(false);
      expect(mismatchRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_INVALID');
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBe(propVal);
      expect(harness.getSheet('Bottles').getRawRows()).toEqual(snapshotBefore);

      // 所有者本人はそのまま有効なトークンで成功できること
      const ownerRes = harness.post<{ ok: boolean }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: attackDeleteAll,
        photoMetas: [],
        massDeleteOverrideToken: ownerToken,
      });
      expect(ownerRes.ok).toBe(true);
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBeUndefined();
    });

    it('3. 期限切れ・最大TTL超過・形式不正・型不正の拒否と null/空文字の互換維持', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T12:00:00.000Z' });
      const bottles = [makeBottle(1), makeBottle(2)];
      seedBottlesOnServer(harness, bottles);

      // (a) 期限切れ: MASS_DELETE_OVERRIDE_EXPIRED で拒否＋プロパティ自動削除
      const validToken = 'valid-token-at-least-16-characters';
      harness.properties['MASS_DELETE_OVERRIDE'] = `${validToken}|2026-12-03T11:59:59.000Z`;
      const expiredRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
        massDeleteOverrideToken: validToken,
      });
      expect(expiredRes['ok']).toBe(false);
      expect(expiredRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_EXPIRED');
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBeUndefined();

      // (b) 最大TTL (60分) 超過: MASS_DELETE_OVERRIDE_INVALID で fail-closed 拒否
      harness.properties['MASS_DELETE_OVERRIDE'] = `${validToken}|2026-12-03T13:00:01.000Z`;
      const overTtlRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
        massDeleteOverrideToken: validToken,
      });
      expect(overTtlRes['ok']).toBe(false);
      expect(overTtlRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_INVALID');

      // (c) プロパティ形式不正（16文字未満の短いトークン、区切り不正）
      harness.properties['MASS_DELETE_OVERRIDE'] = 'short|2026-12-03T12:15:00.000Z';
      const shortTokenRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
        massDeleteOverrideToken: 'short',
      });
      expect(shortTokenRes['ok']).toBe(false);
      expect(shortTokenRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_INVALID');

      harness.properties['MASS_DELETE_OVERRIDE'] = `${validToken}-no-separator`;
      const badFormatRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
        massDeleteOverrideToken: validToken,
      });
      expect(badFormatRes['ok']).toBe(false);
      expect(badFormatRes['errorCode']).toBe('MASS_DELETE_OVERRIDE_INVALID');
      delete harness.properties['MASS_DELETE_OVERRIDE'];

      // (d) リクエスト型不正（非文字列）は INVALID_PAYLOAD
      const nonStringRes = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles,
        photoMetas: [],
        massDeleteOverrideToken: 12345,
      });
      expect(nonStringRes['ok']).toBe(false);
      expect(nonStringRes['errorCode']).toBe('INVALID_PAYLOAD');

      // (e) null / 空文字は未指定扱い（現行アプリ完全互換）
      for (const emptyVal of [null, '']) {
        const compatRes = harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles,
          photoMetas: [],
          massDeleteOverrideToken: emptyVal,
        });
        expect(compatRes.ok).toBe(true);
      }
    });

    it('4. Drive ゴミ箱 20件超を含む古いバックアップ復元相当の一時許可完遂と、直後の通常削除・編集が累積ウィンドウに引っかからないこと', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T14:00:00.000Z' });
      const bottles: BottleRecord[] = [];
      const metas: PhotoSyncMeta[] = [];
      // 30本のボトルのうち、先頭3本に計25枚の同期済み写真を紐付け、残27本は写真なしとする
      let pSeq = 1;
      for (let bIdx = 1; bIdx <= 30; bIdx++) {
        const bId = makeBottleUuid(bIdx);
        const pIds: string[] = [];
        if (bIdx <= 3) {
          const count = bIdx === 1 ? 9 : 8;
          for (let k = 0; k < count; k++) {
            const pId = makePhotoUuid(pSeq);
            const driveId = `drive-restore-trash-${pSeq}`;
            harness.seedDriveFile(driveId, new Uint8Array([1, 2, 3]));
            pIds.push(pId);
            metas.push(makePhotoMeta(pSeq, bId, { driveFileId: driveId }));
            pSeq++;
          }
        }
        bottles.push(makeBottle(bIdx, { photoIds: pIds, primaryPhotoId: pIds[0] ?? null }));
      }
      seedBottlesOnServer(harness, bottles, metas);
      expect(harness.listActiveDriveFileIds()).toHaveLength(25);

      // 25枚の写真を外す（古いバックアップ復元相当）→ 通常時は MASS_DELETE_BLOCKED
      const stripAllPhotos = bottles.map((b) => ({
        ...b,
        photoIds: [],
        primaryPhotoId: null,
        updatedAt: '2026-12-03T14:00:00.000Z',
      }));
      expect(
        harness.post({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: stripAllPhotos,
          photoMetas: [],
        })['errorCode']
      ).toBe('MASS_DELETE_BLOCKED');

      // 一時許可を設定して実行 → 25件すべてゴミ箱移動して完遂、プロパティ消去＆ウィンドウリセット
      const overrideToken = 'restore-override-token-32characters';
      harness.properties['MASS_DELETE_OVERRIDE'] = `${overrideToken}|2026-12-03T14:15:00.000Z`;
      const res = harness.post<{ ok: boolean }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: stripAllPhotos,
        photoMetas: [],
        massDeleteOverrideToken: overrideToken,
      });
      expect(res.ok).toBe(true);
      expect(harness.listActiveDriveFileIds()).toHaveLength(0);
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBeUndefined();

      // 直後に通常範囲の小規模削除（30本中2本）を実行しても累積ウィンドウリセット済みのため正常通過すること
      harness.setNowIso('2026-12-03T14:05:00.000Z');
      const smallDeleteAfter = stripAllPhotos.map((b, i) =>
        i < 2 ? { ...b, deleted: true, updatedAt: '2026-12-03T14:05:00.000Z' } : b
      );
      const followUpRes = harness.post<{ ok: boolean; bottles: BottleRecord[] }>({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: smallDeleteAfter,
        photoMetas: [],
      });
      expect(followUpRes.ok).toBe(true);
      expect(followUpRes.bottles.filter((b) => !b.deleted)).toHaveLength(28);
    });

    it('5. 一時許可適用時に deletionWindowLog のリセット書込が失敗した場合、同期がエラーになり MASS_DELETE_OVERRIDE トークンが消費されないこと', () => {
      const harness = createGasTestHarness({ nowIso: '2026-12-03T15:00:00.000Z' });
      const bottles = Array.from({ length: 10 }, (_, i) => makeBottle(i + 1));
      seedBottlesOnServer(harness, bottles);

      // まず通常範囲で2本削除し、deletionWindowLog 行が存在する状態にする
      const preDelete = bottles.map((b, i) =>
        i < 2 ? { ...b, deleted: true, updatedAt: '2026-12-03T15:00:00.000Z' } : b
      );
      expect(
        harness.post<{ ok: boolean }>({
          action: 'sync_metadata',
          passphrase: TEST_PASSPHRASE,
          isInitialEmptyClient: false,
          bottles: preDelete,
          photoMetas: [],
        }).ok
      ).toBe(true);

      const overrideToken = 'reset-fail-override-token-32chars';
      const propValue = `${overrideToken}|2026-12-03T15:15:00.000Z`;
      harness.properties['MASS_DELETE_OVERRIDE'] = propValue;

      // Photos 書込後に発生する 2回目の SyncMeta 書込（writeDeletionWindowLog([])）だけ失敗させる
      let afterPhotosWrite = false;
      let syncMetaWritesAfterPhotos = 0;
      harness.faults.onBeforeSetValues = (sheetName) => {
        if (sheetName === 'Photos') {
          afterPhotosWrite = true;
          return;
        }
        if (sheetName === 'SyncMeta' && afterPhotosWrite) {
          syncMetaWritesAfterPhotos += 1;
          if (syncMetaWritesAfterPhotos === 2) {
            throw new Error('SyncMeta deletionWindowLog reset write error');
          }
        }
      };

      const bulkDelete = preDelete.map((b, i) =>
        i >= 2 && i < 8 ? { ...b, deleted: true, updatedAt: '2026-12-03T15:05:00.000Z' } : b
      );
      const res = harness.post({
        action: 'sync_metadata',
        passphrase: TEST_PASSPHRASE,
        isInitialEmptyClient: false,
        bottles: bulkDelete,
        photoMetas: [],
        massDeleteOverrideToken: overrideToken,
      });

      expect(res['ok']).toBe(false);
      // リセット書込失敗時は MASS_DELETE_OVERRIDE が削除（消費）されていないこと
      expect(harness.properties['MASS_DELETE_OVERRIDE']).toBe(propValue);
    });
  });
});

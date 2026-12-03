import { describe, it, expect } from 'vitest';
import { BottleRecord, PhotoSyncMeta } from '../src/types/sake';
import { createGasTestHarness } from './helpers/gasTestHarness';
import {
  TEST_PASSPHRASE,
  makeBottleUuid,
  makePhotoUuid,
  makeBottle,
  makePhotoMeta,
  seedBottlesOnServer,
} from './helpers/gasBackendFixtures';

describe('GAS バックエンド (gas/Code.gs) MASS_DELETE_OVERRIDE 一時許可 テスト', () => {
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

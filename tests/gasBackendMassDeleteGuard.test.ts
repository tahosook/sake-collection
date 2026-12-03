import { describe, it, expect } from 'vitest';
import { BottleRecord, PhotoSyncMeta, SAKE_CATEGORIES } from '../src/types/sake';
import { createGasTestHarness } from './helpers/gasTestHarness';
import {
  TEST_PASSPHRASE,
  makeBottleUuid,
  makePhotoUuid,
  makeBottle,
  makePhotoMeta,
  makePhotoRecord,
  seedBottlesOnServer,
} from './helpers/gasBackendFixtures';

describe('GAS バックエンド (gas/Code.gs) スキーマ検証・未来日時・大量削除ガード M5 テスト', () => {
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

});

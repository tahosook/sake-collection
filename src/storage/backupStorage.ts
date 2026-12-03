import {
  BackupData,
  BottleRecord,
  PhotoRecord,
  PhotoSyncMeta,
} from '../types/sake';
import { resolveEffectivePrimaryPhotoId } from '../domain/photoUtils';
import {
  hasSampleDataRecords,
  sanitizeDeletedBottle,
  toPhotoSyncMeta,
} from '../domain/syncMerge';
import {
  validateBackupData,
  validateBottleRecord,
  validatePhotoRecord,
} from '../domain/validation';
import { getDb, setMeta, runReadWriteTx } from './dbConnection';
import { PENDING_REMOTE_PHOTOS_META_KEY } from './syncStorage';

// ==========================================
// バックアップ書き出し・読み込み (Export / Import)
// ==========================================

export interface ExportBackupBlobResult {
  blob: Blob;
  bottleCount: number;
  photoCount: number;
  repairedReferenceCount: number;
}

const BACKUP_EXPORT_CHUNK_BYTES = 512 * 1024; // 512KB ごとに Blob チャンク化 (S6)

function normalizeBottleForExport(
  b: BottleRecord,
  existingPhotoIdsForBottle: Set<string>
): { bottle: BottleRecord; repairedCount: number } {
  if (b.deleted) {
    if (b.photoIds.length === 0 && b.primaryPhotoId === null) {
      return { bottle: b, repairedCount: 0 };
    }
    return {
      bottle: {
        ...b,
        photoIds: [],
        primaryPhotoId: null,
      },
      repairedCount: 0,
    };
  }

  const cleanedPhotoIds = b.photoIds.filter((pid) => existingPhotoIdsForBottle.has(pid));
  const repairedCount = b.photoIds.length - cleanedPhotoIds.length;
  const cleanedPrimary = resolveEffectivePrimaryPhotoId(cleanedPhotoIds, b.primaryPhotoId);

  if (repairedCount > 0 || cleanedPrimary !== b.primaryPhotoId) {
    return {
      bottle: {
        ...b,
        photoIds: cleanedPhotoIds,
        primaryPhotoId: cleanedPrimary,
      },
      repairedCount,
    };
  }

  return { bottle: b, repairedCount: 0 };
}

/**
 * IndexedDB 内の全データをバックアップ形式（BackupData）で書き出す
 *
 * 整合性保証 (M4):
 * - deleted === true のボトルは photoIds: [], primaryPhotoId: null に正規化する。
 * - 有効ボトルに欠損写真参照がある場合は自動修復して双方向整合を保つ。
 * - 出力確定前に validateBackupData による自己検証を必ず通し、失敗時は lastBackupAt を更新せず例外を投げる。
 */
export async function exportBackupData(
  nowIso: string = new Date().toISOString()
): Promise<BackupData> {
  const db = await getDb();
  const tx = db.transaction(['bottles', 'photos'], 'readonly');
  const rawBottles = await tx.objectStore('bottles').getAll();
  const rawPhotos = await tx.objectStore('photos').getAll();
  await tx.done;

  const rawBottleMap = new Map<string, BottleRecord>(rawBottles.map((b) => [b.id, b]));
  const actualPhotoIdsByBottle = new Map<string, Set<string>>();

  const photos = rawPhotos.filter((p) => {
    if (p.deleted) {
      return false;
    }
    const parent = rawBottleMap.get(p.bottleId);
    if (!parent || parent.deleted || !parent.photoIds.includes(p.id)) {
      return false;
    }
    let idSet = actualPhotoIdsByBottle.get(p.bottleId);
    if (!idSet) {
      idSet = new Set<string>();
      actualPhotoIdsByBottle.set(p.bottleId, idSet);
    }
    idSet.add(p.id);
    return true;
  });

  const bottles = rawBottles.map((b) => {
    const idSet = actualPhotoIdsByBottle.get(b.id) ?? new Set<string>();
    return normalizeBottleForExport(b, idSet).bottle;
  });

  const backup: BackupData = {
    schemaVersion: 1,
    exportedAt: nowIso,
    bottles,
    photos,
  };

  // M4: 書き出し自己検証
  const valRes = validateBackupData(backup);
  if (!valRes.success) {
    throw new Error(`バックアップデータの自己検証に失敗しました: ${valRes.error}`);
  }

  await setMeta('lastBackupAt', nowIso, nowIso);
  return valRes.data;
}

/**
 * IndexedDB 内の全データを省メモリ（カーソル逐次走査＋チャンク Blob 化）で JSON Blob として書き出す (S6 / M4)
 *
 * - photos ストアを openCursor() で1件ずつ検証・コンパクトシリアライズし、512KB ごとに Blob へ逃がして文字列参照を解放する。
 * - 書き出し確定前に全レコードのスキーマおよび双方向整合を検証し、失敗時は lastBackupAt を更新せず例外を投げる。
 */
export async function exportBackupBlob(
  nowIso: string = new Date().toISOString()
): Promise<ExportBackupBlobResult> {
  const headerCheck = validateBackupData({
    schemaVersion: 1,
    exportedAt: nowIso,
    bottles: [],
    photos: [],
  });
  if (!headerCheck.success) {
    throw new Error(`バックアップデータの自己検証に失敗しました: ${headerCheck.error}`);
  }

  const db = await getDb();
  const tx = db.transaction(['bottles', 'photos'], 'readonly');
  const rawBottles = await tx.objectStore('bottles').getAll();
  const rawBottleMap = new Map<string, BottleRecord>(rawBottles.map((b) => [b.id, b]));

  const actualPhotoIdsByBottle = new Map<string, Set<string>>();
  const seenPhotoIds = new Set<string>();
  const photoBlobParts: Blob[] = [];
  let currentChunkStrings: string[] = [];
  let currentChunkBytes = 0;
  let photoCount = 0;

  let cursor = await tx.objectStore('photos').openCursor();
  while (cursor) {
    const p = cursor.value;
    if (!p.deleted) {
      const parent = rawBottleMap.get(p.bottleId);
      if (parent && !parent.deleted && parent.photoIds.includes(p.id)) {
        if (seenPhotoIds.has(p.id)) {
          throw new Error(
            `バックアップデータの自己検証に失敗しました: 重複する写真 ID が見つかりました: ${p.id}`
          );
        }
        const photoVal = validatePhotoRecord(p, photoCount + 1);
        if (!photoVal.success) {
          throw new Error(`バックアップデータの自己検証に失敗しました: ${photoVal.error}`);
        }
        seenPhotoIds.add(p.id);

        let idSet = actualPhotoIdsByBottle.get(p.bottleId);
        if (!idSet) {
          idSet = new Set<string>();
          actualPhotoIdsByBottle.set(p.bottleId, idSet);
        }
        idSet.add(p.id);

        const serialized = JSON.stringify(photoVal.data);
        const piece = photoCount > 0 ? `,${serialized}` : serialized;
        currentChunkStrings.push(piece);
        currentChunkBytes += piece.length;
        photoCount++;

        if (currentChunkBytes >= BACKUP_EXPORT_CHUNK_BYTES) {
          photoBlobParts.push(new Blob(currentChunkStrings, { type: 'application/json' }));
          currentChunkStrings = [];
          currentChunkBytes = 0;
        }
      }
    }
    cursor = await cursor.continue();
  }
  await tx.done;

  if (currentChunkStrings.length > 0) {
    photoBlobParts.push(new Blob(currentChunkStrings, { type: 'application/json' }));
    currentChunkStrings = [];
  }

  const normalizedBottles: BottleRecord[] = [];
  const seenBottleIds = new Set<string>();
  let repairedReferenceCount = 0;

  for (let i = 0; i < rawBottles.length; i++) {
    const rawBottle = rawBottles[i]!;
    const idSet = actualPhotoIdsByBottle.get(rawBottle.id) ?? new Set<string>();
    const { bottle: normalized, repairedCount } = normalizeBottleForExport(rawBottle, idSet);
    repairedReferenceCount += repairedCount;

    if (seenBottleIds.has(normalized.id)) {
      throw new Error(
        `バックアップデータの自己検証に失敗しました: 重複するボトル ID が見つかりました: ${normalized.id}`
      );
    }
    const bottleVal = validateBottleRecord(normalized, i + 1);
    if (!bottleVal.success) {
      throw new Error(`バックアップデータの自己検証に失敗しました: ${bottleVal.error}`);
    }
    seenBottleIds.add(normalized.id);
    normalizedBottles.push(bottleVal.data);
  }

  const header = `{"schemaVersion":1,"exportedAt":${JSON.stringify(nowIso)},"bottles":${JSON.stringify(normalizedBottles)},"photos":[`;
  const blob = new Blob([header, ...photoBlobParts, ']}'], { type: 'application/json' });

  await setMeta('lastBackupAt', nowIso, nowIso);
  return {
    blob,
    bottleCount: normalizedBottles.length,
    photoCount,
    repairedReferenceCount,
  };
}

export type ImportBackupResult =
  | { success: true; count: { bottles: number; photos: number } }
  | { success: false; error: string };

/**
 * バックアップデータを検証し、整合性が確認された場合のみ IndexedDB に復元する (M1 対応)
 *
 * 要件:
 * - 読み込み前の厳密検証（validateBackupData）
 * - 検証失敗時は既存データを一切変更せずエラーを返す（アトミックな拒否）
 * - 検証成功時:
 *   - 復元基準時刻 restoredAt を既存データ・バックアップ内の最大 updatedAt より真に新しい時刻へ確定
 *   - 復元ボトル・写真の updatedAt を restoredAt に昇格、復元写真の driveFileId を null にリセット
 *   - 復元前にこの端末に存在しバックアップに含まれないボトルをトームストーン化し、同期済み写真を pendingDeletedPhotos へ退避
 *   - syncDownloadCache を削除、isSampleDataLoaded を実データ有無へ整合、pendingBackupRestoreAt を記録
 */
export async function importBackupData(
  raw: unknown,
  nowIsoInput?: string
): Promise<ImportBackupResult> {
  // 1. スキーマ・整合性・参照関係の厳密検証
  const valResult = validateBackupData(raw);
  if (!valResult.success) {
    return { success: false, error: valResult.error };
  }

  const { bottles, photos } = valResult.data;

  // 2. 単一トランザクション内で既存退避・クリア・昇格投入
  try {
    return await runReadWriteTx(['bottles', 'photos', 'meta'], async (tx) => {
      const bottleStore = tx.objectStore('bottles');
      const photoStore = tx.objectStore('photos');
      const metaStore = tx.objectStore('meta');

      const existingBottles = await bottleStore.getAll();
      const existingPhotos = await photoStore.getAll();
      const existingPendingMeta = await metaStore.get('pendingDeletedPhotos');
      const lastSyncRec = await metaStore.get('lastSyncAt');

      const baseNowMs = nowIsoInput ? Date.parse(nowIsoInput) : Date.now();
      let maxExistingMs = Number.isFinite(baseNowMs) ? baseNowMs : Date.now();

      const considerTimestamp = (iso: unknown) => {
        if (typeof iso === 'string') {
          const ms = Date.parse(iso);
          if (Number.isFinite(ms) && ms >= maxExistingMs) {
            maxExistingMs = ms + 1;
          }
        }
      };

      for (const eb of existingBottles) {
        considerTimestamp(eb.updatedAt);
      }
      for (const ep of existingPhotos) {
        considerTimestamp(ep.updatedAt);
      }
      for (const ib of bottles) {
        considerTimestamp(ib.updatedAt);
      }
      for (const ip of photos) {
        considerTimestamp(ip.updatedAt);
      }
      considerTimestamp(lastSyncRec?.value);

      const restoredAt = new Date(maxExistingMs).toISOString();

      const activePhotos = photos.filter((p) => !p.deleted);
      const importedBottleIdSet = new Set(bottles.map((b) => b.id));
      const importedPhotoIdSet = new Set(activePhotos.map((p) => p.id));

      const bottlesToPut: BottleRecord[] = bottles.map((b) => {
        const sanitized = sanitizeDeletedBottle({
          ...b,
          updatedAt: restoredAt,
        });
        if (sanitized.deleted) {
          return sanitized;
        }
        const cleanedPhotoIds = sanitized.photoIds.filter((pid) =>
          importedPhotoIdSet.has(pid)
        );
        return {
          ...sanitized,
          photoIds: cleanedPhotoIds,
          primaryPhotoId: resolveEffectivePrimaryPhotoId(
            cleanedPhotoIds,
            sanitized.primaryPhotoId
          ),
        };
      });

      // 復元前にこの端末に存在したバックアップ外ボトルをトームストーンとして残す
      for (const eb of existingBottles) {
        if (!importedBottleIdSet.has(eb.id)) {
          bottlesToPut.push({
            ...eb,
            deleted: true,
            updatedAt: restoredAt,
            photoIds: [],
            primaryPhotoId: null,
          });
        }
      }

      // deleted: true の写真は保存対象から除外（書き出し・同期側の物理削除方針と整合）
      const photosToPut: PhotoRecord[] = activePhotos.map((p) => ({
        ...p,
        driveFileId: null,
        updatedAt: restoredAt,
      }));

      // pendingDeletedPhotos の更新（復元対象写真 ID の古い削除予約を除外し、今回消える同期済み写真を追記）
      const existingPendingList = Array.isArray(existingPendingMeta?.value)
        ? (existingPendingMeta.value as PhotoSyncMeta[])
        : [];
      const pendingMap = new Map<string, PhotoSyncMeta>();
      for (const pm of existingPendingList) {
        if (!importedPhotoIdSet.has(pm.id)) {
          pendingMap.set(pm.id, pm);
        }
      }
      for (const ep of existingPhotos) {
        if (!importedPhotoIdSet.has(ep.id) && ep.driveFileId !== null) {
          pendingMap.set(ep.id, {
            ...toPhotoSyncMeta(ep),
            deleted: true,
            updatedAt: restoredAt,
          });
        }
      }

      await bottleStore.clear();
      await photoStore.clear();

      for (const bottle of bottlesToPut) {
        await bottleStore.put(bottle);
      }
      for (const photo of photosToPut) {
        await photoStore.put(photo);
      }

      await metaStore.put({
        key: 'pendingDeletedPhotos',
        value: Array.from(pendingMap.values()),
        updatedAt: restoredAt,
      });
      const isSample = hasSampleDataRecords(bottles);
      await metaStore.put({
        key: 'isSampleDataLoaded',
        value: isSample,
        updatedAt: restoredAt,
      });
      await metaStore.put({
        key: 'syncDirty',
        value: !isSample,
        updatedAt: restoredAt,
      });
      if (isSample) {
        await metaStore.delete('pendingBackupRestoreAt');
      } else {
        await metaStore.put({
          key: 'pendingBackupRestoreAt',
          value: restoredAt,
          updatedAt: restoredAt,
        });
      }
      await metaStore.put({
        key: 'lastImportAt',
        value: restoredAt,
        updatedAt: restoredAt,
      });
      await metaStore.delete('syncDownloadCache');
      await metaStore.delete(PENDING_REMOTE_PHOTOS_META_KEY);

      return {
        success: true,
        count: {
          bottles: bottles.length,
          photos: photosToPut.length,
        },
      };
    });
  } catch (err) {
    return {
      success: false,
      error: `データベースへの書き込み中にエラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ==========================================
// サンプルデータ読み込み・全クリア
// ==========================================

/**
 * 受入確認用サンプルデータを IndexedDB に一括投入する
 */
export async function loadSampleData(): Promise<{ bottles: number; photos: number }> {
  // IDB トランザクション開始前に動的 import を解決する（TX 内の非 IDB await 回避）
  const { SAMPLE_BOTTLES, SAMPLE_PHOTOS } = await import('../data/sampleData');

  return runReadWriteTx(['bottles', 'photos', 'meta'], async (tx) => {
    await tx.objectStore('bottles').clear();
    await tx.objectStore('photos').clear();

    for (const b of SAMPLE_BOTTLES) {
      await tx.objectStore('bottles').put(b);
    }
    for (const p of SAMPLE_PHOTOS) {
      await tx.objectStore('photos').put(p);
    }

    const nowIso = new Date().toISOString();
    await tx.objectStore('meta').put({
      key: 'isSampleDataLoaded',
      value: true,
      updatedAt: nowIso,
    });
    await tx.objectStore('meta').put({
      key: 'syncDirty',
      value: false,
      updatedAt: nowIso,
    });
    await tx.objectStore('meta').delete('pendingBackupRestoreAt');
    await tx.objectStore('meta').delete(PENDING_REMOTE_PHOTOS_META_KEY);

    return {
      bottles: SAMPLE_BOTTLES.length,
      photos: SAMPLE_PHOTOS.length,
    };
  });
}

/**
 * データベースの全ストアを完全にクリアする
 */
export async function clearDatabase(): Promise<void> {
  return runReadWriteTx(['bottles', 'photos', 'meta'], async (tx) => {
    await tx.objectStore('bottles').clear();
    await tx.objectStore('photos').clear();
    await tx.objectStore('meta').clear();
  });
}

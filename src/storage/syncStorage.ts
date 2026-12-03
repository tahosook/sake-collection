import { IDBPObjectStore, StoreNames } from 'idb';
import {
  BottleRecord,
  PhotoRecord,
  PhotoSyncMeta,
  SyncConnectionConfig,
} from '../types/sake';
import { resolveEffectivePrimaryPhotoId } from '../domain/photoUtils';
import { sanitizeDeletedBottle } from '../domain/syncMerge';
import { getDb, getMeta, setMeta, runReadWriteTx, SakeCollectionDBSchema } from './dbConnection';

// ==========================================
// 同期コミット・メタデータ操作 (Sync Commit)
// ==========================================

export const PENDING_REMOTE_PHOTOS_META_KEY = 'pendingRemotePhotos';

export interface PendingRemoteBottlePhotos {
  /** 他端末から未到着のためローカル bottles.photoIds から一時除外している写真 ID 群 */
  photoIds: string[];
  /** 除外時点でボトルの代表写真だった ID（photoIds に含まれる場合のみ非 null） */
  primaryPhotoId: string | null;
}

export type PendingRemotePhotosMap = Record<string, PendingRemoteBottlePhotos>;

function normalizePendingRemotePhotosMap(raw: unknown): PendingRemotePhotosMap {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }

  const normalized: PendingRemotePhotosMap = {};
  for (const [bottleId, entry] of Object.entries(raw)) {
    if (!bottleId || typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      continue;
    }
    const rawIds = (entry as { photoIds?: unknown }).photoIds;
    if (!Array.isArray(rawIds)) {
      continue;
    }
    const uniqueIds: string[] = [];
    const seen = new Set<string>();
    for (const id of rawIds) {
      if (typeof id === 'string' && id.length > 0 && !seen.has(id)) {
        seen.add(id);
        uniqueIds.push(id);
      }
    }
    if (uniqueIds.length === 0) {
      continue;
    }
    const rawPrimary = (entry as { primaryPhotoId?: unknown }).primaryPhotoId;
    const primaryPhotoId =
      typeof rawPrimary === 'string' && seen.has(rawPrimary) ? rawPrimary : null;
    normalized[bottleId] = {
      photoIds: uniqueIds,
      primaryPhotoId,
    };
  }
  return normalized;
}

export interface CommitSyncResultInput {
  /** 反映する全ボトルレコード（LWW マージ結果） */
  bottles: BottleRecord[];
  /** ローカル photos ストアから物理削除する写真 ID リスト (孤立・不要データ) */
  photosToPurge?: string[];
  /** ローカル photos ストアに追加または更新する写真レコード */
  photosToUpsert?: PhotoRecord[];
  /** 確定した同期完了日時 (ISO 8601 UTC) */
  syncedAtIso: string;
  /** 同期開始時のローカルボトル updatedAt スナップショット (S2: 同期中編集の保護用) */
  snapshotBottleUpdatedAt?: Record<string, string>;
  /** 同期開始時にサーバーへ送信済みだった pendingDeletedPhotos スナップショット (S2) */
  sentPendingDeletedPhotos?: Array<{ id: string; updatedAt: string }>;
  /** 今回の同期で処理した pendingBackupRestoreAt の値 (M1) */
  consumedBackupRestoreAt?: string;
}

export interface CommitSyncResultOutput {
  /** 同期中にローカルで発生した変更を保護したため、再同期が推奨されるかどうか */
  hasPendingLocalChanges: boolean;
}

/**
 * 同期結果を単一トランザクションで IndexedDB にアトミック反映する
 */
export async function commitSyncResultToDb(
  input: CommitSyncResultInput
): Promise<CommitSyncResultOutput> {
  const {
    bottles,
    photosToPurge = [],
    photosToUpsert = [],
    syncedAtIso,
    snapshotBottleUpdatedAt,
    sentPendingDeletedPhotos,
    consumedBackupRestoreAt,
  } = input;

  return runReadWriteTx(['bottles', 'photos', 'meta'], async (tx) => {
    const bottleStore = tx.objectStore('bottles');
    const photoStore = tx.objectStore('photos');
    const metaStore = tx.objectStore('meta');

    const existingBottles = await bottleStore.getAll();
    const existingBottleMap = new Map<string, BottleRecord>(existingBottles.map((b) => [b.id, b]));
    const existingPhotoKeys = await photoStore.getAllKeys();
    const effectivePhotoIds = new Set<string>(existingPhotoKeys);

    let hasPendingLocalChanges = false;
    const finalBottleMap = new Map<string, BottleRecord>();
    // S2 でローカル版を保護したボトルについて、リモート応答版を参照できるよう保持する
    const s2ProtectedRemoteMap = new Map<string, BottleRecord>();

    // 1. リモートボトルと同期中ローカル編集の競合解決 (S2)
    for (const b of bottles) {
      const sanitizedRemote = sanitizeDeletedBottle(b);
      const existingLocal = existingBottleMap.get(b.id);

      if (snapshotBottleUpdatedAt !== undefined && existingLocal !== undefined) {
        const wasInSnapshot = Object.prototype.hasOwnProperty.call(snapshotBottleUpdatedAt, b.id);
        const snapshotUpdatedAt = wasInSnapshot ? snapshotBottleUpdatedAt[b.id] : undefined;
        const modifiedLocallyDuringSync = !wasInSnapshot || existingLocal.updatedAt !== snapshotUpdatedAt;

        if (modifiedLocallyDuringSync) {
          // 同期中にローカル変更が発生したレコードは、リモートの updatedAt が同値・未来であってもローカル版を保持する
          finalBottleMap.set(b.id, sanitizeDeletedBottle(existingLocal));
          s2ProtectedRemoteMap.set(b.id, sanitizedRemote);
          hasPendingLocalChanges = true;
          continue;
        }
      }

      finalBottleMap.set(b.id, sanitizedRemote);
    }

    // 同期中にローカルで新規作成（または変更）されたがリモート結果に含まれないボトルを保護 (S2)
    if (snapshotBottleUpdatedAt !== undefined) {
      for (const [localId, existingLocal] of existingBottleMap.entries()) {
        if (!finalBottleMap.has(localId)) {
          const wasInSnapshot = Object.prototype.hasOwnProperty.call(snapshotBottleUpdatedAt, localId);
          const snapshotUpdatedAt = wasInSnapshot ? snapshotBottleUpdatedAt[localId] : undefined;
          if (!wasInSnapshot || existingLocal.updatedAt !== snapshotUpdatedAt) {
            finalBottleMap.set(localId, sanitizeDeletedBottle(existingLocal));
            hasPendingLocalChanges = true;
          }
        }
      }
    }

    // 最終的に有効なボトルが参照している写真 ID 集合
    const activeReferencedPhotoIds = new Set<string>();
    for (const fb of finalBottleMap.values()) {
      if (!fb.deleted) {
        for (const pid of fb.photoIds) {
          activeReferencedPhotoIds.add(pid);
        }
      }
    }

    // 2. 孤立・削除済み写真の物理削除 (保護された同期中ローカル変更が参照している写真は削除しない)
    for (const pid of photosToPurge) {
      if (!activeReferencedPhotoIds.has(pid)) {
        await photoStore.delete(pid);
        effectivePhotoIds.delete(pid);
      }
    }

    // 3. 新規ダウンロード・更新写真の保存 (同期中に親ボトルが削除された場合は保存しない)
    for (const p of photosToUpsert) {
      const parentBottle = finalBottleMap.get(p.bottleId);
      if (parentBottle && !parentBottle.deleted && parentBottle.photoIds.includes(p.id)) {
        await photoStore.put(p);
        effectivePhotoIds.add(p.id);
      } else if (effectivePhotoIds.has(p.id)) {
        await photoStore.delete(p.id);
        effectivePhotoIds.delete(p.id);
      }
    }

    // 4. ボトル全件 put (M4: ローカル photos ストアに実体が存在しない参照を除外して双方向整合を保持。updatedAt は維持)
    //    同時に未到着写真参照を meta.pendingRemotePhotos へ原子的に退避・解消する
    const existingPendingRec = await metaStore.get(PENDING_REMOTE_PHOTOS_META_KEY);
    const existingPendingRemotePhotos = normalizePendingRemotePhotosMap(existingPendingRec?.value);
    const nextPendingRemotePhotos: PendingRemotePhotosMap = {};

    for (const fb of finalBottleMap.values()) {
      if (fb.deleted) {
        await bottleStore.put({
          ...fb,
          photoIds: [],
          primaryPhotoId: null,
        });
        continue;
      }

      const cleanedPhotoIds = fb.photoIds.filter((pid) => effectivePhotoIds.has(pid));
      const cleanedPrimary = resolveEffectivePrimaryPhotoId(cleanedPhotoIds, fb.primaryPhotoId);
      if (cleanedPhotoIds.length !== fb.photoIds.length || cleanedPrimary !== fb.primaryPhotoId) {
        await bottleStore.put({
          ...fb,
          photoIds: cleanedPhotoIds,
          primaryPhotoId: cleanedPrimary,
        });
      } else {
        await bottleStore.put(fb);
      }

      const s2Remote = s2ProtectedRemoteMap.get(fb.id);
      if (s2Remote !== undefined) {
        // 同期中にローカル編集されたボトル（S2 保護）については、リモート応答側の未到着参照を維持する
        if (!s2Remote.deleted) {
          const remoteIdSet = new Set(s2Remote.photoIds);
          const prevPending = existingPendingRemotePhotos[fb.id];
          const missingIds: string[] = [];
          const seenMissing = new Set<string>();
          if (prevPending) {
            for (const pid of prevPending.photoIds) {
              if (remoteIdSet.has(pid) && !effectivePhotoIds.has(pid) && !seenMissing.has(pid)) {
                seenMissing.add(pid);
                missingIds.push(pid);
              }
            }
          }
          for (const pid of s2Remote.photoIds) {
            if (!effectivePhotoIds.has(pid) && !seenMissing.has(pid)) {
              seenMissing.add(pid);
              missingIds.push(pid);
            }
          }
          if (missingIds.length > 0) {
            const pendingPrimary =
              s2Remote.primaryPhotoId && missingIds.includes(s2Remote.primaryPhotoId)
                ? s2Remote.primaryPhotoId
                : prevPending?.primaryPhotoId && missingIds.includes(prevPending.primaryPhotoId)
                  ? prevPending.primaryPhotoId
                  : null;
            nextPendingRemotePhotos[fb.id] = {
              photoIds: missingIds,
              primaryPhotoId: pendingPrimary,
            };
          }
        }
        continue;
      }

      const missingPhotoIds: string[] = [];
      const seenMissing = new Set<string>();
      for (const pid of fb.photoIds) {
        if (!effectivePhotoIds.has(pid) && !seenMissing.has(pid)) {
          seenMissing.add(pid);
          missingPhotoIds.push(pid);
        }
      }
      if (missingPhotoIds.length > 0) {
        const pendingPrimary =
          fb.primaryPhotoId && missingPhotoIds.includes(fb.primaryPhotoId)
            ? fb.primaryPhotoId
            : null;
        nextPendingRemotePhotos[fb.id] = {
          photoIds: missingPhotoIds,
          primaryPhotoId: pendingPrimary,
        };
      }
    }

    if (Object.keys(nextPendingRemotePhotos).length === 0) {
      await metaStore.delete(PENDING_REMOTE_PHOTOS_META_KEY);
    } else {
      await metaStore.put({
        key: PENDING_REMOTE_PHOTOS_META_KEY,
        value: nextPendingRemotePhotos,
        updatedAt: syncedAtIso,
      });
    }

    // 5. pendingDeletedPhotos の差分クリア (S2: 同期中に新しく追加された削除予定は残す)
    if (sentPendingDeletedPhotos !== undefined) {
      const sentMap = new Map<string, string>(sentPendingDeletedPhotos.map((item) => [item.id, item.updatedAt]));
      const existingMetaRecord = await metaStore.get('pendingDeletedPhotos');
      const currentPending = Array.isArray(existingMetaRecord?.value)
        ? (existingMetaRecord.value as PhotoSyncMeta[])
        : [];
      const remainingPending = currentPending.filter((item) => {
        const sentAt = sentMap.get(item.id);
        return sentAt === undefined || item.updatedAt > sentAt;
      });
      if (remainingPending.length > 0) {
        hasPendingLocalChanges = true;
      }
      await metaStore.put({
        key: 'pendingDeletedPhotos',
        value: remainingPending,
        updatedAt: syncedAtIso,
      });
    } else {
      await metaStore.put({
        key: 'pendingDeletedPhotos',
        value: [],
        updatedAt: syncedAtIso,
      });
    }

    // 6. lastSyncAt の更新
    await metaStore.put({
      key: 'lastSyncAt',
      value: syncedAtIso,
      updatedAt: syncedAtIso,
    });

    // 7. 一時ダウンロードキャッシュがあれば削除
    await metaStore.delete('syncDownloadCache');

    // 8. 処理済み pendingBackupRestoreAt のクリア (同期中の別復元は消さない)
    if (consumedBackupRestoreAt !== undefined) {
      const restoreRec = await metaStore.get('pendingBackupRestoreAt');
      if (restoreRec?.value === consumedBackupRestoreAt) {
        await metaStore.delete('pendingBackupRestoreAt');
      }
    }
    const remainingRestoreRec = await metaStore.get('pendingBackupRestoreAt');
    if (typeof remainingRestoreRec?.value === 'string' && remainingRestoreRec.value.length > 0) {
      hasPendingLocalChanges = true;
    }

    // 9. syncDirty の更新 (同期中ローカル編集・別復元を保護した場合は true を維持)
    await metaStore.put({
      key: 'syncDirty',
      value: hasPendingLocalChanges,
      updatedAt: syncedAtIso,
    });

    return { hasPendingLocalChanges };
  });
}

/**
 * 未同期の削除予定写真メタデータを取得する
 */
export async function getPendingDeletedPhotos(): Promise<PhotoSyncMeta[]> {
  const meta = await getMeta<PhotoSyncMeta[]>('pendingDeletedPhotos');
  return Array.isArray(meta) ? meta : [];
}

/**
 * 他端末から未到着のため一時除外している写真参照マップを取得する
 */
export async function getPendingRemotePhotos(): Promise<PendingRemotePhotosMap> {
  const meta = await getMeta<unknown>(PENDING_REMOTE_PHOTOS_META_KEY);
  return normalizePendingRemotePhotosMap(meta);
}

/**
 * 同一トランザクション内で、指定ボトル ID 群の未到着写真参照エントリを除去する
 */
export async function removePendingRemotePhotosInTx<
  TxStores extends ArrayLike<StoreNames<SakeCollectionDBSchema>>,
>(
  metaStore: IDBPObjectStore<SakeCollectionDBSchema, TxStores, 'meta', 'readwrite'>,
  bottleIds: readonly string[],
  nowIso: string = new Date().toISOString()
): Promise<void> {
  if (bottleIds.length === 0) {
    return;
  }
  const existingRec = await metaStore.get(PENDING_REMOTE_PHOTOS_META_KEY);
  if (!existingRec) {
    return;
  }
  const nextMap = normalizePendingRemotePhotosMap(existingRec.value);
  let changed = false;
  for (const bottleId of bottleIds) {
    if (Object.prototype.hasOwnProperty.call(nextMap, bottleId)) {
      delete nextMap[bottleId];
      changed = true;
    }
  }
  if (!changed) {
    return;
  }
  if (Object.keys(nextMap).length === 0) {
    await metaStore.delete(PENDING_REMOTE_PHOTOS_META_KEY);
  } else {
    await metaStore.put({
      key: PENDING_REMOTE_PHOTOS_META_KEY,
      value: nextMap,
      updatedAt: nowIso,
    });
  }
}

/**
 * 端末時計がサーバー時刻より遅れている場合のクロックスキュー補正 (M1)
 * 復元済みレコードおよび pendingDeletedPhotos の updatedAt を bumpedIso へ引き上げる
 */
export async function bumpLocalRecordsUpdatedAt(bumpedIso: string): Promise<void> {
  return runReadWriteTx(['bottles', 'photos', 'meta'], async (tx) => {
    const bottleStore = tx.objectStore('bottles');
    const photoStore = tx.objectStore('photos');
    const metaStore = tx.objectStore('meta');

    const bottles = await bottleStore.getAll();
    for (const b of bottles) {
      if (b.updatedAt < bumpedIso) {
        await bottleStore.put({ ...b, updatedAt: bumpedIso });
      }
    }

    const photos = await photoStore.getAll();
    for (const p of photos) {
      if (p.updatedAt < bumpedIso) {
        await photoStore.put({ ...p, updatedAt: bumpedIso });
      }
    }

    const pendingRec = await metaStore.get('pendingDeletedPhotos');
    if (Array.isArray(pendingRec?.value)) {
      const updatedPending = (pendingRec.value as PhotoSyncMeta[]).map((pm) =>
        pm.updatedAt < bumpedIso ? { ...pm, updatedAt: bumpedIso } : pm
      );
      await metaStore.put({
        key: 'pendingDeletedPhotos',
        value: updatedPending,
        updatedAt: bumpedIso,
      });
    }

    await metaStore.put({
      key: 'pendingBackupRestoreAt',
      value: bumpedIso,
      updatedAt: bumpedIso,
    });
  });
}

// ==========================================
// 同期設定・キャッシュ操作 (Sync Config & Cache)
// ==========================================

/**
 * 端末内の同期接続設定を取得する
 */
export async function getSyncConfig(): Promise<SyncConnectionConfig | null> {
  const meta = await getMeta<SyncConnectionConfig>('syncConfig');
  return meta ?? null;
}

/**
 * 端末内の同期接続設定を保存する
 */
export async function saveSyncConfig(config: SyncConnectionConfig): Promise<void> {
  await setMeta<SyncConnectionConfig>('syncConfig', config, config.updatedAt);
}

/**
 * 同一トランザクション内で未送信変更フラグ (syncDirty) を true に記録する
 */
export async function markSyncDirtyInTx<
  TxStores extends ArrayLike<StoreNames<SakeCollectionDBSchema>>,
>(
  metaStore: IDBPObjectStore<SakeCollectionDBSchema, TxStores, 'meta', 'readwrite'>,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  await metaStore.put({
    key: 'syncDirty',
    value: true,
    updatedAt: nowIso,
  });
}

/**
 * 端末ローカルの syncDirty フラグ値を取得する
 */
export async function getSyncDirtyFlag(): Promise<boolean> {
  const value = await getMeta<boolean>('syncDirty');
  return value === true;
}

/**
 * 未同期のローカル変更が存在するかを判定する (後方互換フォールバック付き)
 */
export async function hasUnsyncedLocalChanges(): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction('meta', 'readonly');
  const metaStore = tx.objectStore('meta');
  const [syncDirtyRec, pendingDeletedRec, pendingRestoreRec] = await Promise.all([
    metaStore.get('syncDirty'),
    metaStore.get('pendingDeletedPhotos'),
    metaStore.get('pendingBackupRestoreAt'),
  ]);
  await tx.done;

  if (syncDirtyRec?.value === true) {
    return true;
  }
  if (Array.isArray(pendingDeletedRec?.value) && pendingDeletedRec.value.length > 0) {
    return true;
  }
  if (typeof pendingRestoreRec?.value === 'string' && pendingRestoreRec.value.length > 0) {
    return true;
  }
  return false;
}

/**
 * 最終同期日時を取得する (ISO 8601 UTC または null)
 */
export async function getLastSyncAt(): Promise<string | null> {
  const meta = await getMeta<string>('lastSyncAt');
  return typeof meta === 'string' && meta.length > 0 ? meta : null;
}

/**
 * 写真レコードの driveFileId を更新する
 */
export async function updatePhotoDriveFileId(
  photoId: string,
  driveFileId: string,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  return runReadWriteTx(['photos'], async (tx) => {
    const store = tx.objectStore('photos');
    const existing = await store.get(photoId);
    if (existing) {
      await store.put({
        ...existing,
        driveFileId,
        updatedAt: nowIso,
      });
    }
  });
}

/**
 * 一時ダウンロードキャッシュの写真一覧を取得する
 */
export async function getSyncDownloadCache(): Promise<PhotoRecord[]> {
  const meta = await getMeta<PhotoRecord[]>('syncDownloadCache');
  return Array.isArray(meta) ? meta : [];
}

/**
 * 一時ダウンロードキャッシュに写真を追加・保存する (レジューム用)
 */
export async function saveSyncDownloadCache(
  photos: PhotoRecord[],
  nowIso: string = new Date().toISOString()
): Promise<void> {
  return runReadWriteTx(['meta'], async (tx) => {
    const metaStore = tx.objectStore('meta');
    const existingRec = await metaStore.get('syncDownloadCache');
    const existingList = Array.isArray(existingRec?.value)
      ? (existingRec.value as PhotoRecord[])
      : [];

    const map = new Map<string, PhotoRecord>(existingList.map((p) => [p.id, p]));
    for (const p of photos) {
      map.set(p.id, p);
    }

    await metaStore.put({
      key: 'syncDownloadCache',
      value: Array.from(map.values()),
      updatedAt: nowIso,
    });
  });
}

/**
 * 一時ダウンロードキャッシュを完全上書き・保存する（無効なキャッシュの破棄用）
 */
export async function setSyncDownloadCache(
  photos: PhotoRecord[],
  nowIso: string = new Date().toISOString()
): Promise<void> {
  const db = await getDb();
  if (photos.length === 0) {
    await db.delete('meta', 'syncDownloadCache');
  } else {
    await db.put('meta', {
      key: 'syncDownloadCache',
      value: photos,
      updatedAt: nowIso,
    });
  }
}

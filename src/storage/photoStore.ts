import { IDBPObjectStore } from 'idb';
import { PhotoRecord, PhotoSyncMeta } from '../types/sake';
import { LocalPhotoSyncEntry, toPhotoSyncMeta } from '../domain/syncMerge';
import { getDb, SakeCollectionDBSchema } from './dbConnection';
import { markSyncDirtyInTx } from './syncStorage';

export type TxStoreNames = ('bottles' | 'photos' | 'meta')[];
export type PhotoStoreReadWrite = IDBPObjectStore<
  SakeCollectionDBSchema,
  TxStoreNames,
  'photos',
  'readwrite'
>;
export type MetaStoreReadWrite = IDBPObjectStore<
  SakeCollectionDBSchema,
  TxStoreNames,
  'meta',
  'readwrite'
>;

// ==========================================
// 写真操作 (Photos CRUD)
// ==========================================

/**
 * 全写真を取得する（既定では論理削除済みを除外）
 */
export async function getAllPhotos(includeDeleted: boolean = false): Promise<PhotoRecord[]> {
  const db = await getDb();
  const all = await db.getAll('photos');
  if (includeDeleted) {
    return all;
  }
  return all.filter((p) => !p.deleted);
}

/**
 * 全写真の同期用メタデータとローカル画像有無をカーソル逐次走査で取得する
 * （全件分の dataUrl を同時にヒープへ保持しない省メモリ取得）
 */
export async function getAllPhotoSyncEntries(
  includeDeleted: boolean = false
): Promise<LocalPhotoSyncEntry[]> {
  const db = await getDb();
  const tx = db.transaction('photos', 'readonly');
  const store = tx.objectStore('photos');
  const entries: LocalPhotoSyncEntry[] = [];

  let cursor = await store.openCursor();
  while (cursor) {
    const record = cursor.value;
    if (includeDeleted || !record.deleted) {
      const hasLocalData = typeof record.dataUrl === 'string' && record.dataUrl.length > 0;
      entries.push({
        ...toPhotoSyncMeta(record),
        hasLocalData,
      });
    }
    cursor = await cursor.continue();
  }

  await tx.done;
  return entries;
}

/**
 * ID で単一写真を取得する
 */
export async function getPhoto(id: string): Promise<PhotoRecord | undefined> {
  const db = await getDb();
  return db.get('photos', id);
}

/**
 * 特定のボトルに紐づく写真一覧を取得する
 */
export async function getPhotosByBottleId(
  bottleId: string,
  includeDeleted: boolean = false
): Promise<PhotoRecord[]> {
  const db = await getDb();
  const photos = await db.getAllFromIndex('photos', 'by_bottleId', bottleId);
  if (includeDeleted) {
    return photos;
  }
  return photos.filter((p) => !p.deleted);
}

/**
 * 指定された写真 ID 群のみを単一 readonly トランザクションで取得する（重複排除・指定順維持）
 */
export async function getPhotosByIds(
  photoIds: readonly string[],
  includeDeleted: boolean = false
): Promise<PhotoRecord[]> {
  const uniqueIds = Array.from(new Set(photoIds));
  if (uniqueIds.length === 0) {
    return [];
  }

  const db = await getDb();
  const tx = db.transaction('photos', 'readonly');
  const store = tx.objectStore('photos');
  const records = await Promise.all(uniqueIds.map((id) => store.get(id)));
  await tx.done;

  const result: PhotoRecord[] = [];
  for (const record of records) {
    if (!record) continue;
    if (!includeDeleted && record.deleted) continue;
    result.push(record);
  }
  return result;
}

/**
 * photos ストアのレコード件数を取得する（バイナリ dataUrl を読まずにカウント）
 */
export async function countPhotos(): Promise<number> {
  const db = await getDb();
  return db.count('photos');
}

/**
 * 写真を保存する
 */
export async function savePhoto(photo: PhotoRecord): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['photos', 'meta'], 'readwrite');
  await tx.objectStore('photos').put(photo);
  await markSyncDirtyInTx(tx.objectStore('meta'), photo.updatedAt);
  await tx.done;
}

/**
 * 複数写真を一括保存する
 */
export async function savePhotos(photos: PhotoRecord[]): Promise<void> {
  if (photos.length === 0) {
    return;
  }
  const db = await getDb();
  const tx = db.transaction(['photos', 'meta'], 'readwrite');
  const photoStore = tx.objectStore('photos');
  for (const photo of photos) {
    await photoStore.put(photo);
  }
  await markSyncDirtyInTx(tx.objectStore('meta'));
  await tx.done;
}

// ==========================================
// トランザクション内 写真共通ヘルパー
// ==========================================

/**
 * Drive 同期済みだった削除写真のメタデータを pendingDeletedPhotos に追記する（重複 ID は上書き更新）
 */
export async function appendPendingDeletedPhotosInTx(
  metaStore: MetaStoreReadWrite,
  removedSyncedMetas: readonly PhotoSyncMeta[],
  nowIso: string
): Promise<void> {
  if (removedSyncedMetas.length === 0) {
    return;
  }

  const existingMetaRecord = await metaStore.get('pendingDeletedPhotos');
  const currentPending = Array.isArray(existingMetaRecord?.value)
    ? (existingMetaRecord.value as PhotoSyncMeta[])
    : [];

  const pendingMap = new Map<string, PhotoSyncMeta>(currentPending.map((m) => [m.id, m]));
  for (const m of removedSyncedMetas) {
    pendingMap.set(m.id, m);
  }

  await metaStore.put({
    key: 'pendingDeletedPhotos',
    value: Array.from(pendingMap.values()),
    updatedAt: nowIso,
  });
}

/**
 * 指定写真群を photos ストアから物理削除し、Drive 同期済みだったものを pendingDeletedPhotos に退避する
 */
export async function deletePhotosAndQueueSyncInTx(
  photoStore: PhotoStoreReadWrite,
  metaStore: MetaStoreReadWrite,
  photosToDelete: readonly PhotoRecord[],
  nowIso: string
): Promise<void> {
  if (photosToDelete.length === 0) {
    return;
  }

  const removedSyncedMetas: PhotoSyncMeta[] = [];
  for (const p of photosToDelete) {
    if (p.driveFileId !== null) {
      const meta = toPhotoSyncMeta(p);
      removedSyncedMetas.push({
        ...meta,
        deleted: true,
        updatedAt: nowIso,
      });
    }
    // ローカル photos ストアからは即座に物理削除
    await photoStore.delete(p.id);
  }

  await appendPendingDeletedPhotosInTx(metaStore, removedSyncedMetas, nowIso);
}

/**
 * 指定ボトル ID 群に紐づく全写真を photos ストアから物理削除し、同期済み写真を退避する
 */
export async function purgeBottlePhotosInTx(
  photoStore: PhotoStoreReadWrite,
  metaStore: MetaStoreReadWrite,
  bottleIds: readonly string[],
  nowIso: string
): Promise<void> {
  const photosToDelete: PhotoRecord[] = [];
  for (const bottleId of bottleIds) {
    const relatedPhotos = await photoStore.index('by_bottleId').getAll(bottleId);
    photosToDelete.push(...relatedPhotos);
  }
  await deletePhotosAndQueueSyncInTx(photoStore, metaStore, photosToDelete, nowIso);
}

/**
 * クローン元の写真レコードから新しい PhotoRecord（新UUID・driveFileId: null）を生成する
 */
export function buildClonedPhotoRecord(params: {
  sourcePhoto: PhotoRecord;
  newPhotoId: string;
  bottleId: string;
  nowIso: string;
}): PhotoRecord {
  const { sourcePhoto, newPhotoId, bottleId, nowIso } = params;
  return {
    id: newPhotoId,
    bottleId,
    mimeType: sourcePhoto.mimeType,
    dataUrl: sourcePhoto.dataUrl,
    width: sourcePhoto.width,
    height: sourcePhoto.height,
    byteSize: sourcePhoto.byteSize,
    contentHash: sourcePhoto.contentHash,
    driveFileId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deleted: false,
  };
}

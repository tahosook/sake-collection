import { BottleRecord, PhotoRecord, PhotoSyncMeta } from '../types/sake';
import { SAMPLE_BOTTLE_ID_SET } from '../data/sampleMeta';
import { isSakeCategory, sanitizeCategoryAttributes } from './categories';
import { isValidCalendarDate } from './validation';

/**
 * 削除済みボトルのトームストーンを正規化する純粋関数
 * deleted === true の場合、updatedAt を書き換えずに photoIds: [] と primaryPhotoId: null にする。
 * deleted === false の場合はそのまま返す。
 */
export function sanitizeDeletedBottle(bottle: BottleRecord): BottleRecord {
  if (bottle.deleted) {
    if (bottle.photoIds.length === 0 && bottle.primaryPhotoId === null) {
      return bottle;
    }
    return {
      ...bottle,
      photoIds: [],
      primaryPhotoId: null,
    };
  }
  return bottle;
}

function cleanOptionalCalendarDate(val: unknown): string | null {
  return typeof val === 'string' && isValidCalendarDate(val) ? val : null;
}

/**
 * 論理削除済みトームストーン (deleted === true) が過去に混入した任意項目の不正値を持つ場合の限定修復ヘルパー
 * - 骨格項目 (id / name / category / status / createdAt / updatedAt / deleted) は一切変更しない
 * - photoIds / primaryPhotoId を削除済み契約へ正規化し、不正な任意日付を null 化・不正属性を除去する
 */
export function sanitizeCorruptedDeletedBottleForSync(bottle: BottleRecord): BottleRecord {
  if (!bottle.deleted) {
    return bottle;
  }

  const cleanOpenedDate =
    bottle.status === 'unopened' ? null : cleanOptionalCalendarDate(bottle.openedDate);
  const cleanFinishedDate =
    bottle.status === 'finished' ? cleanOptionalCalendarDate(bottle.finishedDate) : null;
  const cleanDisposedDate =
    bottle.status === 'disposed' ? cleanOptionalCalendarDate(bottle.disposedDate) : null;

  const cleanAttributes =
    isSakeCategory(bottle.category) &&
    typeof bottle.categoryAttributes === 'object' &&
    bottle.categoryAttributes !== null &&
    !Array.isArray(bottle.categoryAttributes)
      ? sanitizeCategoryAttributes(
          bottle.category,
          bottle.categoryAttributes as Record<string, unknown>
        )
      : bottle.categoryAttributes;

  const cleanPurchaseInfo =
    typeof bottle.purchaseInfo === 'object' &&
    bottle.purchaseInfo !== null &&
    !Array.isArray(bottle.purchaseInfo)
      ? {
          ...bottle.purchaseInfo,
          purchaseDate: cleanOptionalCalendarDate(bottle.purchaseInfo.purchaseDate),
        }
      : bottle.purchaseInfo;

  const cleanReferencePrice =
    bottle.referencePrice !== null &&
    typeof bottle.referencePrice === 'object' &&
    !Array.isArray(bottle.referencePrice)
      ? {
          ...bottle.referencePrice,
          fetchedDate: cleanOptionalCalendarDate(bottle.referencePrice.fetchedDate),
        }
      : bottle.referencePrice;

  return {
    ...bottle,
    openedDate: cleanOpenedDate,
    finishedDate: cleanFinishedDate,
    disposedDate: cleanDisposedDate,
    categoryAttributes: cleanAttributes,
    purchaseInfo: cleanPurchaseInfo,
    referencePrice: cleanReferencePrice,
    photoIds: [],
    primaryPhotoId: null,
  } as BottleRecord;
}

/**
 * 2つの同一 ID を持つ BottleRecord を LWW (Last-Write-Wins: 最終更新日時優先) でマージする純粋関数
 *
 * ルール:
 * 1. updatedAt (ISO 8601 UTC) を比較し、新しい方を採用する。
 * 2. updatedAt が完全に一致する場合の決定的タイブレーク:
 *    - deleted === true を優先（一方が削除されていれば削除を採用）。
 *    - deleted も一致する場合はリモート（サーバー側）レコードを維持する。
 * 3. マージ結果が deleted === true の場合、updatedAt は維持したまま photoIds: [], primaryPhotoId: null に正規化する。
 */
export function mergeBottleRecords(local: BottleRecord, remote: BottleRecord): BottleRecord {
  if (local.id !== remote.id) {
    throw new Error(`ID が一致しないボトルはマージできません (local: ${local.id}, remote: ${remote.id})`);
  }

  let winner: BottleRecord;
  if (local.updatedAt > remote.updatedAt) {
    winner = local;
  } else if (remote.updatedAt > local.updatedAt) {
    winner = remote;
  } else if (local.deleted && !remote.deleted) {
    winner = local;
  } else if (remote.deleted && !local.deleted) {
    winner = remote;
  } else {
    winner = remote;
  }

  return sanitizeDeletedBottle(winner);
}

export interface MergeBottleCollectionsOptions {
  localBottles: BottleRecord[];
  remoteBottles: BottleRecord[];
  /** 空・初期状態の端末からの同期保護フラグ */
  isInitialEmptyClient?: boolean;
}

/**
 * ローカルとリモートの全ボトルコレクションをマージする純粋関数
 *
 * 要件:
 * - isInitialEmptyClient === true（ローカルが0件）の場合、リモートの既存データを消さずそのまま採用する。
 * - 両方に存在するボトルは LWW でマージ。
 * - 片方にしか存在しないボトルはそのまま維持。
 * - deleted === true のボトルはいずれも photoIds: [], primaryPhotoId: null に正規化。
 * - 結果は id 昇順で安定ソートして返す。
 */
export function mergeBottleCollections(options: MergeBottleCollectionsOptions): BottleRecord[] {
  const { localBottles, remoteBottles, isInitialEmptyClient = false } = options;

  if (isInitialEmptyClient || localBottles.length === 0) {
    // 空端末保護: リモートのデータをそのまま全件復元（削除済みボトルは正規化）
    return remoteBottles.map(sanitizeDeletedBottle).sort((a, b) => a.id.localeCompare(b.id));
  }

  const remoteMap = new Map<string, BottleRecord>(remoteBottles.map((b) => [b.id, b]));
  const mergedMap = new Map<string, BottleRecord>();

  for (const local of localBottles) {
    const remote = remoteMap.get(local.id);
    if (remote) {
      mergedMap.set(local.id, mergeBottleRecords(local, remote));
    } else {
      mergedMap.set(local.id, sanitizeDeletedBottle(local));
    }
  }

  for (const remote of remoteBottles) {
    if (!mergedMap.has(remote.id)) {
      mergedMap.set(remote.id, sanitizeDeletedBottle(remote));
    }
  }

  return Array.from(mergedMap.values()).sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * 2つの同一 ID を持つ PhotoSyncMeta を LWW でマージする純粋関数
 */
export function mergePhotoSyncMetas(local: PhotoSyncMeta, remote: PhotoSyncMeta): PhotoSyncMeta {
  if (local.id !== remote.id) {
    throw new Error(`ID が一致しない写真はマージできません (local: ${local.id}, remote: ${remote.id})`);
  }

  // driveFileId の引き継ぎ（両方にある場合はリモート優先、リモートが null ならローカルを維持）
  const resolvedDriveFileId = remote.driveFileId ?? local.driveFileId ?? null;

  let winningMeta: PhotoSyncMeta;
  if (local.updatedAt > remote.updatedAt) {
    winningMeta = local;
  } else if (remote.updatedAt > local.updatedAt) {
    winningMeta = remote;
  } else {
    // 同一日時: deleted === true 優先、さらに同一ならリモート優先
    if (local.deleted && !remote.deleted) {
      winningMeta = local;
    } else {
      winningMeta = remote;
    }
  }

  return {
    ...winningMeta,
    driveFileId: resolvedDriveFileId,
  };
}

/**
 * dataUrl 本体を保持せずローカル存在フラグのみ持つ同期用写真メタエントリ
 */
export interface LocalPhotoSyncEntry extends PhotoSyncMeta {
  hasLocalData: boolean;
}

/**
 * PhotoRecord から画像本体 (dataUrl) を除いた PhotoSyncMeta を生成するヘルパー関数
 */
export function toPhotoSyncMeta(photo: PhotoRecord | PhotoSyncMeta): PhotoSyncMeta {
  return {
    id: photo.id,
    bottleId: photo.bottleId,
    mimeType: photo.mimeType,
    width: photo.width,
    height: photo.height,
    byteSize: photo.byteSize,
    contentHash: photo.contentHash,
    driveFileId: photo.driveFileId,
    createdAt: photo.createdAt,
    updatedAt: photo.updatedAt,
    deleted: photo.deleted,
  };
}

function hasLocalPhotoData(photo: PhotoRecord | LocalPhotoSyncEntry | undefined): boolean {
  if (!photo) {
    return false;
  }
  if ('hasLocalData' in photo) {
    return photo.hasLocalData;
  }
  return Boolean(photo.dataUrl && photo.dataUrl.length > 0);
}

export interface ReconcilePhotosOptions {
  /** マージ済みの全ボトルレコード */
  mergedBottles: BottleRecord[];
  /** ローカルに現在保持されている写真（dataUrl を含む PhotoRecord または軽量エントリ） */
  localPhotos: Array<PhotoRecord | LocalPhotoSyncEntry>;
  /** リモート（サーバー）から受信した写真メタデータ */
  remotePhotoMetas: PhotoSyncMeta[];
  /** ローカルでボトルの photoIds から外され、未同期で削除予定の写真メタデータ */
  pendingDeletedPhotos?: PhotoSyncMeta[];
}

export interface ReconcilePhotosResult {
  /** 正規化された全写真メタデータ（サーバー・クライアント共通の正） */
  reconciledPhotoMetas: PhotoSyncMeta[];
  /** Drive への新規アップロードが必要なローカル写真 ID リスト */
  photosToUpload: string[];
  /** Drive からのダウンロードが必要な写真 ID リスト */
  photosToDownload: string[];
  /** 有効だがローカルに画像がなく、リモートにも driveFileId が未確定のため取得できない写真 ID リスト (M4) */
  missingRemotePhotoIds: string[];
  /** contentHash 重複排除により driveFileId が解決された写真マッピング (photoId -> driveFileId) */
  deduplicatedDriveFileIds: Record<string, string>;
  /** ローカル IndexedDB photos ストアから物理削除すべき写真 ID リスト (孤立・不要データ) */
  photosToPurgeFromLocal: string[];
  /** ローカル IndexedDB photos ストアに残すべき有効な写真 ID リスト */
  localPhotoIdsToKeep: string[];
}

/**
 * 親ボトルの photoIds に基づいて写真の整合性を正規化し、
 * アップロード要否・不足ダウンロード対象・contentHash 重複排除・ローカル物理削除対象を算出する純粋関数
 *
 * 設計条件（docs/archive/step3-4-design.md §3(2), §3(3)）:
 * 1. 写真メタデータの LWW マージ。
 * 2. 親ボトルの photoIds による正規化ルール:
 *    - ボトル b が存在し、b.photoIds.includes(photo.id) のとき: photo.deleted = b.deleted。
 *    - ボトル b が存在しない、または b.photoIds に photo.id が含まれないとき: photo.deleted = true。
 * 3. contentHash による Drive 側重複排除:
 *    - 同一 contentHash を持つ既存の有効な driveFileId があれば再利用し、新規 Drive アップロードをスキップ。
 * 4. ダウンロード対象:
 *    - 有効（deleted === false）かつローカルに dataUrl がなく、driveFileId があるもの。
 * 5. アップロード対象:
 *    - 有効（deleted === false）かつローカルに dataUrl があり、driveFileId が未取得かつ重複排除不可なもの。
 * 6. ローカル物理削除対象:
 *    - ローカルに存在する写真のうち、正規化後に deleted === true（外された写真、または削除済みボトルに属する写真）となったもの。
 *    - これにより、ローカル IndexedDB は常に parentBottle.photoIds.includes(photo.id) を満たし、
 *      バックアップ JSON の双方向整合性（validateBackupData）を完全に保つ。
 */
export function reconcilePhotosWithBottles(options: ReconcilePhotosOptions): ReconcilePhotosResult {
  const {
    mergedBottles,
    localPhotos,
    remotePhotoMetas,
    pendingDeletedPhotos = [],
  } = options;

  const bottleMap = new Map<string, BottleRecord>(mergedBottles.map((b) => [b.id, b]));
  const localPhotoMap = new Map<string, PhotoRecord | LocalPhotoSyncEntry>(
    localPhotos.map((p) => [p.id, p])
  );

  // 1. ローカル側メタデータ候補の作成（localPhotos + pendingDeletedPhotos）
  const localMetaMap = new Map<string, PhotoSyncMeta>();
  for (const lp of localPhotos) {
    const meta = toPhotoSyncMeta(lp);
    localMetaMap.set(meta.id, meta);
  }
  for (const pd of pendingDeletedPhotos) {
    const existing = localMetaMap.get(pd.id);
    if (!existing || pd.updatedAt >= existing.updatedAt) {
      localMetaMap.set(pd.id, pd);
    }
  }

  // 2. リモートメタデータとの LWW マージ
  const allPhotoIds = new Set<string>([
    ...localMetaMap.keys(),
    ...remotePhotoMetas.map((p) => p.id),
  ]);

  const remoteMetaMap = new Map<string, PhotoSyncMeta>(remotePhotoMetas.map((p) => [p.id, p]));
  const rawMergedMetas: PhotoSyncMeta[] = [];

  for (const id of allPhotoIds) {
    const lMeta = localMetaMap.get(id);
    const rMeta = remoteMetaMap.get(id);

    if (lMeta && rMeta) {
      rawMergedMetas.push(mergePhotoSyncMetas(lMeta, rMeta));
    } else if (lMeta) {
      rawMergedMetas.push(lMeta);
    } else if (rMeta) {
      rawMergedMetas.push(rMeta);
    }
  }

  // 3. 既存の有効な写真から contentHash -> driveFileId マッピングを構築（重複排除用）
  // 再利用候補は「deleted === false かつ親ボトルの photoIds に属する写真」のみに限定する。
  // 削除済み写真や親ボトルの photoIds から外された写真の driveFileId（Drive 側でゴミ箱に移動されるもの）を引き継がない。
  const isPhotoActiveAndBelongsToParent = (
    photoId: string,
    bottleId: string,
    isDeleted: boolean
  ): boolean => {
    if (isDeleted) {
      return false;
    }
    const parentBottle = bottleMap.get(bottleId);
    if (!parentBottle || parentBottle.deleted) {
      return false;
    }
    return parentBottle.photoIds.includes(photoId);
  };

  const knownHashToDriveId = new Map<string, string>();
  const registerKnownHash = (
    photoId: string,
    bottleId: string,
    isDeleted: boolean,
    contentHash: string,
    driveFileId: string | null
  ): void => {
    if (
      driveFileId &&
      contentHash &&
      !knownHashToDriveId.has(contentHash) &&
      isPhotoActiveAndBelongsToParent(photoId, bottleId, isDeleted)
    ) {
      knownHashToDriveId.set(contentHash, driveFileId);
    }
  };

  // リモート優先の原則に従い、リモート由来の driveFileId を先に登録し、未登録のハッシュのみローカルで補完する
  for (const meta of rawMergedMetas) {
    if (remoteMetaMap.get(meta.id)?.driveFileId) {
      registerKnownHash(meta.id, meta.bottleId, meta.deleted, meta.contentHash, meta.driveFileId);
    }
  }
  for (const meta of rawMergedMetas) {
    registerKnownHash(meta.id, meta.bottleId, meta.deleted, meta.contentHash, meta.driveFileId);
  }
  for (const lp of localPhotos) {
    registerKnownHash(lp.id, lp.bottleId, lp.deleted, lp.contentHash, lp.driveFileId);
  }

  // 4. 親ボトル photoIds による正規化と重複排除適用
  const reconciledPhotoMetas: PhotoSyncMeta[] = [];
  const deduplicatedDriveFileIds: Record<string, string> = {};

  for (const meta of rawMergedMetas) {
    const parentBottle = bottleMap.get(meta.bottleId);
    let isDeleted: boolean;

    if (parentBottle && parentBottle.photoIds.includes(meta.id)) {
      // ケースA: 有効な親ボトルの photoIds に属している
      isDeleted = parentBottle.deleted;
    } else {
      // ケースB: 親ボトルが存在しない、または photoIds から外された
      isDeleted = true;
    }

    let effectiveDriveFileId = meta.driveFileId;
    if (!effectiveDriveFileId && !isDeleted && knownHashToDriveId.has(meta.contentHash)) {
      effectiveDriveFileId = knownHashToDriveId.get(meta.contentHash)!;
      deduplicatedDriveFileIds[meta.id] = effectiveDriveFileId;
    }

    reconciledPhotoMetas.push({
      ...meta,
      driveFileId: effectiveDriveFileId,
      deleted: isDeleted,
    });
  }

  reconciledPhotoMetas.sort((a, b) => a.id.localeCompare(b.id));

  // 5. アップロード・ダウンロード・欠損・ローカル保持/削除の振り分け
  const photosToUpload: string[] = [];
  const photosToDownload: string[] = [];
  const missingRemotePhotoIds: string[] = [];
  const photosToPurgeFromLocal: string[] = [];
  const localPhotoIdsToKeep: string[] = [];

  for (const meta of reconciledPhotoMetas) {
    const localPhoto = localPhotoMap.get(meta.id);
    const hasLocalData = hasLocalPhotoData(localPhoto);

    if (!meta.deleted) {
      // 有効な写真
      if (hasLocalData) {
        localPhotoIdsToKeep.push(meta.id);
        // ローカルにあって driveFileId がまだない（かつ重複排除もできなかった）ものはアップロード対象
        if (!meta.driveFileId) {
          photosToUpload.push(meta.id);
        }
      } else {
        // ローカルにない場合
        if (meta.driveFileId) {
          // Drive からダウンロード対象
          photosToDownload.push(meta.id);
        } else {
          // 他端末からのアップロード未完了等により driveFileId が未確定 (M4)
          missingRemotePhotoIds.push(meta.id);
        }
      }
    } else {
      // 削除済み写真
      if (hasLocalData) {
        // ローカルに残っている場合は物理削除対象
        photosToPurgeFromLocal.push(meta.id);
      }
    }
  }

  // ローカルに存在するが reconciledPhotoMetas に一切含まれなかった孤立写真も物理削除対象
  const reconciledIdSet = new Set(reconciledPhotoMetas.map((p) => p.id));
  for (const lp of localPhotos) {
    if (!reconciledIdSet.has(lp.id) && !photosToPurgeFromLocal.includes(lp.id)) {
      photosToPurgeFromLocal.push(lp.id);
    }
  }

  return {
    reconciledPhotoMetas,
    photosToUpload: photosToUpload.sort(),
    photosToDownload: photosToDownload.sort(),
    missingRemotePhotoIds: missingRemotePhotoIds.sort(),
    deduplicatedDriveFileIds,
    photosToPurgeFromLocal: photosToPurgeFromLocal.sort(),
    localPhotoIdsToKeep: localPhotoIdsToKeep.sort(),
  };
}

/**
 * ボトル配列の中に受入確認用サンプルデータが含まれているかを判定する純粋関数
 *
 * 要件（docs/archive/step3-4-design.md §3(3)3）:
 * - 本番 Sheet / Drive へのサンプルデータ混入を防止するため、
 *   SAMPLE_BOTTLES に含まれる固定 UUID が1件でもあれば true を返す。
 */
export function hasSampleDataRecords(bottles: BottleRecord[]): boolean {
  return bottles.some((b) => SAMPLE_BOTTLE_ID_SET.has(b.id));
}

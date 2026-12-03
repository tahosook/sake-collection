/**
 * IndexedDB ストレージ層の公開ファサード（エントリポイント）
 *
 * 実体は責務別の 5 モジュールに分割されている:
 * - dbConnection.ts: スキーマ・接続管理・Meta KV・トランザクション中止
 * - photoStore.ts: 写真 CRUD・ID 指定/件数取得・トランザクション共通ヘルパー
 * - bottleStore.ts: ボトル CRUD・一括開封・本数調整・写真付き保存/一括保存
 * - syncStorage.ts: 同期コミット・クロックスキュー補正・同期設定/キャッシュ
 * - backupStorage.ts: バックアップ書き出し/復元・サンプル投入・全クリア
 */

export {
  getDb,
  closeDb,
  abortTransactionSafely,
  getMeta,
  setMeta,
} from './dbConnection';
export type { MetaRecord, SakeCollectionDBSchema } from './dbConnection';

export {
  getAllPhotos,
  getAllPhotoSyncEntries,
  getPhoto,
  getPhotosByBottleId,
  getPhotosByIds,
  countPhotos,
  savePhoto,
  savePhotos,
  appendPendingDeletedPhotosInTx,
  purgeBottlePhotosInTx,
  buildClonedPhotoRecord,
} from './photoStore';

export {
  getAllBottles,
  getBottle,
  saveBottle,
  saveBottles,
  bulkOpenBottlesInDb,
  applyBottleCountAdjustmentInDb,
  deleteBottle,
  saveBottleWithPhotos,
  saveBottlesBatchWithPhotos,
} from './bottleStore';
export type {
  ApplyBottleCountAdjustmentResult,
  PhotoCloneInstruction,
} from './bottleStore';

export {
  commitSyncResultToDb,
  getPendingDeletedPhotos,
  getPendingRemotePhotos,
  bumpLocalRecordsUpdatedAt,
  getSyncConfig,
  saveSyncConfig,
  markSyncDirtyInTx,
  getSyncDirtyFlag,
  hasUnsyncedLocalChanges,
  getLastSyncAt,
  updatePhotoDriveFileId,
  getSyncDownloadCache,
  saveSyncDownloadCache,
  setSyncDownloadCache,
} from './syncStorage';
export type {
  CommitSyncResultInput,
  CommitSyncResultOutput,
  PendingRemoteBottlePhotos,
  PendingRemotePhotosMap,
} from './syncStorage';

export {
  exportBackupData,
  exportBackupBlob,
  importBackupData,
  loadSampleData,
  clearDatabase,
} from './backupStorage';
export type { ExportBackupBlobResult, ImportBackupResult } from './backupStorage';

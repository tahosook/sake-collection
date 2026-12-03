import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { BottleRecord, PhotoRecord, BottleStatus, BackupData } from '../types/sake';
import {
  getAllBottles,
  getBottle,
  getPhotosByIds,
  getPendingRemotePhotos,
  countPhotos,
  saveBottle,
  saveBottleWithPhotos,
  saveBottlesBatchWithPhotos,
  PhotoCloneInstruction,
  bulkOpenBottlesInDb,
  applyBottleCountAdjustmentInDb,
  ApplyBottleCountAdjustmentResult,
  deleteBottle as dbDeleteBottle,
  exportBackupData,
  exportBackupBlob as dbExportBackupBlob,
  ExportBackupBlobResult,
  importBackupData,
  loadSampleData,
  clearDatabase,
  ImportBackupResult,
} from './db';
import { collectListPrimaryPhotoIds } from '../domain/photoUtils';
import { transitionBottleStatus } from '../domain/bottleUtils';
import { BulkOpenResult } from '../domain/bulkOpen';
import { CountAdjustmentRequest } from '../domain/bottleCountAdjustment';

export interface RefreshCollectionOptions {
  /** 一覧代表写真をキャッシュ無視で再取得するか（写真変更操作時は true、属性・状態変更のみ時は false） */
  reloadPhotos?: boolean;
}

export interface UseCollectionReturn {
  /** 有効なボトル一覧（未削除） */
  bottles: BottleRecord[];
  /** 全ボトル（論理削除済みを含む） */
  allBottles: BottleRecord[];
  /** 一覧表示用の代表写真マップ（ID -> PhotoRecord） */
  primaryPhotoMap: ReadonlyMap<string, PhotoRecord>;
  /** ボトル ID ごとの他端末アップロード未完了写真枚数 */
  pendingRemotePhotoCountMap: ReadonlyMap<string, number>;
  /** 端末内に保存されている総写真枚数 */
  photoCount: number;
  /** 初回読み込み中フラグ（再取得時は true に戻さず画面をアンマウントしない） */
  isLoading: boolean;
  /** バックグラウンド再取得中フラグ */
  isRefreshing: boolean;
  /** エラーメッセージ */
  error: string | null;

  /** データを再取得してローカル状態を更新 */
  refresh: (options?: RefreshCollectionOptions) => Promise<void>;

  /** ボトルを更新して永続化 */
  updateBottle: (bottle: BottleRecord) => Promise<void>;

  /** ボトルと関連写真を単一トランザクションで保存・更新・クリーンアップ */
  saveBottleAndPhotos: (bottle: BottleRecord, newPhotos?: PhotoRecord[]) => Promise<void>;

  /** 複数ボトルと写真を単一トランザクションで一括保存（写真クローン含む） */
  saveBottlesBatch: (
    bottles: BottleRecord[],
    newPhotos?: PhotoRecord[],
    photosToClone?: PhotoCloneInstruction[]
  ) => Promise<void>;

  /** ボトルの状態を変更して日付ルールを適用・永続化 */
  changeBottleStatus: (
    bottleId: string,
    newStatus: BottleStatus,
    dateOverride?: string | null
  ) => Promise<BottleRecord | null>;

  /** 複数の未開封ボトルをまとめて開封済みに変更して永続化 */
  bulkOpenBottles: (
    bottleIds: string[],
    openedDate?: string | null
  ) => Promise<BulkOpenResult>;

  /** 同一銘柄の本数・開封数を直接調整して永続化 */
  adjustBottleCounts: (
    request: CountAdjustmentRequest
  ) => Promise<ApplyBottleCountAdjustmentResult>;

  /** ボトルを論理削除 */
  deleteBottle: (bottleId: string) => Promise<void>;

  /** バックアップデータをエクスポート */
  exportBackup: () => Promise<BackupData>;

  /** バックアップデータを省メモリ Blob としてエクスポート */
  exportBackupBlob: () => Promise<ExportBackupBlobResult>;

  /** バックアップ JSON を検証・復元 */
  importBackup: (raw: unknown) => Promise<ImportBackupResult>;

  /** サンプルデータを読み込んで復元 */
  resetWithSampleData: () => Promise<{ bottles: number; photos: number }>;

  /** 全データをクリア */
  clearAll: () => Promise<void>;
}

/**
 * コレクションの状態管理・操作用カスタムフック
 * 一覧用の代表写真のみを差分キャッシュで保持し、全写真の一括読み込みを行わない
 */
export function useCollection(): UseCollectionReturn {
  const [allBottles, setAllBottles] = useState<BottleRecord[]>([]);
  const [primaryPhotoMap, setPrimaryPhotoMap] = useState<ReadonlyMap<string, PhotoRecord>>(
    () => new Map()
  );
  const [pendingRemotePhotoCountMap, setPendingRemotePhotoCountMap] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const [photoCount, setPhotoCount] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef<boolean>(false);
  const refreshSeqRef = useRef<number>(0);
  const photoCacheRef = useRef<Map<string, PhotoRecord>>(new Map());

  const refresh = useCallback(async (options: RefreshCollectionOptions = {}) => {
    const seq = ++refreshSeqRef.current;
    const reloadPhotos = options.reloadPhotos ?? true;

    if (!hasLoadedOnceRef.current) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }
    setError(null);

    try {
      const [loadedBottles, totalPhotos, pendingRemotePhotos] = await Promise.all([
        getAllBottles(true), // 全件取得
        countPhotos(),
        getPendingRemotePhotos(),
      ]);
      if (seq !== refreshSeqRef.current) {
        return;
      }

      const activeBottles = loadedBottles.filter((b) => !b.deleted);
      const requiredIds = collectListPrimaryPhotoIds(activeBottles);
      const cache = photoCacheRef.current;

      let nextMap: Map<string, PhotoRecord>;
      if (reloadPhotos) {
        const loadedPhotos =
          requiredIds.length > 0 ? await getPhotosByIds(requiredIds, false) : [];
        if (seq !== refreshSeqRef.current) {
          return;
        }
        nextMap = new Map(loadedPhotos.map((p) => [p.id, p]));
      } else {
        const requiredSet = new Set(requiredIds);
        nextMap = new Map<string, PhotoRecord>();
        const missingIds: string[] = [];

        for (const id of requiredIds) {
          const cached = cache.get(id);
          if (cached) {
            nextMap.set(id, cached);
          } else {
            missingIds.push(id);
          }
        }

        if (missingIds.length > 0) {
          const fetchedMissing = await getPhotosByIds(missingIds, false);
          if (seq !== refreshSeqRef.current) {
            return;
          }
          for (const photo of fetchedMissing) {
            if (requiredSet.has(photo.id)) {
              nextMap.set(photo.id, photo);
            }
          }
        }
      }

      const nextPendingCountMap = new Map<string, number>();
      for (const [bottleId, entry] of Object.entries(pendingRemotePhotos)) {
        if (entry.photoIds.length > 0) {
          nextPendingCountMap.set(bottleId, entry.photoIds.length);
        }
      }

      photoCacheRef.current = nextMap;
      setAllBottles(loadedBottles);
      setPrimaryPhotoMap(nextMap);
      setPendingRemotePhotoCountMap(nextPendingCountMap);
      setPhotoCount(totalPhotos);
      hasLoadedOnceRef.current = true;
    } catch (err) {
      if (seq !== refreshSeqRef.current) {
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === refreshSeqRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh({ reloadPhotos: true });
  }, [refresh]);

  const updateBottle = useCallback(
    async (bottle: BottleRecord): Promise<void> => {
      const updated: BottleRecord = {
        ...bottle,
        updatedAt: new Date().toISOString(),
      };
      await saveBottle(updated);
      await refresh({ reloadPhotos: false });
    },
    [refresh]
  );

  const saveBottleAndPhotos = useCallback(
    async (bottle: BottleRecord, newPhotos: PhotoRecord[] = []): Promise<void> => {
      const updated: BottleRecord = {
        ...bottle,
        updatedAt: new Date().toISOString(),
      };
      await saveBottleWithPhotos(updated, newPhotos);
      await refresh({ reloadPhotos: true });
    },
    [refresh]
  );

  const saveBottlesBatch = useCallback(
    async (
      bottlesToSave: BottleRecord[],
      newPhotos: PhotoRecord[] = [],
      photosToClone: PhotoCloneInstruction[] = []
    ): Promise<void> => {
      await saveBottlesBatchWithPhotos(bottlesToSave, newPhotos, photosToClone);
      await refresh({ reloadPhotos: true });
    },
    [refresh]
  );

  const changeBottleStatus = useCallback(
    async (
      bottleId: string,
      newStatus: BottleStatus,
      dateOverride?: string | null
    ): Promise<BottleRecord | null> => {
      const target = await getBottle(bottleId);
      if (!target || target.deleted) {
        return null;
      }
      const updated = transitionBottleStatus(target, newStatus, {
        dateOverride,
      });
      await saveBottle(updated);
      await refresh({ reloadPhotos: false });
      return updated;
    },
    [refresh]
  );

  const bulkOpenBottles = useCallback(
    async (bottleIds: string[], openedDate?: string | null): Promise<BulkOpenResult> => {
      const result = await bulkOpenBottlesInDb(bottleIds, { openedDate });
      if (result.updatedBottles.length > 0) {
        await refresh({ reloadPhotos: false });
      }
      return result;
    },
    [refresh]
  );

  const adjustBottleCounts = useCallback(
    async (request: CountAdjustmentRequest): Promise<ApplyBottleCountAdjustmentResult> => {
      const result = await applyBottleCountAdjustmentInDb(request);
      if (
        result.plan.addedBottles.length > 0 ||
        result.plan.updatedBottles.length > 0 ||
        result.plan.deletedBottles.length > 0
      ) {
        await refresh({ reloadPhotos: true });
      }
      return result;
    },
    [refresh]
  );

  const deleteBottle = useCallback(
    async (bottleId: string): Promise<void> => {
      await dbDeleteBottle(bottleId);
      await refresh({ reloadPhotos: false });
    },
    [refresh]
  );

  const exportBackup = useCallback(async (): Promise<BackupData> => {
    return exportBackupData();
  }, []);

  const exportBackupBlob = useCallback(async (): Promise<ExportBackupBlobResult> => {
    return dbExportBackupBlob();
  }, []);

  const importBackup = useCallback(
    async (raw: unknown): Promise<ImportBackupResult> => {
      const res = await importBackupData(raw);
      if (res.success) {
        await refresh({ reloadPhotos: true });
      }
      return res;
    },
    [refresh]
  );

  const resetWithSampleData = useCallback(async () => {
    const res = await loadSampleData();
    await refresh({ reloadPhotos: true });
    return res;
  }, [refresh]);

  const clearAll = useCallback(async () => {
    await clearDatabase();
    await refresh({ reloadPhotos: true });
  }, [refresh]);

  const bottles = useMemo(
    () => allBottles.filter((b) => !b.deleted),
    [allBottles]
  );

  return {
    bottles,
    allBottles,
    primaryPhotoMap,
    pendingRemotePhotoCountMap,
    photoCount,
    isLoading,
    isRefreshing,
    error,
    refresh,
    updateBottle,
    saveBottleAndPhotos,
    saveBottlesBatch,
    changeBottleStatus,
    bulkOpenBottles,
    adjustBottleCounts,
    deleteBottle,
    exportBackup,
    exportBackupBlob,
    importBackup,
    resetWithSampleData,
    clearAll,
  };
}

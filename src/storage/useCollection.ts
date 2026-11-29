import { useState, useEffect, useCallback, useRef } from 'react';
import { BottleRecord, PhotoRecord, BottleStatus, BackupData } from '../types/sake';
import {
  getAllBottles,
  getAllPhotos,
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
import {
  createNewBottle,
  CreateBottleInput,
  transitionBottleStatus,
} from '../domain/bottleUtils';
import { BulkOpenResult } from '../domain/bulkOpen';
import { CountAdjustmentRequest } from '../domain/bottleCountAdjustment';

export interface UseCollectionReturn {
  /** 有効なボトル一覧（未削除） */
  bottles: BottleRecord[];
  /** 全ボトル（論理削除済みを含む） */
  allBottles: BottleRecord[];
  /** 有効な写真一覧 */
  photos: PhotoRecord[];
  /** 初回読み込み中フラグ（再取得時は true に戻さず画面をアンマウントしない） */
  isLoading: boolean;
  /** バックグラウンド再取得中フラグ */
  isRefreshing: boolean;
  /** エラーメッセージ */
  error: string | null;

  /** データを再取得してローカル状態を更新 */
  refresh: () => Promise<void>;

  /** 新規ボトルを手入力登録して永続化 */
  addBottle: <C extends BottleRecord['category']>(input: CreateBottleInput<C>) => Promise<BottleRecord<C>>;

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
 */
export function useCollection(): UseCollectionReturn {
  const [allBottles, setAllBottles] = useState<BottleRecord[]>([]);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef<boolean>(false);
  const refreshSeqRef = useRef<number>(0);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    if (!hasLoadedOnceRef.current) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }
    setError(null);
    try {
      const [loadedBottles, loadedPhotos] = await Promise.all([
        getAllBottles(true), // 全件取得
        getAllPhotos(false),
      ]);
      if (seq !== refreshSeqRef.current) {
        return;
      }
      setAllBottles(loadedBottles);
      setPhotos(loadedPhotos);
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
    void refresh();
  }, [refresh]);

  const addBottle = useCallback(
    async <C extends BottleRecord['category']>(input: CreateBottleInput<C>): Promise<BottleRecord<C>> => {
      const newBottle = createNewBottle(input);
      await saveBottle(newBottle);
      await refresh();
      return newBottle;
    },
    [refresh]
  );

  const updateBottle = useCallback(
    async (bottle: BottleRecord): Promise<void> => {
      const updated: BottleRecord = {
        ...bottle,
        updatedAt: new Date().toISOString(),
      };
      await saveBottle(updated);
      await refresh();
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
      await refresh();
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
      await refresh();
    },
    [refresh]
  );

  const changeBottleStatus = useCallback(
    async (
      bottleId: string,
      newStatus: BottleStatus,
      dateOverride?: string | null
    ): Promise<BottleRecord | null> => {
      const target = allBottles.find((b) => b.id === bottleId);
      if (!target) {
        return null;
      }
      const updated = transitionBottleStatus(target, newStatus, {
        dateOverride,
      });
      await saveBottle(updated);
      await refresh();
      return updated;
    },
    [allBottles, refresh]
  );

  const bulkOpenBottles = useCallback(
    async (bottleIds: string[], openedDate?: string | null): Promise<BulkOpenResult> => {
      const result = await bulkOpenBottlesInDb(bottleIds, { openedDate });
      if (result.updatedBottles.length > 0) {
        await refresh();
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
        await refresh();
      }
      return result;
    },
    [refresh]
  );

  const deleteBottle = useCallback(
    async (bottleId: string): Promise<void> => {
      await dbDeleteBottle(bottleId);
      await refresh();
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
        await refresh();
      }
      return res;
    },
    [refresh]
  );

  const resetWithSampleData = useCallback(async () => {
    const res = await loadSampleData();
    await refresh();
    return res;
  }, [refresh]);

  const clearAll = useCallback(async () => {
    await clearDatabase();
    await refresh();
  }, [refresh]);

  const bottles = allBottles.filter((b) => !b.deleted);

  return {
    bottles,
    allBottles,
    photos,
    isLoading,
    isRefreshing,
    error,
    refresh,
    addBottle,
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

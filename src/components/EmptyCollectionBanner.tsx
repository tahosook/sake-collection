import React, { useState } from 'react';
import { executeFullSync, isSyncInProgress, tryAcquireDestructiveSyncLock } from '../services/syncService';
import { useSyncInProgress } from '../hooks/useSyncInProgress';
import { SAMPLE_BOTTLE_COUNT } from '../data/sampleMeta';
import { ArrowPathIcon, CloudIcon } from './Icons';

export interface EmptyCollectionBannerProps {
  onSyncComplete: () => Promise<void>;
  onOpenCreate: () => void;
  onResetSampleData: () => Promise<unknown>;
}

/**
 * コレクションが空の端末向けの初期案内＋クラウドワンタップ復元バナー
 */
export const EmptyCollectionBanner: React.FC<EmptyCollectionBannerProps> = ({
  onSyncComplete,
  onOpenCreate,
  onResetSampleData,
}) => {
  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const isSyncInFlight = useSyncInProgress();
  const isAnySyncRunning = isRestoring || isSyncInFlight;

  const handleRestoreFromCloud = async () => {
    if (isAnySyncRunning || isSyncInProgress()) return;
    setIsRestoring(true);
    setRestoreProgress('同期を開始中...');
    setRestoreError(null);
    try {
      await executeFullSync({
        onProgress: (p) => setRestoreProgress(p.message),
      });
      await onSyncComplete();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRestoring(false);
      setRestoreProgress(null);
    }
  };

  const handleResetSampleClick = async () => {
    if (isAnySyncRunning) return;
    const releaseLock = tryAcquireDestructiveSyncLock();
    if (!releaseLock) return;
    try {
      await onResetSampleData();
    } finally {
      releaseLock();
    }
  };

  return (
    <div className="max-w-md mx-auto bg-white p-5 rounded-2xl border border-stone-200 shadow-sm text-center space-y-3">
      <div className="w-10 h-10 mx-auto rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center justify-center">
        <CloudIcon className="w-6 h-6" />
      </div>
      <h2 className="text-base font-bold text-stone-900">
        お酒のコレクションがありません
      </h2>
      <p className="text-xs text-stone-600 leading-relaxed">
        クラウドからデータを同期して復元するか、新しいお酒を登録してください。
      </p>

      {restoreError && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium text-left whitespace-pre-line">
          復元に失敗しました: {restoreError}
        </div>
      )}

      <div className="pt-2 flex flex-col gap-2.5">
        {/* 最優先: クラウドからデータを復元（今すぐ同期） */}
        <button
          type="button"
          onClick={handleRestoreFromCloud}
          disabled={isAnySyncRunning}
          className="w-full min-h-[48px] bg-stone-900 hover:bg-stone-800 active:bg-black disabled:bg-stone-400 text-white font-bold text-sm py-3 px-4 rounded-xl transition flex items-center justify-center gap-2 shadow-sm"
        >
          {isAnySyncRunning ? (
            <>
              <ArrowPathIcon className="w-5 h-5 animate-spin" />
              <span>{restoreProgress || 'クラウドから同期・復元中...'}</span>
            </>
          ) : (
            <>
              <CloudIcon className="w-5 h-5 text-amber-400" />
              <span>クラウドからデータを復元（今すぐ同期）</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCreate}
          disabled={isAnySyncRunning}
          className="w-full min-h-touch bg-stone-100 hover:bg-stone-200 disabled:opacity-50 text-stone-800 font-bold text-xs py-2.5 rounded-xl border border-stone-300 transition"
        >
          最初のお酒を手入力登録する
        </button>

        <button
          type="button"
          onClick={handleResetSampleClick}
          disabled={isAnySyncRunning}
          className="w-full min-h-touch bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-900 border border-amber-200 font-bold text-xs py-2.5 rounded-xl transition"
        >
          受入確認用サンプルデータを読み込む（{SAMPLE_BOTTLE_COUNT}本）
        </button>
      </div>
    </div>
  );
};

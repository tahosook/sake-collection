import React, { useState, useRef } from 'react';
import { BackupData, BottleRecord } from '../types/sake';
import { ExportBackupBlobResult, ImportBackupResult } from '../storage/db';
import { validateBackupData } from '../domain/validation';
import { getTodayDateString } from '../domain/bottleUtils';
import { isInStockBottle } from '../domain/sortAndGroup';
import { isSyncInProgress, tryAcquireDestructiveSyncLock } from '../services/syncService';
import { useSyncInProgress } from '../hooks/useSyncInProgress';
import { formatDateTime } from '../utils/format';
import { DownloadIcon, UploadIcon } from './Icons';
import { DismissibleBanner } from './DismissibleBanner';
import { ModalShell } from './ModalShell';
import { SyncSection } from './SyncSection';
import { GeminiApiSettingsPanel } from './GeminiApiSettingsPanel';

export interface DataManagementViewProps {
  bottles: BottleRecord[];
  allBottles: BottleRecord[];
  photoCount: number;
  onExportBackup: () => Promise<BackupData>;
  onExportBackupBlob?: () => Promise<ExportBackupBlobResult>;
  onImportBackup: (raw: unknown) => Promise<ImportBackupResult>;
  onResetSampleData: () => Promise<{ bottles: number; photos: number }>;
  onClearAll: () => Promise<void>;
  onSyncComplete?: () => Promise<void> | void;
}

interface PendingBackupImport {
  fileName: string;
  data: BackupData;
  activeBottleCount: number;
  deletedBottleCount: number;
  photoCount: number;
}

export const DataManagementView: React.FC<DataManagementViewProps> = ({
  bottles,
  allBottles,
  photoCount,
  onExportBackup,
  onExportBackupBlob,
  onImportBackup,
  onResetSampleData,
  onClearAll,
  onSyncComplete,
}) => {
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [pendingImport, setPendingImport] = useState<PendingBackupImport | null>(null);
  const [syncResetSignal, setSyncResetSignal] = useState<number>(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isSyncInFlight = useSyncInProgress();
  const isActionDisabled = isProcessing || isSyncInFlight;

  const abortIfSyncInProgress = (): boolean => {
    if (!isSyncInProgress()) {
      return false;
    }
    setStatusMessage({
      type: 'error',
      text: '現在クラウド同期が実行中のため操作できません。同期完了後に再度お試しください。',
    });
    return true;
  };

  // 1. バックアップの書き出し (省メモリ Blob JSON ダウンロード + 自己検証)
  const handleExport = async () => {
    if (abortIfSyncInProgress()) return;
    setIsProcessing(true);
    setStatusMessage(null);
    try {
      let blob: Blob;
      let bottleCount: number;
      let photoCount: number;
      let repairedReferenceCount = 0;

      if (onExportBackupBlob) {
        const result = await onExportBackupBlob();
        blob = result.blob;
        bottleCount = result.bottleCount;
        photoCount = result.photoCount;
        repairedReferenceCount = result.repairedReferenceCount;
      } else {
        const backup = await onExportBackup();
        blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
        bottleCount = backup.bottles.length;
        photoCount = backup.photos.length;
      }

      const url = URL.createObjectURL(blob);

      const today = getTodayDateString().replace(/-/g, '');
      const filename = `sake-collection-backup-${today}.json`;

      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);

      const repairNote =
        repairedReferenceCount > 0
          ? `\n（欠損していた写真参照 ${repairedReferenceCount}件を自動修復して書き出しました）`
          : '';
      setStatusMessage({
        type: 'success',
        text: `バックアップファイル（${filename}）を書き出しました（ボトル: ${bottleCount}件、写真: ${photoCount}件）。${repairNote}`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: `バックアップの書き出し中にエラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsProcessing(false);
    }
  };

  // 2. バックアップの読み込み (第1段階: 事前検証のみ行い、確認モーダルを表示)
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (abortIfSyncInProgress()) {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      return;
    }

    setIsProcessing(true);
    setStatusMessage(null);

    try {
      const text = await file.text();
      const valResult = validateBackupData(text);
      if (!valResult.success) {
        setStatusMessage({
          type: 'error',
          text: `バックアップの復元に失敗しました（既存データは保護され一切変更されていません）:\n${valResult.error}`,
        });
        return;
      }

      const activeBottleCount = valResult.data.bottles.filter((b) => !b.deleted).length;
      const deletedBottleCount = valResult.data.bottles.length - activeBottleCount;
      const activePhotoCount = valResult.data.photos.filter((p) => !p.deleted).length;
      setPendingImport({
        fileName: file.name,
        data: valResult.data,
        activeBottleCount,
        deletedBottleCount,
        photoCount: activePhotoCount,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: `ファイルの読み込み中にエラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsProcessing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // 2b. バックアップ復元の確定実行 (第2段階)
  const handleConfirmImport = async () => {
    if (!pendingImport || isProcessing) return;
    const releaseLock = tryAcquireDestructiveSyncLock();
    if (!releaseLock) {
      setStatusMessage({
        type: 'error',
        text: '現在クラウド同期が実行中のため操作できません。同期完了後に再度お試しください。',
      });
      return;
    }
    setIsProcessing(true);
    setStatusMessage(null);

    try {
      const res = await onImportBackup(pendingImport.data);
      if (res.success) {
        setPendingImport(null);
        setStatusMessage({
          type: 'success',
          text: `バックアップの復元が完了しました（ボトル: ${res.count.bottles}件、写真: ${res.count.photos}件）。\n次回クラウド同期を実行すると、この復元内容がクラウド側にも反映されます。`,
        });
      } else {
        setPendingImport(null);
        setStatusMessage({
          type: 'error',
          text: `バックアップの復元に失敗しました（既存データは保護され一切変更されていません）:\n${res.error}`,
        });
      }
    } catch (err) {
      setPendingImport(null);
      setStatusMessage({
        type: 'error',
        text: `エラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      releaseLock();
      setIsProcessing(false);
    }
  };

  // 3. サンプルデータ投入
  const handleResetSample = async () => {
    if (abortIfSyncInProgress()) return;
    if (
      window.confirm(
        '受入確認用サンプルデータを読み込みますか？\n（現在のデータはサンプルデータで置き換えられます）'
      )
    ) {
      const releaseLock = tryAcquireDestructiveSyncLock();
      if (!releaseLock) {
        setStatusMessage({
          type: 'error',
          text: '現在クラウド同期が実行中のため操作できません。同期完了後に再度お試しください。',
        });
        return;
      }
      setIsProcessing(true);
      setStatusMessage(null);
      try {
        const res = await onResetSampleData();
        setStatusMessage({
          type: 'success',
          text: `受入確認用サンプルデータを読み込みました（ボトル: ${res.bottles}件、写真: ${res.photos}件）。`,
        });
      } catch (err) {
        setStatusMessage({
          type: 'error',
          text: `サンプルデータの読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        releaseLock();
        setIsProcessing(false);
      }
    }
  };

  // 4. 全クリア
  const handleClearAll = async () => {
    if (abortIfSyncInProgress()) return;
    if (
      window.confirm(
        'データベース内の全データ（ボトル・写真・メタデータ）を完全に削除しますか？\nこの操作は取り消せません。事前にバックアップの保存をお勧めします。'
      )
    ) {
      const releaseLock = tryAcquireDestructiveSyncLock();
      if (!releaseLock) {
        setStatusMessage({
          type: 'error',
          text: '現在クラウド同期が実行中のため操作できません。同期完了後に再度お試しください。',
        });
        return;
      }
      setIsProcessing(true);
      setStatusMessage(null);
      try {
        await onClearAll();
        setSyncResetSignal((n) => n + 1);
        setStatusMessage({
          type: 'success',
          text: 'データベース内の全データを削除しました。',
        });
      } catch (err) {
        setStatusMessage({
          type: 'error',
          text: `データの削除中にエラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        releaseLock();
        setIsProcessing(false);
      }
    }
  };

  // 統計値の計算
  const inventoryBottles = bottles.filter(isInStockBottle);
  const openedCount = inventoryBottles.filter((b) => b.status === 'opened').length;
  const unopenedCount = inventoryBottles.filter((b) => b.status === 'unopened').length;
  const finishedCount = bottles.filter((b) => b.status === 'finished').length;
  const disposedCount = bottles.filter((b) => b.status === 'disposed').length;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* メッセージ通知バナー */}
      {statusMessage && (
        <DismissibleBanner
          message={statusMessage.text}
          tone={statusMessage.type}
          size="default"
          role="alert"
          onDismiss={() => setStatusMessage(null)}
        />
      )}

      {/* クラウド同期カード ＆ 折りたたみ（設定・バックアップ・初期化） */}
      <SyncSection onSyncComplete={onSyncComplete} resetSignal={syncResetSignal}>
        {isSyncInFlight && (
          <div
            role="status"
            className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl font-medium"
          >
            クラウド同期の実行中はバックアップ・サンプル読込・全削除を実行できません。完了までお待ちください。
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* バックアップ操作カード */}
          <div className="bg-white p-5 rounded-2xl border border-stone-200 shadow-xs space-y-4 flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-stone-900">データバックアップ (JSON)</h3>
              <p className="text-xs text-stone-500 mt-1 leading-relaxed">
                端末内の全お酒レコードおよび写真を JSON 形式で保存・復元できます。
                復元時は厳密な整合性検証が行われ、不正なファイルで既存データが壊れることはありません。
              </p>
            </div>

            <div className="space-y-3">
              {/* 書き出しボタン */}
              <button
                type="button"
                onClick={handleExport}
                disabled={isActionDisabled}
                className="w-full min-h-touch bg-stone-900 hover:bg-stone-800 disabled:bg-stone-400 text-white font-bold text-sm px-4 py-3 rounded-xl transition flex items-center justify-center gap-2 shadow-xs"
              >
                <DownloadIcon className="w-5 h-5" />
                <span>バックアップを書き出す（JSON）</span>
              </button>

              {/* 読み込みボタン (ファイルピッカー) */}
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileChange}
                accept=".json,application/json"
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isActionDisabled}
                className="w-full min-h-touch bg-stone-100 hover:bg-stone-200 disabled:opacity-50 text-stone-800 font-bold text-sm px-4 py-3 rounded-xl border border-stone-300 transition flex items-center justify-center gap-2"
              >
                <UploadIcon className="w-5 h-5" />
                <span>バックアップを読み込む（復元）</span>
              </button>
            </div>
          </div>

          {/* サンプルデータ・データリセットカード */}
          <div className="bg-white p-5 rounded-2xl border border-stone-200 shadow-xs space-y-4 flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-stone-900">サンプルデータと初期化</h3>
              <p className="text-xs text-stone-500 mt-1 leading-relaxed">
                受入確認用の各種お酒（日本酒・ワイン・ウイスキー等、全4状態、ヴィンテージ違い等）をワンタップで読み込めます。
              </p>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={handleResetSample}
                disabled={isActionDisabled}
                className="w-full min-h-touch bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-900 border border-amber-300 font-bold text-sm px-4 py-3 rounded-xl transition flex items-center justify-center gap-2"
              >
                <span>受入確認用サンプルデータを読み込む</span>
              </button>

              <button
                type="button"
                onClick={handleClearAll}
                disabled={isActionDisabled}
                className="w-full min-h-touch bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-800 border border-rose-200 font-bold text-sm px-4 py-3 rounded-xl transition flex items-center justify-center gap-2"
              >
                <span>全データを削除して初期化</span>
              </button>
            </div>
          </div>
        </div>
      </SyncSection>

      {/* Gemini API 連携ステータスカード（キーはブラウザ非保存） */}
      <GeminiApiSettingsPanel idPrefix="data-mgmt-gemini-api" />

      {/* コレクション統計カード */}
      <div className="bg-white p-5 rounded-2xl border border-stone-200 shadow-xs space-y-3">
        <h2 className="text-sm font-bold text-stone-900">現在のコレクション状況</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
          <div className="bg-stone-50 p-3 rounded-xl border border-stone-200">
            <span className="text-xs text-stone-500 block">家にある酒</span>
            <span className="text-lg font-bold text-stone-900">{inventoryBottles.length}本</span>
            <span className="text-[10px] text-stone-400 block mt-0.5">
              （開 {openedCount} / 未 {unopenedCount}）
            </span>
          </div>
          <div className="bg-stone-50 p-3 rounded-xl border border-stone-200">
            <span className="text-xs text-stone-500 block">飲んだ記録</span>
            <span className="text-lg font-bold text-stone-900">{finishedCount}本</span>
          </div>
          <div className="bg-stone-50 p-3 rounded-xl border border-stone-200">
            <span className="text-xs text-stone-500 block">手放した酒</span>
            <span className="text-lg font-bold text-stone-900">{disposedCount}本</span>
          </div>
          <div className="bg-stone-50 p-3 rounded-xl border border-stone-200">
            <span className="text-xs text-stone-500 block">登録写真</span>
            <span className="text-lg font-bold text-stone-900">{photoCount}枚</span>
          </div>
        </div>
        <p className="text-[11px] text-stone-400 text-right">
          総レコード数: {allBottles.length}本（論理削除含む）
        </p>
      </div>

      {/* システム仕様・境界情報 */}
      <div className="text-xs text-stone-400 space-y-1 p-2">
        <p>• 正本データは端末内 IndexedDB にローカル保存されています。</p>
        <p>• Gemini API 連携は認証済みサーバー（Cloudflare Pages Functions）経由で 2 キー分離運用中（食事相談＝無料枠、相場再推定・ボトル登録＝有料 Tier 1・Web 検索付き・有効化時のみ。ブラウザへの API キー保存なし）。説明修正（URL 指定）はコピー方式専用。</p>
        <p>• クラウド同期（Google Drive / Sheets）・Access 保護に対応しています。</p>
      </div>

      {/* S5: バックアップ復元確認モーダル */}
      <ModalShell
        isOpen={pendingImport !== null}
        onClose={() => setPendingImport(null)}
        ariaLabelledBy="backup-restore-confirm-title"
        zLayer="base"
        closeDisabled={isProcessing}
        backdropClassName="bg-black/50 p-4"
        panelClassName="w-full max-w-md bg-white rounded-2xl border border-stone-200 shadow-xl p-5 space-y-4"
      >
        {pendingImport && (
          <>
            <h3 id="backup-restore-confirm-title" className="text-base font-bold text-stone-900">
              バックアップを復元しますか？
            </h3>

            <div className="bg-stone-50 border border-stone-200 rounded-xl p-3.5 space-y-1.5 text-xs text-stone-700">
              <p>
                <span className="font-bold text-stone-900">ファイル:</span> {pendingImport.fileName}
              </p>
              <p>
                <span className="font-bold text-stone-900">作成日時:</span>{' '}
                {formatDateTime(pendingImport.data.exportedAt)}
              </p>
              <p>
                <span className="font-bold text-stone-900">バックアップ内容:</span> 有効ボトル{' '}
                {pendingImport.activeBottleCount}本
                {pendingImport.deletedBottleCount > 0
                  ? `（ほか削除記録 ${pendingImport.deletedBottleCount}件）`
                  : ''}
                、写真 {pendingImport.photoCount}枚
              </p>
              <p>
                <span className="font-bold text-stone-900">現在の端末データ:</span> 有効ボトル{' '}
                {bottles.length}本、写真 {photoCount}枚
              </p>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-950 leading-relaxed space-y-1">
              <p className="font-bold">ご注意</p>
              <p>
                復元を実行すると、現在この端末内にあるボトルと写真のデータはバックアップの内容で置き換わります。
              </p>
              <p>
                復元後、次のクラウド同期では復元した内容がクラウド側にも反映されます（クラウド側にのみ存在する別ボトルがある場合は和集合で合流します）。
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                disabled={isProcessing}
                className="min-h-touch py-2.5 px-3 bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-300 font-bold text-sm rounded-xl transition disabled:opacity-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                disabled={isActionDisabled}
                className="min-h-touch py-2.5 px-3 bg-stone-900 hover:bg-stone-800 text-white font-bold text-sm rounded-xl transition disabled:opacity-50"
              >
                {isProcessing ? '復元中...' : 'この内容で復元する'}
              </button>
            </div>
          </>
        )}
      </ModalShell>
    </div>
  );
};

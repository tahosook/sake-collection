import React, { useState, useEffect, useCallback, useRef } from 'react';
import { SyncConnectionConfig } from '../types/sake';
import {
  executeFullSync,
  fetchAutoSyncConfig,
  subscribeSyncState,
  testSyncConnection,
  SyncError,
  SyncProgress,
} from '../services/syncService';
import { useSyncInProgress } from '../hooks/useSyncInProgress';
import { getSyncConfig, saveSyncConfig, getLastSyncAt } from '../storage/db';
import { copyTextToClipboard } from '../utils/clipboard';
import { formatDateTime } from '../utils/format';
import { DismissibleBanner } from './DismissibleBanner';
import { CloudIcon, ArrowPathIcon, SettingsIcon, ChevronDownIcon, CopyIcon } from './Icons';

const MASS_DELETE_OVERRIDE_TTL_MS = 15 * 60 * 1000;

interface MassDeleteOverrideDraft {
  token: string;
  propertyValue: string;
  expiresAtIso: string;
}

function generateMassDeleteOverrideDraft(): MassDeleteOverrideDraft {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('このブラウザでは安全な一時解除コードを生成できません。');
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const expiresAtIso = new Date(Date.now() + MASS_DELETE_OVERRIDE_TTL_MS).toISOString();
  return {
    token,
    propertyValue: `${token}|${expiresAtIso}`,
    expiresAtIso,
  };
}

export interface SyncSectionProps {
  onSyncComplete?: () => Promise<void> | void;
  resetSignal?: number;
  className?: string;
  isSettingsOpen?: boolean;
  onToggleSettings?: () => void;
  children?: React.ReactNode;
}

export const SyncSection: React.FC<SyncSectionProps> = ({
  onSyncComplete,
  resetSignal,
  className = '',
  isSettingsOpen: externalIsSettingsOpen,
  onToggleSettings: externalOnToggleSettings,
  children,
}) => {
  const [config, setConfig] = useState<SyncConnectionConfig | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const isSyncInFlight = useSyncInProgress();
  const isAnySyncRunning = isSyncing || isSyncInFlight;
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // 折りたたみ状態 (外部制御または内部制御)
  const [internalIsOpen, setInternalIsOpen] = useState<boolean>(false);
  const isSettingsOpen = externalIsSettingsOpen !== undefined ? externalIsSettingsOpen : internalIsOpen;
  const toggleSettings = externalOnToggleSettings || (() => setInternalIsOpen((prev) => !prev));

  // 手動入力フォーム用状態
  const [gasUrlInput, setGasUrlInput] = useState<string>('');
  const [passphraseInput, setPassphraseInput] = useState<string>('');
  const [showPassphrase, setShowPassphrase] = useState<boolean>(false);
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [isFetchingAuto, setIsFetchingAuto] = useState<boolean>(false);

  // 大量削除ガード発火時の案内・一時許可コード（インメモリ state のみ・永続化禁止）
  const [showMassDeleteGuide, setShowMassDeleteGuide] = useState<boolean>(false);
  const [isMassDeleteGuideOpen, setIsMassDeleteGuideOpen] = useState<boolean>(false);
  const [overrideDraft, setOverrideDraft] = useState<MassDeleteOverrideDraft | null>(null);
  const [overrideCopyFeedback, setOverrideCopyFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const configUpdatedAtRef = useRef<string | undefined>(undefined);
  configUpdatedAtRef.current = config?.updatedAt;
  const isMountedRef = useRef<boolean>(true);
  const initSeqRef = useRef<number>(0);
  const prevResetSignalRef = useRef<number | undefined>(resetSignal);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // 初期化: 設定と最終同期日時を読み込み
  const loadInitialState = useCallback(async () => {
    const seq = ++initSeqRef.current;
    try {
      let currentConfig = await getSyncConfig();
      if (!isMountedRef.current || seq !== initSeqRef.current) return;

      if (!currentConfig) {
        // 設定未保存なら自動取得を試行
        const autoRes = await fetchAutoSyncConfig();
        if (!isMountedRef.current || seq !== initSeqRef.current) return;
        if (autoRes.success && autoRes.config) {
          currentConfig = autoRes.config;
        }
      }

      if (currentConfig) {
        setConfig(currentConfig);
        setGasUrlInput(currentConfig.gasUrl);
        setPassphraseInput(currentConfig.passphrase);
      }

      const lastSync = await getLastSyncAt();
      if (!isMountedRef.current || seq !== initSeqRef.current) return;
      setLastSyncAt(lastSync);
    } catch {
      // 初期化失敗時は静かにスルー
    }
  }, []);

  useEffect(() => {
    void loadInitialState();
  }, [loadInitialState]);

  useEffect(() => {
    if (prevResetSignalRef.current === resetSignal) {
      return;
    }
    prevResetSignalRef.current = resetSignal;

    setConfig(null);
    setLastSyncAt(null);
    setGasUrlInput('');
    setPassphraseInput('');
    setTestResult(null);
    setBannerMessage(null);
    setShowMassDeleteGuide(false);
    setIsMassDeleteGuideOpen(false);
    setOverrideDraft(null);
    setOverrideCopyFeedback(null);

    void loadInitialState();
  }, [resetSignal, loadInitialState]);

  const refreshSyncConfigIfChanged = useCallback(
    async (isActiveCheck: () => boolean): Promise<void> => {
      try {
        const latestConfig = await getSyncConfig();
        if (
          isActiveCheck() &&
          latestConfig &&
          latestConfig.updatedAt !== configUpdatedAtRef.current
        ) {
          setConfig(latestConfig);
          setGasUrlInput(latestConfig.gasUrl);
          setPassphraseInput(latestConfig.passphrase);
        }
      } catch {
        // 設定再読込失敗時は既存表示を維持
      }
    },
    []
  );

  useEffect(() => {
    let active = true;

    const unsubscribe = subscribeSyncState((state) => {
      if (!active) return;

      if (!state.inFlight && state.lastOutcome === 'succeeded') {
        void getLastSyncAt()
          .then((latestLastSyncAt) => {
            if (active) {
              setLastSyncAt(latestLastSyncAt);
            }
          })
          .catch(() => {
            // 再読込失敗時は既存表示を維持
          });

        void refreshSyncConfigIfChanged(() => active);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [refreshSyncConfigIfChanged]);

  // 日時フォーマット (YYYY-MM-DD HH:mm)
  const formatSyncTime = (isoString: string | null): string => {
    if (!isoString) return '未同期';
    return formatDateTime(isoString);
  };

  // 1. 今すぐ同期（通常同期 / 一時許可による 1 回限り同期）
  const runSyncOperation = async (overrideToken?: string) => {
    if (isAnySyncRunning) return;
    const isOverrideSync = typeof overrideToken === 'string' && overrideToken.length > 0;
    setIsSyncing(true);
    setProgress({
      step: 'resolving_config',
      message: isOverrideSync ? '一時許可で同期を開始中...' : '同期を開始中...',
    });
    setBannerMessage(null);
    if (!isOverrideSync) {
      setShowMassDeleteGuide(false);
      setIsMassDeleteGuideOpen(false);
      setOverrideDraft(null);
      setOverrideCopyFeedback(null);
    }

    try {
      const res = await executeFullSync({
        onProgress: (p) => setProgress(p),
        ...(isOverrideSync ? { massDeleteOverrideToken: overrideToken } : {}),
      });

      setLastSyncAt(res.syncedAt);
      setShowMassDeleteGuide(false);
      setIsMassDeleteGuideOpen(false);
      const notes: string[] = [];
      if (res.hasPendingLocalChanges) {
        notes.push(
          '※ 同期中に行われた変更を端末内に保護しました。クラウドへ反映するにはもう一度「今すぐ同期」を押してください。'
        );
      }
      if (res.warnings && res.warnings.length > 0) {
        notes.push(...res.warnings);
      }
      const baseText = `同期が完了しました（送信: ${res.uploadedCount}枚、受信: ${res.downloadedCount}枚）。`;
      setBannerMessage({
        type: 'success',
        text: notes.length > 0 ? `${baseText}\n${notes.join('\n')}` : baseText,
      });

      if (onSyncComplete) {
        await onSyncComplete();
      }
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: `同期に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
      });
      if (err instanceof SyncError && err.errorCode === 'MASS_DELETE_BLOCKED') {
        setShowMassDeleteGuide(true);
      }
    } finally {
      await refreshSyncConfigIfChanged(() => isMountedRef.current);
      if (isMountedRef.current) {
        if (isOverrideSync) {
          setOverrideDraft(null);
          setOverrideCopyFeedback(null);
        }
        setIsSyncing(false);
        setProgress(null);
      }
    }
  };

  const handleSyncNow = () => runSyncOperation();

  const handleGenerateOverrideCode = async () => {
    try {
      const draft = generateMassDeleteOverrideDraft();
      setOverrideDraft(draft);
      const copied = await copyTextToClipboard(draft.propertyValue);
      if (!isMountedRef.current) return;
      setOverrideCopyFeedback(
        copied
          ? {
              ok: true,
              message:
                '一時許可の値をコピーしました（有効期限: 15分）。GAS のスクリプトプロパティ MASS_DELETE_OVERRIDE に貼り付けてください。',
            }
          : {
              ok: false,
              message:
                '自動コピーに失敗しました。下の値を手動でコピーして GAS の MASS_DELETE_OVERRIDE に貼り付けてください。',
            }
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      setOverrideDraft(null);
      setOverrideCopyFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '一時解除コードの生成に失敗しました。',
      });
    }
  };

  const handleSyncWithOverride = () => {
    if (!overrideDraft) return;
    void runSyncOperation(overrideDraft.token);
  };

  // 2. サーバーから設定を再取得 (Pages Functions 自動取得)
  const handleFetchAuto = async () => {
    setIsFetchingAuto(true);
    setBannerMessage(null);
    setTestResult(null);

    try {
      const res = await fetchAutoSyncConfig();
      if (res.success && res.config) {
        setConfig(res.config);
        setGasUrlInput(res.config.gasUrl);
        setPassphraseInput(res.config.passphrase);
        setBannerMessage({
          type: 'success',
          text: 'Cloudflare Pages から同期設定を自動取得しました。',
        });
      } else {
        setBannerMessage({
          type: 'error',
          text: res.error || '設定の自動取得に失敗しました。手動で入力してください。',
        });
      }
    } finally {
      setIsFetchingAuto(false);
    }
  };

  // 3. 手動設定の保存
  const handleSaveManualConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = gasUrlInput.trim();
    const pass = passphraseInput.trim();

    if (!url || !pass) {
      setBannerMessage({
        type: 'error',
        text: 'GAS Web App URL と合言葉の両方を入力してください。',
      });
      return;
    }

    const newConfig: SyncConnectionConfig = {
      gasUrl: url,
      passphrase: pass,
      source: 'manual',
      updatedAt: new Date().toISOString(),
    };

    await saveSyncConfig(newConfig);
    setConfig(newConfig);
    setBannerMessage({
      type: 'success',
      text: '同期接続設定を端末内に保存しました。',
    });
  };

  // 4. 接続テスト (ping)
  const handleTestPing = async () => {
    const url = gasUrlInput.trim();
    const pass = passphraseInput.trim();

    if (!url || !pass) {
      setTestResult({
        ok: false,
        message: 'URL と合言葉を入力してからテストしてください。',
      });
      return;
    }

    setIsTesting(true);
    setTestResult(null);

    try {
      const res = await testSyncConnection({
        gasUrl: url,
        passphrase: pass,
        source: config?.source || 'manual',
        updatedAt: new Date().toISOString(),
      });

      if (res.success && res.response) {
        const counts = res.response.counts;
        const countText = counts
          ? `（サーバー上: ボトル ${counts.bottlesActive}本、写真 ${counts.photosActive}枚）`
          : '';
        setTestResult({
          ok: true,
          message: `接続成功！${countText}`,
        });
      } else {
        setTestResult({
          ok: false,
          message: res.error || '接続テストに失敗しました。',
        });
      }
    } finally {
      setIsTesting(false);
    }
  };

  // 進捗パーセンテージ計算
  const getProgressPercent = (): number | null => {
    if (!progress || progress.current === undefined || progress.total === undefined || progress.total === 0) {
      return null;
    }
    return Math.min(100, Math.round((progress.current / progress.total) * 100));
  };

  const progressPercent = getProgressPercent();

  return (
    <div className={`space-y-4 ${className}`}>
      {/* 通知バナー */}
      {bannerMessage && (
        <DismissibleBanner
          message={bannerMessage.text}
          tone={bannerMessage.type}
          size="default"
          role="alert"
          className="shadow-xs"
          onDismiss={() => setBannerMessage(null)}
          dismissAriaLabel="バナーを閉じる"
        />
      )}

      {/* MASS_DELETE_BLOCKED 検知時のみ表示: 折りたたみ案内パネル */}
      {showMassDeleteGuide && (
        <div className="bg-white rounded-2xl border border-amber-300 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => setIsMassDeleteGuideOpen((prev) => !prev)}
            aria-expanded={isMassDeleteGuideOpen}
            className="w-full min-h-touch py-3 px-4 bg-amber-50/80 hover:bg-amber-50 active:bg-amber-100/70 flex items-center justify-between text-xs font-bold text-amber-950 transition text-left"
          >
            <span>大量削除の安全保護が働いた場合の対処</span>
            <span
              className={`transform transition-transform text-amber-700 shrink-0 ${
                isMassDeleteGuideOpen ? 'rotate-180' : ''
              }`}
            >
              <ChevronDownIcon className="w-4 h-4" />
            </span>
          </button>

          {isMassDeleteGuideOpen && (
            <div className="p-4 space-y-4 border-t border-amber-200 text-xs text-stone-700 leading-relaxed">
              {/* 最優先警告 */}
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 space-y-1">
                <p className="font-bold">⚠️ 心当たりがない場合（最優先の警告）</p>
                <p>
                  大量の削除に身に覚えがない場合は、合言葉（SYNC_PASSPHRASE）が漏洩している可能性があります。
                  同期を続行せず、直ちに Google スプレッドシート（sake-collection-db）および Drive のゴミ箱を確認し、
                  合言葉の変更と緊急対応を行ってください。
                </p>
              </div>

              {/* 正規操作の手順案内 */}
              <div className="space-y-3">
                <p className="font-bold text-stone-900">
                  正規操作（まとめ削除・古いバックアップ復元）で同期を進める手順
                </p>

                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-2.5">
                  <p className="font-bold text-stone-800">
                    1. 一時解除コードを生成してコピーする
                  </p>
                  <p className="text-stone-600">
                    16バイト（32桁）の一時解除コードと 15 分後の有効期限（&lt;token&gt;|&lt;ISO UTC&gt;）を生成します。
                    生成したコードはこの画面のメモリ内のみに保持され、端末には保存されません。
                  </p>
                  <button
                    type="button"
                    onClick={handleGenerateOverrideCode}
                    disabled={isAnySyncRunning}
                    className="w-full min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-900 border border-stone-300 font-bold text-xs rounded-lg transition flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <CopyIcon className="w-4 h-4 text-stone-600" />
                    <span>一時解除コードを生成してコピー</span>
                  </button>

                  {overrideCopyFeedback && (
                    <div
                      className={`p-2.5 rounded-lg border text-[11px] leading-relaxed ${
                        overrideCopyFeedback.ok
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-amber-50 border-amber-200 text-amber-950'
                      }`}
                    >
                      {overrideCopyFeedback.message}
                    </div>
                  )}

                  {overrideDraft && (
                    <div className="space-y-1 pt-0.5">
                      <label
                        htmlFor="mass-delete-override-value"
                        className="block text-[11px] font-bold text-stone-700"
                      >
                        MASS_DELETE_OVERRIDE に設定する値（メモリ保持中）
                      </label>
                      <input
                        id="mass-delete-override-value"
                        type="text"
                        readOnly
                        value={overrideDraft.propertyValue}
                        onFocus={(e) => e.currentTarget.select()}
                        className="w-full text-[11px] font-mono px-2.5 py-2 rounded-lg border border-stone-300 bg-white text-stone-800"
                      />
                    </div>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-1">
                  <p className="font-bold text-stone-800">
                    2. GAS エディタでスクリプト プロパティを設定する
                  </p>
                  <p className="text-stone-600">
                    Google Apps Script エディタ（sake-collection-sync）＞「プロジェクトの設定」＞「スクリプト プロパティ」を開き、
                    キー名 <code className="font-mono font-bold text-stone-800">MASS_DELETE_OVERRIDE</code> に
                    コピーした値を貼り付けて保存してください。
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-2.5">
                  <p className="font-bold text-stone-800">
                    3. アプリへ戻り 1 回だけ同期する
                  </p>
                  <button
                    type="button"
                    onClick={handleSyncWithOverride}
                    disabled={isAnySyncRunning || !overrideDraft}
                    className="w-full min-h-touch px-3 py-2.5 bg-amber-700 hover:bg-amber-800 active:bg-amber-900 disabled:bg-stone-300 disabled:text-stone-500 text-white font-bold text-xs rounded-lg transition flex items-center justify-center gap-2"
                  >
                    <ArrowPathIcon className="w-4 h-4" />
                    <span>一時許可で 1 回だけ同期する</span>
                  </button>
                  <p className="text-[11px] text-stone-500">
                    同期の完了・失敗を問わず、この画面が保持している一時解除コードは実行後に自動破棄されます。
                  </p>
                </div>
              </div>

              {/* 補助案内 */}
              <p className="text-[11px] text-stone-500 pt-1 border-t border-stone-200">
                ※ 件数が少ない場合は、一時許可を使わずに数本ずつ日を分けて小分けに同期する運用も選べます。
              </p>
            </div>
          )}
        </div>
      )}

      {/* 常時表示: クラウド同期カード */}
      <div className="bg-white p-5 rounded-2xl border border-stone-200 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center justify-center shrink-0">
              <CloudIcon className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-stone-900">クラウド同期</h2>
              <p className="text-xs text-stone-500 mt-0.5">
                最終同期: <span className="font-medium text-stone-700">{formatSyncTime(lastSyncAt)}</span>
              </p>
            </div>
          </div>

          <div>
            {config ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                接続可能
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-stone-100 text-stone-600 border border-stone-200">
                未設定
              </span>
            )}
          </div>
        </div>

        {/* 同期実行中プログレス */}
        {isSyncing && progress && (
          <div className="p-3.5 bg-amber-50/70 border border-amber-200/80 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-amber-950">
              <span className="flex items-center gap-2">
                <ArrowPathIcon className="w-4 h-4 animate-spin text-amber-700" />
                {progress.message}
              </span>
              {progressPercent !== null && <span>{progressPercent}%</span>}
            </div>

            {progressPercent !== null && (
              <div className="w-full bg-amber-200/50 rounded-full h-2 overflow-hidden">
                <div
                  className="bg-amber-600 h-2 rounded-full transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* 今すぐ同期ボタン (幅100%, 最小高さ48px) */}
        <button
          type="button"
          onClick={handleSyncNow}
          disabled={isAnySyncRunning}
          className="w-full min-h-[48px] bg-stone-900 hover:bg-stone-800 active:bg-black disabled:bg-stone-400 text-white font-bold text-sm px-4 py-3 rounded-xl transition flex items-center justify-center gap-2.5 shadow-xs"
        >
          {isAnySyncRunning ? (
            <>
              <ArrowPathIcon className="w-5 h-5 animate-spin" />
              <span>同期中...</span>
            </>
          ) : (
            <>
              <ArrowPathIcon className="w-5 h-5 text-amber-400" />
              <span>今すぐ同期</span>
            </>
          )}
        </button>
      </div>

      {/* 折りたたみボタン: 同期設定・バックアップ・初期化 */}
      <button
        type="button"
        onClick={toggleSettings}
        className="w-full min-h-touch py-3 px-4 bg-white hover:bg-stone-50 active:bg-stone-100 rounded-xl border border-stone-200 shadow-xs flex items-center justify-between text-xs font-bold text-stone-700 transition"
      >
        <span className="flex items-center gap-2">
          <SettingsIcon className="w-4 h-4 text-stone-500" />
          <span>⚙️ 同期設定・バックアップ・初期化を開く</span>
        </span>
        <span
          className={`transform transition-transform text-stone-400 ${
            isSettingsOpen ? 'rotate-180' : ''
          }`}
        >
          <ChevronDownIcon className="w-4 h-4" />
        </span>
      </button>

      {/* 折りたたみコンテンツ */}
      {isSettingsOpen && (
        <div className="space-y-4 pt-1">
          {/* 1. 同期接続設定カード */}
          <div className="bg-white p-5 rounded-2xl border border-stone-200 shadow-xs space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-stone-900">同期接続設定 (GAS & 合言葉)</h3>
                <p className="text-xs text-stone-500 mt-0.5 leading-relaxed">
                  本人の Google アカウント上の GAS Web App と連携します。
                </p>
              </div>

              {config?.source && (
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-sm bg-stone-100 text-stone-600 border border-stone-200">
                  {config.source === 'auto' ? '自動取得済' : '手動入力'}
                </span>
              )}
            </div>

            {/* 自動取得ボタン */}
            <div className="bg-stone-50 p-3 rounded-xl border border-stone-200 flex items-center justify-between gap-3">
              <div className="text-xs text-stone-600">
                <span className="font-bold text-stone-800 block">Cloudflare Pages から設定取得</span>
                <span>Access ログイン中ならワンタップで取得できます</span>
              </div>
              <button
                type="button"
                onClick={handleFetchAuto}
                disabled={isFetchingAuto || isAnySyncRunning}
                className="shrink-0 min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-lg transition disabled:opacity-50"
              >
                {isFetchingAuto ? '取得中...' : 'サーバーから再取得'}
              </button>
            </div>

            {/* 手動入力フォーム */}
            <form onSubmit={handleSaveManualConfig} className="space-y-3">
              <div>
                <label htmlFor="gas-url-input" className="block text-xs font-bold text-stone-700 mb-1">
                  GAS Web App URL
                </label>
                <input
                  id="gas-url-input"
                  type="url"
                  value={gasUrlInput}
                  onChange={(e) => setGasUrlInput(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full text-xs font-mono px-3 py-2.5 rounded-lg border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-stone-800"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="passphrase-input" className="block text-xs font-bold text-stone-700">
                    合言葉 (SYNC_PASSPHRASE)
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPassphrase((prev) => !prev)}
                    className="text-[11px] text-stone-500 hover:text-stone-800 p-1"
                  >
                    {showPassphrase ? '隠す' : '表示'}
                  </button>
                </div>
                <input
                  id="passphrase-input"
                  type={showPassphrase ? 'text' : 'password'}
                  value={passphraseInput}
                  onChange={(e) => setPassphraseInput(e.target.value)}
                  placeholder="合言葉を入力"
                  className="w-full text-xs font-mono px-3 py-2.5 rounded-lg border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-stone-800"
                />
              </div>

              {/* テスト結果表示 */}
              {testResult && (
                <div
                  className={`p-3 rounded-lg text-xs leading-relaxed ${
                    testResult.ok
                      ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                      : 'bg-rose-50 text-rose-900 border border-rose-200'
                  }`}
                >
                  {testResult.message}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleTestPing}
                  disabled={isTesting || !gasUrlInput || !passphraseInput}
                  className="min-h-touch py-2 px-3 bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-300 font-bold text-xs rounded-lg transition disabled:opacity-50"
                >
                  {isTesting ? 'テスト中...' : '接続テスト (ping)'}
                </button>
                <button
                  type="submit"
                  disabled={!gasUrlInput || !passphraseInput}
                  className="min-h-touch py-2 px-3 bg-stone-900 hover:bg-stone-800 text-white font-bold text-xs rounded-lg transition disabled:opacity-50"
                >
                  設定を保存
                </button>
              </div>
            </form>
          </div>

          {/* 外部から渡されたバックアップ・サンプル初期化ブロック */}
          {children}
        </div>
      )}
    </div>
  );
};

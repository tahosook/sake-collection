import React, { useState } from 'react';
import { useCollection } from './storage/useCollection';
import { BottleRecord, PhotoRecord, SakeCategory, BottleStatus } from './types/sake';
import { BottleGroup, generateGroupKey, groupBottlesForDisplay } from './domain/sortAndGroup';
import { filterBottles } from './domain/searchAndFilter';
import {
  createNewBottle,
  createBottlesBatch,
  CreateBottleInput,
} from './domain/bottleUtils';
import {
  CountAdjustmentRequest,
  getHistoryCountsForGroup,
  getInStockBottlesForGroup,
} from './domain/bottleCountAdjustment';
import {
  isBottleBulkOpenEligible,
  sanitizeSelectedBottleIds,
  toggleBottleSelection,
  toggleGroupUnopenedSelection,
  selectAllEligibleBottles,
  resolveSelectedBottlesForPreview,
} from './domain/bulkOpen';
import {
  ExplanationCorrectionProposal,
  applyExplanationCorrection,
  toExplanationCorrectionTarget,
} from './domain/explanationCorrection';
import {
  ReferencePriceEstimateProposal,
  applyReferencePriceEstimate,
  toReferencePriceEstimateTarget,
} from './domain/referencePriceEstimate';
import { Navigation, TabKey } from './components/Navigation';
import { SearchBar } from './components/SearchBar';
import { BottleGrid } from './components/BottleGrid';
import { BottleHistoryList } from './components/BottleHistoryList';
import { GroupDetailSheet } from './components/GroupDetailSheet';
import { BottleDetailModal } from './components/BottleDetailModal';
import { BottleFormModal } from './components/BottleFormModal';
import { DataManagementView } from './components/DataManagementView';
import { BulkOpenActionBar } from './components/BulkOpenActionBar';
import { BulkOpenConfirmModal } from './components/BulkOpenConfirmModal';
import { BottleCountAdjustmentModal } from './components/BottleCountAdjustmentModal';
import { ExplanationCorrectionModal } from './components/ExplanationCorrectionModal';
import { ReferencePriceEstimateModal } from './components/ReferencePriceEstimateModal';
import { FoodPairingConsultModal } from './components/FoodPairingConsultModal';
import { executeFullSync } from './services/syncService';
import { SAMPLE_BOTTLES } from './data/sampleData';
import {
  CloudIcon,
  ArrowPathIcon,
  CheckIcon,
  CloseIcon,
  SparklesIcon,
} from './components/Icons';

export const App: React.FC = () => {
  const {
    bottles,
    allBottles,
    photos,
    isLoading,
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
  } = useCollection();

  // ナビゲーションタブ
  const [activeTab, setActiveTab] = useState<TabKey>('inventory');
  // 「飲んだ記録」画面内のサブ切り替え（飲んだ / 手放した）
  const [historySubTab, setHistorySubTab] = useState<'finished' | 'disposed'>('finished');

  // 検索・絞り込み状態
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<SakeCategory | 'all'>('all');
  const [inventoryStatusFilter, setInventoryStatusFilter] = useState<BottleStatus | 'all'>('all');
  const [wantToBuyAgainOnly, setWantToBuyAgainOnly] = useState<boolean>(false);

  // モーダル・シート状態
  const [selectedGroupForSheet, setSelectedGroupForSheet] = useState<BottleGroup | null>(null);
  const [selectedBottleForDetail, setSelectedBottleForDetail] = useState<BottleRecord | null>(null);
  const [bottleForExplanationCorrection, setBottleForExplanationCorrection] =
    useState<BottleRecord | null>(null);
  const [detailExplanationNotice, setDetailExplanationNotice] = useState<string | null>(null);
  const [bottleForReferencePriceEstimate, setBottleForReferencePriceEstimate] =
    useState<BottleRecord | null>(null);
  const [detailReferencePriceNotice, setDetailReferencePriceNotice] = useState<string | null>(null);
  const [adjustmentTargetGroupKey, setAdjustmentTargetGroupKey] = useState<string | null>(null);
  const [inventoryAdjustmentNotice, setInventoryAdjustmentNotice] = useState<string | null>(null);
  const [sheetAdjustmentNotice, setSheetAdjustmentNotice] = useState<string | null>(null);
  const [detailAdjustmentNotice, setDetailAdjustmentNotice] = useState<string | null>(null);
  const [isFormModalOpen, setIsFormModalOpen] = useState<boolean>(false);
  const [editingBottle, setEditingBottle] = useState<BottleRecord | null>(null);
  const [isFoodPairingModalOpen, setIsFoodPairingModalOpen] = useState<boolean>(false);

  // まとめて開封（選択モード）状態
  const [isSelectionMode, setIsSelectionMode] = useState<boolean>(false);
  const [selectedBottleIds, setSelectedBottleIds] = useState<Set<string>>(() => new Set());
  const [isBulkOpenConfirmOpen, setIsBulkOpenConfirmOpen] = useState<boolean>(false);
  const [previousStatusFilterBeforeSelection, setPreviousStatusFilterBeforeSelection] = useState<
    BottleStatus | 'all' | null
  >(null);
  const [bulkOpenNotice, setBulkOpenNotice] = useState<string | null>(null);

  // 空端末時のワンタップ復元状態
  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const handleRestoreFromCloud = async () => {
    if (isRestoring) return;
    setIsRestoring(true);
    setRestoreProgress('同期を開始中...');
    setRestoreError(null);
    try {
      await executeFullSync({
        onProgress: (p) => setRestoreProgress(p.message),
      });
      await refresh();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRestoring(false);
      setRestoreProgress(null);
    }
  };

  // 1. 各状態ごとのボトル分類（deleted は既に除外済み）
  const inventoryBottles = bottles.filter(
    (b) => b.status === 'unopened' || b.status === 'opened'
  );
  const finishedBottles = bottles.filter((b) => b.status === 'finished');
  const disposedBottles = bottles.filter((b) => b.status === 'disposed');

  // 2. 検索・絞り込みの適用
  // (a) いま家にある酒
  const filteredInventoryBottles = filterBottles(inventoryBottles, {
    query: searchQuery,
    category: selectedCategory,
    status: inventoryStatusFilter,
  });
  const inventoryGroups = groupBottlesForDisplay(filteredInventoryBottles);

  // (b) 飲んだ記録
  const filteredFinishedBottles = filterBottles(finishedBottles, {
    query: searchQuery,
    category: selectedCategory,
    wantToBuyAgainOnly,
  });

  // (c) 手放した酒
  const filteredDisposedBottles = filterBottles(disposedBottles, {
    query: searchQuery,
    category: selectedCategory,
  });

  // まとめて開封用の導出値
  const hasUnopenedInInventory = inventoryBottles.some(isBottleBulkOpenEligible);
  const effectiveSelectedBottleIds = sanitizeSelectedBottleIds(selectedBottleIds, bottles);
  const selectedBottlesForPreview = resolveSelectedBottlesForPreview(
    bottles,
    effectiveSelectedBottleIds
  );
  const visibleUnopenedCount = filteredInventoryBottles.filter(isBottleBulkOpenEligible).length;
  const activeGroupForSheet = selectedGroupForSheet
    ? inventoryGroups.find((g) => g.groupKey === selectedGroupForSheet.groupKey) ?? null
    : null;
  const activeGroupFullBottles = activeGroupForSheet
    ? getInStockBottlesForGroup(inventoryBottles, activeGroupForSheet.groupKey)
    : [];
  const activeGroupInventorySummary = activeGroupForSheet
    ? {
        total: activeGroupFullBottles.length,
        opened: activeGroupFullBottles.filter((b) => b.status === 'opened').length,
        unopened: activeGroupFullBottles.filter((b) => b.status === 'unopened').length,
      }
    : null;

  const isDetailInStock =
    selectedBottleForDetail !== null &&
    !selectedBottleForDetail.deleted &&
    (selectedBottleForDetail.status === 'unopened' || selectedBottleForDetail.status === 'opened');
  const detailGroupFullBottles =
    isDetailInStock && selectedBottleForDetail
      ? getInStockBottlesForGroup(inventoryBottles, generateGroupKey(selectedBottleForDetail))
      : [];
  const detailGroupInventorySummary = isDetailInStock
    ? {
        total: detailGroupFullBottles.length,
        opened: detailGroupFullBottles.filter((b) => b.status === 'opened').length,
        unopened: detailGroupFullBottles.filter((b) => b.status === 'unopened').length,
      }
    : null;

  const adjustmentTargetInStockBottles = adjustmentTargetGroupKey
    ? getInStockBottlesForGroup(inventoryBottles, adjustmentTargetGroupKey)
    : [];
  const adjustmentTargetFilteredCount = adjustmentTargetGroupKey
    ? getInStockBottlesForGroup(filteredInventoryBottles, adjustmentTargetGroupKey).length
    : undefined;
  const adjustmentTargetHistoryCounts = adjustmentTargetGroupKey
    ? getHistoryCountsForGroup(bottles, adjustmentTargetGroupKey)
    : { finished: 0, disposed: 0 };

  // 選択モードの開始・終了ハンドラー
  const handleEnterSelectionMode = () => {
    if (!hasUnopenedInInventory) return;
    setBulkOpenNotice(null);
    setInventoryAdjustmentNotice(null);
    setAdjustmentTargetGroupKey(null);
    setSelectedBottleIds(new Set());
    setSelectedGroupForSheet(null);
    setSelectedBottleForDetail(null);
    if (inventoryStatusFilter === 'opened') {
      setPreviousStatusFilterBeforeSelection('opened');
      setInventoryStatusFilter('unopened');
    } else {
      setPreviousStatusFilterBeforeSelection(null);
    }
    setIsSelectionMode(true);
  };

  const handleExitSelectionMode = (options: { restoreStatusFilter?: boolean } = {}) => {
    setIsSelectionMode(false);
    setSelectedBottleIds(new Set());
    setIsBulkOpenConfirmOpen(false);
    setSelectedGroupForSheet(null);
    if (options.restoreStatusFilter && previousStatusFilterBeforeSelection !== null) {
      setInventoryStatusFilter(previousStatusFilterBeforeSelection);
    }
    setPreviousStatusFilterBeforeSelection(null);
  };

  const handleInventoryStatusFilterChange = (status: BottleStatus | 'all') => {
    setInventoryStatusFilter(status);
    if (isSelectionMode) {
      setPreviousStatusFilterBeforeSelection(null);
    }
  };

  const handleSelectTab = (tab: TabKey) => {
    if (tab !== 'inventory' && isSelectionMode) {
      handleExitSelectionMode({ restoreStatusFilter: true });
    }
    setActiveTab(tab);
  };

  const handleSelectAllVisibleUnopened = () => {
    setSelectedBottleIds((prev) => selectAllEligibleBottles(prev, filteredInventoryBottles));
  };

  const handleClearSelection = () => {
    setSelectedBottleIds(new Set());
  };

  const handleConfirmBulkOpen = async (openedDate: string | null) => {
    const targetIds = selectedBottlesForPreview.map((b) => b.id);
    const result = await bulkOpenBottles(targetIds, openedDate);
    const updatedCount = result.updatedBottles.length;
    handleExitSelectionMode({ restoreStatusFilter: true });
    if (updatedCount > 0) {
      setBulkOpenNotice(
        `${updatedCount}本を開封済みに変更しました（開封日: ${openedDate ?? '未設定'}）`
      );
    } else {
      setBulkOpenNotice('対象となる未開封のボトルがありませんでした');
    }
  };

  // グループタップ時のハンドラー（通常: 1本なら詳細/2本以上ならシート、選択モード: 未開封を1本単位で選択）
  const handleSelectGroup = (group: BottleGroup) => {
    if (isSelectionMode) {
      if (group.bottles.length === 1 && group.bottles[0]) {
        const target = group.bottles[0];
        if (isBottleBulkOpenEligible(target)) {
          setSelectedBottleIds((prev) => toggleBottleSelection(prev, target));
        }
      } else if (group.bottles.some(isBottleBulkOpenEligible)) {
        setSelectedGroupForSheet(group);
      }
      return;
    }

    if (group.bottles.length === 1 && group.bottles[0]) {
      setDetailAdjustmentNotice(null);
      setSelectedBottleForDetail(group.bottles[0]);
    } else {
      setSheetAdjustmentNotice(null);
      setSelectedGroupForSheet(group);
    }
  };

  // 本数の直接調整を確定保存
  const handleConfirmCountAdjustment = async (request: CountAdjustmentRequest) => {
    const result = await adjustBottleCounts(request);
    const notice = `在庫を調整しました（現在 ${result.remainingInStockCount}本・うち開封済み ${result.remainingOpenedCount}本）`;
    setAdjustmentTargetGroupKey(null);

    // 調整後の再描画で GroupDetailSheet が実際に表示され続けるか（実在庫2本以上かつ現在フィルタに1本以上残るか）を判定
    const deletedIdSet = new Set(result.plan.deletedBottleIds);
    const nextGroupInStockBottles = [
      ...inventoryBottles.filter(
        (b) =>
          generateGroupKey(b) === request.groupKey &&
          !deletedIdSet.has(b.id) &&
          result.updatedBottleMap[b.id] === undefined
      ),
      ...Object.values(result.updatedBottleMap).filter(
        (b) => !b.deleted && (b.status === 'unopened' || b.status === 'opened')
      ),
    ];
    const nextFilteredGroupBottles = filterBottles(nextGroupInStockBottles, {
      query: searchQuery,
      category: selectedCategory,
      status: inventoryStatusFilter,
    });
    const willSheetRemainVisible =
      Boolean(selectedGroupForSheet) &&
      result.remainingInStockCount >= 2 &&
      nextFilteredGroupBottles.length > 0;

    const finalizeSheetOrInventoryNotice = () => {
      if (willSheetRemainVisible) {
        setSheetAdjustmentNotice(notice);
      } else {
        setSelectedGroupForSheet(null);
        setSheetAdjustmentNotice(null);
        setInventoryAdjustmentNotice(notice);
      }
    };

    if (selectedBottleForDetail) {
      const detailId = selectedBottleForDetail.id;
      const isDeleted = deletedIdSet.has(detailId);
      const updatedRecord = result.updatedBottleMap[detailId];
      const movedOutOfStock =
        updatedRecord !== undefined &&
        (updatedRecord.status === 'finished' || updatedRecord.status === 'disposed');

      if (isDeleted || movedOutOfStock) {
        setSelectedBottleForDetail(null);
        setDetailExplanationNotice(null);
        setDetailReferencePriceNotice(null);
        setDetailAdjustmentNotice(null);
        finalizeSheetOrInventoryNotice();
      } else {
        if (updatedRecord) {
          setSelectedBottleForDetail(updatedRecord);
        }
        setDetailAdjustmentNotice(notice);
        if (selectedGroupForSheet && !willSheetRemainVisible) {
          setSelectedGroupForSheet(null);
          setSheetAdjustmentNotice(null);
        }
      }
      return;
    }

    finalizeSheetOrInventoryNotice();
  };

  // 詳細モーダルから「また買いたい」のトグル
  const handleToggleWantToBuyAgain = async (bottle: BottleRecord) => {
    const updated: BottleRecord = {
      ...bottle,
      wantToBuyAgain: !bottle.wantToBuyAgain,
      updatedAt: new Date().toISOString(),
    };
    await updateBottle(updated);
    setSelectedBottleForDetail(updated);
  };

  // 状態変更ハンドラー
  const handleChangeStatus = async (
    bottleId: string,
    newStatus: BottleStatus,
    dateOverride?: string | null
  ) => {
    const res = await changeBottleStatus(bottleId, newStatus, dateOverride);
    if (res) {
      setSelectedBottleForDetail(res);
      // シート表示中の場合は閉じる
      if (selectedGroupForSheet) {
        setSelectedGroupForSheet(null);
      }
    }
    return res;
  };

  // 編集モーダルを開く
  const handleOpenEdit = (bottle: BottleRecord) => {
    setDetailExplanationNotice(null);
    setDetailReferencePriceNotice(null);
    setEditingBottle(bottle);
    setIsFormModalOpen(true);
  };

  // 詳細画面からの説明修正を確定保存
  const handleConfirmExplanationCorrection = async (
    proposal: ExplanationCorrectionProposal
  ) => {
    if (!bottleForExplanationCorrection) return;
    const updated = applyExplanationCorrection(bottleForExplanationCorrection, proposal);
    await updateBottle(updated);
    if (selectedBottleForDetail?.id === updated.id) {
      setSelectedBottleForDetail(updated);
    }
    setDetailExplanationNotice('指定されたURLの内容をもとに説明を更新しました。');
    setBottleForExplanationCorrection(null);
  };

  // 詳細画面からの相場目安再推定を確定保存
  const handleConfirmReferencePriceEstimate = async (
    proposal: ReferencePriceEstimateProposal
  ) => {
    if (!bottleForReferencePriceEstimate) return;
    const updated = applyReferencePriceEstimate(bottleForReferencePriceEstimate, proposal);
    await updateBottle(updated);
    if (selectedBottleForDetail?.id === updated.id) {
      setSelectedBottleForDetail(updated);
    }
    setDetailReferencePriceNotice('相場目安を更新しました。');
    setBottleForReferencePriceEstimate(null);
  };

  // 新規登録モーダルを開く
  const handleOpenCreate = () => {
    if (isSelectionMode) {
      handleExitSelectionMode({ restoreStatusFilter: true });
    }
    setEditingBottle(null);
    setIsFormModalOpen(true);
  };

  // フォーム送信ハンドラー（新規または更新、複数本一括・写真対応）
  const handleFormSubmit = async (
    data: CreateBottleInput | BottleRecord,
    options?: {
      quantity?: number;
      draftPhotos?: PhotoRecord[];
    }
  ) => {
    const draftPhotos = options?.draftPhotos ?? [];
    const quantity = options?.quantity ?? 1;

    if ('id' in data) {
      // 既存ボトルの更新
      await saveBottleAndPhotos(data, draftPhotos);
      if (selectedBottleForDetail?.id === data.id) {
        setSelectedBottleForDetail(data);
      }
    } else {
      // 新規登録
      if (quantity > 1) {
        // 複数本一括登録
        const batch = createBottlesBatch(data, quantity);
        await saveBottlesBatch(batch.bottles, draftPhotos, batch.photosToClone);

        // 状態に応じた一覧画面へ切り替え (PR #5 規則)
        const firstBottle = batch.bottles[0];
        if (firstBottle) {
          if (firstBottle.status === 'finished') {
            setActiveTab('finished');
            setHistorySubTab('finished');
          } else if (firstBottle.status === 'disposed') {
            setActiveTab('finished');
            setHistorySubTab('disposed');
          } else {
            setActiveTab('inventory');
          }
          setSelectedBottleForDetail(firstBottle);
        }
      } else {
        // 1本登録
        const newBottle = createNewBottle(data);
        const syncedPhotos = draftPhotos.map((p) => ({ ...p, bottleId: newBottle.id }));
        await saveBottleAndPhotos(newBottle, syncedPhotos);

        // 状態に応じた一覧画面へ切り替え (PR #5 規則)
        if (newBottle.status === 'finished') {
          setActiveTab('finished');
          setHistorySubTab('finished');
        } else if (newBottle.status === 'disposed') {
          setActiveTab('finished');
          setHistorySubTab('disposed');
        } else {
          setActiveTab('inventory');
        }
        setSelectedBottleForDetail(newBottle);
      }
    }
  };

  // 複数銘柄の一括登録ハンドラー（Gemini 配列一括取り込み）
  const handleBatchSubmit = async (
    bottlesToSave: BottleRecord[],
    photosToSave: PhotoRecord[]
  ) => {
    await saveBottlesBatch(bottlesToSave, photosToSave, []);

    // 状態に応じた一覧画面へ切り替え (PR #5 規則)
    const firstBottle = bottlesToSave[0];
    if (firstBottle) {
      if (firstBottle.status === 'finished') {
        setActiveTab('finished');
        setHistorySubTab('finished');
      } else if (firstBottle.status === 'disposed') {
        setActiveTab('finished');
        setHistorySubTab('disposed');
      } else {
        setActiveTab('inventory');
      }
      setSelectedBottleForDetail(firstBottle);
    }
  };

  return (
    <div className="min-h-screen bg-stone-100 text-stone-900 pb-24 select-none sm:select-auto">
      {/* グローバルヘッダー */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-stone-200">
        <div className="max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-base font-black text-stone-900 tracking-tight">
              sake-collection
            </h1>
            <p className="text-[11px] text-stone-500 font-medium truncate">
              {activeTab === 'inventory' && 'いま家にある酒'}
              {activeTab === 'finished' &&
                (historySubTab === 'finished' ? '飲んだ記録（時系列）' : '手放した酒')}
              {activeTab === 'settings' && 'データ管理・設定'}
            </p>
          </div>
          {activeTab === 'inventory' && !isSelectionMode && inventoryBottles.length > 0 && (
            <button
              type="button"
              onClick={() => setIsFoodPairingModalOpen(true)}
              className="min-h-touch px-3 py-1.5 bg-amber-50 hover:bg-amber-100 active:bg-amber-200/70 text-amber-950 border border-amber-200 font-bold text-xs rounded-xl transition flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <SparklesIcon className="w-4 h-4 text-amber-600 shrink-0" />
              <span>食事に合う酒を相談</span>
            </button>
          )}
        </div>
      </header>

      {/* メインエリア */}
      <main className="max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl mx-auto p-4 sm:px-6 sm:py-5 space-y-4">
        {/* エラー表示 */}
        {error && (
          <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium">
            エラー: {error}
          </div>
        )}

        {/* データゼロ時の初期案内バナー（未読込・空端末対応） */}
        {!isLoading && allBottles.length === 0 && (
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
                disabled={isRestoring}
                className="w-full min-h-[48px] bg-stone-900 hover:bg-stone-800 active:bg-black disabled:bg-stone-400 text-white font-bold text-sm py-3 px-4 rounded-xl transition flex items-center justify-center gap-2 shadow-sm"
              >
                {isRestoring ? (
                  <>
                    <ArrowPathIcon className="w-5 h-5 animate-spin" />
                    <span>{restoreProgress || 'クラウドから復元中...'}</span>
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
                onClick={handleOpenCreate}
                disabled={isRestoring}
                className="w-full min-h-touch bg-stone-100 hover:bg-stone-200 text-stone-800 font-bold text-xs py-2.5 rounded-xl border border-stone-300 transition"
              >
                最初のお酒を手入力登録する
              </button>

              <button
                type="button"
                onClick={resetWithSampleData}
                disabled={isRestoring}
                className="w-full min-h-touch bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-bold text-xs py-2.5 rounded-xl transition"
              >
                受入確認用サンプルデータを読み込む（{SAMPLE_BOTTLES.length}本）
              </button>
            </div>
          </div>
        )}

        {/* 検索・絞り込みバー（設定タブ以外で表示） */}
        {activeTab !== 'settings' && allBottles.length > 0 && (
          <SearchBar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            selectedCategory={selectedCategory}
            onCategoryChange={setSelectedCategory}
            selectedStatus={inventoryStatusFilter}
            onStatusChange={handleInventoryStatusFilterChange}
            showStatusFilter={activeTab === 'inventory'}
            showWantToBuyAgainFilter={activeTab === 'finished' && historySubTab === 'finished'}
            wantToBuyAgainOnly={wantToBuyAgainOnly}
            onToggleWantToBuyAgain={() => setWantToBuyAgainOnly((prev) => !prev)}
          />
        )}

        {/* タブコンテンツ */}
        {isLoading ? (
          <div className="py-20 text-center text-stone-400 text-sm">
            読み込み中...
          </div>
        ) : (
          <>
            {/* 1. 家にある酒（一覧：写真グリッド・まとめ表示） */}
            {activeTab === 'inventory' && (
              <div className="space-y-2.5">
                {bulkOpenNotice && !isSelectionMode && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>{bulkOpenNotice}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBulkOpenNotice(null)}
                      aria-label="通知を閉じる"
                      className="min-h-touch min-w-touch p-1.5 -mr-1.5 text-emerald-700 hover:text-emerald-950 rounded-lg hover:bg-emerald-100 transition flex items-center justify-center shrink-0"
                    >
                      <CloseIcon className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {inventoryAdjustmentNotice && !isSelectionMode && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>{inventoryAdjustmentNotice}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInventoryAdjustmentNotice(null)}
                      aria-label="本数調整の通知を閉じる"
                      className="min-h-touch min-w-touch p-1.5 -mr-1.5 text-emerald-700 hover:text-emerald-950 rounded-lg hover:bg-emerald-100 transition flex items-center justify-center shrink-0"
                    >
                      <CloseIcon className="w-4 h-4" />
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-xs text-stone-500 px-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span>
                      表示中: {filteredInventoryBottles.length}本（{inventoryGroups.length}銘柄）
                    </span>
                    {inventoryBottles.length !== filteredInventoryBottles.length && (
                      <span className="text-amber-700 font-medium">絞り込み中</span>
                    )}
                  </div>

                  {!isSelectionMode && hasUnopenedInInventory && (
                    <button
                      type="button"
                      onClick={handleEnterSelectionMode}
                      className="min-h-touch px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-xs rounded-xl transition shrink-0"
                    >
                      まとめて開封
                    </button>
                  )}
                </div>

                {isSelectionMode && (
                  <div className="p-3 bg-emerald-50/90 border border-emerald-200 rounded-2xl space-y-2">
                    <p className="text-xs font-bold text-emerald-900">
                      選択モード：未開封の瓶を選んでください（複数本グループはタップして1本ずつ選べます）
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSelectAllVisibleUnopened}
                        disabled={visibleUnopenedCount === 0}
                        className="min-h-touch px-3 py-1.5 bg-white hover:bg-emerald-100 disabled:opacity-50 border border-emerald-300 text-emerald-900 font-semibold text-xs rounded-xl transition"
                      >
                        表示中の未開封を全選択（{visibleUnopenedCount}本）
                      </button>
                      <button
                        type="button"
                        onClick={handleClearSelection}
                        disabled={effectiveSelectedBottleIds.size === 0}
                        className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 disabled:opacity-50 border border-stone-300 text-stone-700 font-semibold text-xs rounded-xl transition"
                      >
                        選択をすべて解除
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExitSelectionMode({ restoreStatusFilter: true })}
                        className="min-h-touch px-3 py-1.5 bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-xs rounded-xl transition ml-auto"
                      >
                        キャンセル
                      </button>
                    </div>
                  </div>
                )}

                <BottleGrid
                  groups={inventoryGroups}
                  photos={photos}
                  onSelectGroup={handleSelectGroup}
                  selectionMode={isSelectionMode}
                  selectedBottleIds={effectiveSelectedBottleIds}
                  emptyMessage={
                    searchQuery || selectedCategory !== 'all' || inventoryStatusFilter !== 'all'
                      ? '条件に一致するお酒がありません'
                      : '現在家にあるお酒はありません'
                  }
                />
              </div>
            )}

            {/* 2. 飲んだ記録（画面内切り替え: 飲んだ / 手放した） */}
            {activeTab === 'finished' && (
              <div className="space-y-3">
                {/* 飲んだ / 手放した 切り替えタブ */}
                <div className="grid grid-cols-2 md:max-w-md p-1 bg-stone-200/80 rounded-xl gap-1">
                  <button
                    type="button"
                    onClick={() => setHistorySubTab('finished')}
                    className={`min-h-touch py-2 text-xs font-bold rounded-lg transition ${
                      historySubTab === 'finished'
                        ? 'bg-white text-stone-900 shadow-sm'
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    飲んだ記録 ({filteredFinishedBottles.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistorySubTab('disposed')}
                    className={`min-h-touch py-2 text-xs font-bold rounded-lg transition ${
                      historySubTab === 'disposed'
                        ? 'bg-white text-stone-900 shadow-sm'
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    手放した酒 ({filteredDisposedBottles.length})
                  </button>
                </div>

                {historySubTab === 'finished' ? (
                  <BottleHistoryList
                    bottles={filteredFinishedBottles}
                    photos={photos}
                    onSelectBottle={setSelectedBottleForDetail}
                    emptyMessage={
                      finishedBottles.length === 0
                        ? '飲み切ったお酒の記録はありません'
                        : wantToBuyAgainOnly && !finishedBottles.some((b) => b.wantToBuyAgain)
                        ? '「また買いたい」印のある飲んだ記録はありません'
                        : searchQuery || selectedCategory !== 'all' || wantToBuyAgainOnly
                        ? '条件に一致するお酒がありません'
                        : '飲み切ったお酒の記録はありません'
                    }
                    type="finished"
                  />
                ) : (
                  <BottleHistoryList
                    bottles={filteredDisposedBottles}
                    photos={photos}
                    onSelectBottle={setSelectedBottleForDetail}
                    emptyMessage="手放したお酒の記録はありません"
                    type="disposed"
                  />
                )}
              </div>
            )}

            {/* 3. データ管理・設定 */}
            {activeTab === 'settings' && (
              <DataManagementView
                bottles={bottles}
                allBottles={allBottles}
                photos={photos}
                onExportBackup={exportBackup}
                onExportBackupBlob={exportBackupBlob}
                onImportBackup={importBackup}
                onResetSampleData={resetWithSampleData}
                onClearAll={clearAll}
                onSyncComplete={refresh}
              />
            )}
          </>
        )}
      </main>

      {/* 同一銘柄展開モーダルシート */}
      {activeGroupForSheet && (
        <GroupDetailSheet
          key={activeGroupForSheet.groupKey}
          group={activeGroupForSheet}
          onClose={() => {
            setSelectedGroupForSheet(null);
            setSheetAdjustmentNotice(null);
          }}
          onSelectBottle={(bottle) => {
            setDetailAdjustmentNotice(null);
            setSelectedBottleForDetail(bottle);
          }}
          selectionMode={isSelectionMode}
          selectedBottleIds={effectiveSelectedBottleIds}
          onToggleBottle={(bottle) => {
            setSelectedBottleIds((prev) => toggleBottleSelection(prev, bottle));
          }}
          onToggleAllUnopened={(group) => {
            setSelectedBottleIds((prev) => toggleGroupUnopenedSelection(prev, group));
          }}
          fullInventorySummary={activeGroupInventorySummary}
          onOpenCountAdjustment={(group) => {
            setSheetAdjustmentNotice(null);
            setInventoryAdjustmentNotice(null);
            setAdjustmentTargetGroupKey(group.groupKey);
          }}
          adjustmentNotice={sheetAdjustmentNotice}
          onDismissAdjustmentNotice={() => setSheetAdjustmentNotice(null)}
        />
      )}

      {/* まとめて開封 確認モーダル */}
      <BulkOpenConfirmModal
        isOpen={isBulkOpenConfirmOpen}
        selectedBottles={selectedBottlesForPreview}
        onClose={() => setIsBulkOpenConfirmOpen(false)}
        onConfirm={handleConfirmBulkOpen}
      />

      {/* ボトル詳細モーダル */}
      {selectedBottleForDetail && (
        <BottleDetailModal
          key={selectedBottleForDetail.id}
          bottle={selectedBottleForDetail}
          photos={photos}
          onClose={() => {
            setSelectedBottleForDetail(null);
            setDetailExplanationNotice(null);
            setDetailReferencePriceNotice(null);
            setDetailAdjustmentNotice(null);
          }}
          onEdit={handleOpenEdit}
          onDelete={async (id) => {
            await deleteBottle(id);
            setSelectedBottleForDetail(null);
            setDetailExplanationNotice(null);
            setDetailReferencePriceNotice(null);
            setDetailAdjustmentNotice(null);
          }}
          onChangeStatus={handleChangeStatus}
          onToggleWantToBuyAgain={handleToggleWantToBuyAgain}
          onOpenExplanationCorrection={(bottle) => {
            setDetailExplanationNotice(null);
            setBottleForExplanationCorrection(bottle);
          }}
          explanationNotice={detailExplanationNotice}
          onDismissExplanationNotice={() => setDetailExplanationNotice(null)}
          onOpenReferencePriceEstimate={(bottle) => {
            setDetailReferencePriceNotice(null);
            setBottleForReferencePriceEstimate(bottle);
          }}
          referencePriceNotice={detailReferencePriceNotice}
          onDismissReferencePriceNotice={() => setDetailReferencePriceNotice(null)}
          groupInventorySummary={detailGroupInventorySummary}
          onOpenCountAdjustment={
            isDetailInStock
              ? (bottle) => {
                  setDetailAdjustmentNotice(null);
                  setInventoryAdjustmentNotice(null);
                  setAdjustmentTargetGroupKey(generateGroupKey(bottle));
                }
              : undefined
          }
          adjustmentNotice={detailAdjustmentNotice}
          onDismissAdjustmentNotice={() => setDetailAdjustmentNotice(null)}
        />
      )}

      {/* 本数の直接調整モーダル */}
      <BottleCountAdjustmentModal
        isOpen={adjustmentTargetGroupKey !== null}
        groupKey={adjustmentTargetGroupKey}
        inStockBottles={adjustmentTargetInStockBottles}
        filteredCount={adjustmentTargetFilteredCount}
        historyCounts={adjustmentTargetHistoryCounts}
        onClose={() => setAdjustmentTargetGroupKey(null)}
        onConfirm={handleConfirmCountAdjustment}
      />

      {/* 説明の修正モーダル（詳細画面起点） */}
      {bottleForExplanationCorrection && (
        <ExplanationCorrectionModal
          isOpen={true}
          target={toExplanationCorrectionTarget(bottleForExplanationCorrection)}
          mode="save"
          onClose={() => setBottleForExplanationCorrection(null)}
          onConfirm={handleConfirmExplanationCorrection}
        />
      )}

      {/* 相場目安の再推定モーダル（詳細画面起点） */}
      {bottleForReferencePriceEstimate && (
        <ReferencePriceEstimateModal
          key={bottleForReferencePriceEstimate.id}
          isOpen={true}
          target={toReferencePriceEstimateTarget(bottleForReferencePriceEstimate)}
          mode="save"
          onClose={() => setBottleForReferencePriceEstimate(null)}
          onConfirm={handleConfirmReferencePriceEstimate}
        />
      )}

      {/* 食事に合うお酒の相談モーダル */}
      {isFoodPairingModalOpen && (
        <FoodPairingConsultModal
          isOpen={isFoodPairingModalOpen}
          bottles={inventoryBottles}
          onClose={() => setIsFoodPairingModalOpen(false)}
        />
      )}

      {/* ボトル登録・編集モーダル */}
      {isFormModalOpen && (
        <BottleFormModal
          key={editingBottle ? `edit-${editingBottle.id}` : 'create'}
          initialBottle={editingBottle}
          allBottles={allBottles}
          photos={photos}
          isOpen={isFormModalOpen}
          onClose={() => {
            setIsFormModalOpen(false);
            setEditingBottle(null);
          }}
          onSubmit={handleFormSubmit}
          onBatchSubmit={handleBatchSubmit}
        />
      )}

      {/* 選択モード下部アクションバー または 主要ボトムナビゲーション */}
      {isSelectionMode ? (
        <BulkOpenActionBar
          selectedCount={effectiveSelectedBottleIds.size}
          onCancel={() => handleExitSelectionMode({ restoreStatusFilter: true })}
          onProceed={() => setIsBulkOpenConfirmOpen(true)}
        />
      ) : (
        <Navigation
          activeTab={activeTab}
          isRegisterOpen={isFormModalOpen && !editingBottle}
          onSelectTab={handleSelectTab}
          onOpenCreate={handleOpenCreate}
          inventoryCount={inventoryBottles.length}
          finishedCount={finishedBottles.length}
        />
      )}
    </div>
  );
};

export default App;

import React, { useState, useMemo, useCallback } from 'react';
import { useCollection } from './storage/useCollection';
import { BottleRecord, PhotoRecord, SakeCategory, BottleStatus } from './types/sake';
import { BottleGroup, generateGroupKey, groupBottlesForDisplay, isInStockBottle } from './domain/sortAndGroup';
import { filterBottles } from './domain/searchAndFilter';
import {
  createNewBottle,
  createBottlesBatch,
  CreateBottleInput,
  resolveTabAfterCreate,
} from './domain/bottleUtils';
import {
  CountAdjustmentRequest,
  getHistoryCountsForGroup,
  getInStockBottlesForGroup,
  resolvePostCountAdjustmentView,
} from './domain/bottleCountAdjustment';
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
import { useBulkOpenSelection } from './hooks/useBulkOpenSelection';
import { useAutoSync } from './hooks/useAutoSync';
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
import { EmptyCollectionBanner } from './components/EmptyCollectionBanner';
import { SparklesIcon } from './components/Icons';
import { DismissibleBanner } from './components/DismissibleBanner';

export const App: React.FC = () => {
  const {
    bottles,
    allBottles,
    primaryPhotoMap,
    pendingRemotePhotoCountMap,
    photoCount,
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

  const handleAutoSyncComplete = useCallback(async () => {
    await refresh({ reloadPhotos: true });
  }, [refresh]);

  useAutoSync({
    enabled: !isLoading,
    onSyncComplete: handleAutoSyncComplete,
  });

  // ナビゲーションタブ
  const [activeTab, setActiveTab] = useState<TabKey>('inventory');
  // 「飲んだ記録」画面内のサブ切り替え（飲んだ / 手放した）
  const [historySubTab, setHistorySubTab] = useState<'finished' | 'disposed'>('finished');

  // 検索・絞り込み状態
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<SakeCategory | 'all'>('all');
  const [inventoryStatusFilter, setInventoryStatusFilter] = useState<BottleStatus | 'all'>('all');
  const [wantToBuyAgainOnly, setWantToBuyAgainOnly] = useState<boolean>(false);

  // モーダル・シート対象参照（ID / キー参照）と通知状態
  const [selectedGroupKeyForSheet, setSelectedGroupKeyForSheet] = useState<string | null>(null);
  const [selectedBottleIdForDetail, setSelectedBottleIdForDetail] = useState<string | null>(null);
  const [explanationCorrectionBottleId, setExplanationCorrectionBottleId] = useState<string | null>(
    null
  );
  const [detailExplanationNotice, setDetailExplanationNotice] = useState<string | null>(null);
  const [referencePriceEstimateBottleId, setReferencePriceEstimateBottleId] = useState<
    string | null
  >(null);
  const [detailReferencePriceNotice, setDetailReferencePriceNotice] = useState<string | null>(null);
  const [adjustmentTargetGroupKey, setAdjustmentTargetGroupKey] = useState<string | null>(null);
  const [inventoryAdjustmentNotice, setInventoryAdjustmentNotice] = useState<string | null>(null);
  const [sheetAdjustmentNotice, setSheetAdjustmentNotice] = useState<string | null>(null);
  const [detailAdjustmentNotice, setDetailAdjustmentNotice] = useState<string | null>(null);
  const [isFormModalOpen, setIsFormModalOpen] = useState<boolean>(false);
  const [editingBottleId, setEditingBottleId] = useState<string | null>(null);
  const [isFoodPairingModalOpen, setIsFoodPairingModalOpen] = useState<boolean>(false);

  // 1. ボトル索引と各状態ごとの分類（deleted は既に除外済み）
  const bottlesById = useMemo(() => new Map(bottles.map((b) => [b.id, b])), [bottles]);

  const inventoryBottles = useMemo(
    () => bottles.filter(isInStockBottle),
    [bottles]
  );
  const finishedBottles = useMemo(
    () => bottles.filter((b) => b.status === 'finished'),
    [bottles]
  );
  const disposedBottles = useMemo(
    () => bottles.filter((b) => b.status === 'disposed'),
    [bottles]
  );

  // 2. 検索・絞り込みの適用
  // (a) いま家にある酒
  const filteredInventoryBottles = useMemo(
    () =>
      filterBottles(inventoryBottles, {
        query: searchQuery,
        category: selectedCategory,
        status: inventoryStatusFilter,
      }),
    [inventoryBottles, searchQuery, selectedCategory, inventoryStatusFilter]
  );
  const inventoryGroups = useMemo(
    () => groupBottlesForDisplay(filteredInventoryBottles),
    [filteredInventoryBottles]
  );

  // (b) 飲んだ記録
  const filteredFinishedBottles = useMemo(
    () =>
      filterBottles(finishedBottles, {
        query: searchQuery,
        category: selectedCategory,
        wantToBuyAgainOnly,
      }),
    [finishedBottles, searchQuery, selectedCategory, wantToBuyAgainOnly]
  );

  // (c) 手放した酒
  const filteredDisposedBottles = useMemo(
    () =>
      filterBottles(disposedBottles, {
        query: searchQuery,
        category: selectedCategory,
      }),
    [disposedBottles, searchQuery, selectedCategory]
  );

  // まとめて開封（選択モード）フック
  const handleBeforeEnterSelectionMode = useCallback(() => {
    setInventoryAdjustmentNotice(null);
    setAdjustmentTargetGroupKey(null);
    setSelectedGroupKeyForSheet(null);
    setSelectedBottleIdForDetail(null);
  }, []);

  const handleAfterExitSelectionMode = useCallback(() => {
    setSelectedGroupKeyForSheet(null);
  }, []);

  const {
    isSelectionMode,
    isBulkOpenConfirmOpen,
    setIsBulkOpenConfirmOpen,
    bulkOpenNotice,
    dismissBulkOpenNotice,
    hasUnopenedInInventory,
    effectiveSelectedBottleIds,
    selectedBottlesForPreview,
    visibleUnopenedCount,
    enterSelectionMode,
    exitSelectionMode,
    clearPreviousStatusFilter,
    selectAllVisibleUnopened,
    clearSelection,
    toggleBottle,
    toggleGroupUnopened,
    confirmBulkOpen,
  } = useBulkOpenSelection({
    bottles,
    inventoryBottles,
    filteredInventoryBottles,
    inventoryStatusFilter,
    onInventoryStatusFilterChange: setInventoryStatusFilter,
    onBulkOpenBottles: bulkOpenBottles,
    onBeforeEnterSelectionMode: handleBeforeEnterSelectionMode,
    onAfterExitSelectionMode: handleAfterExitSelectionMode,
  });

  // 3. モーダル・シート対象の最新値導出
  const activeGroupForSheet = useMemo(
    () =>
      selectedGroupKeyForSheet
        ? inventoryGroups.find((g) => g.groupKey === selectedGroupKeyForSheet) ?? null
        : null,
    [selectedGroupKeyForSheet, inventoryGroups]
  );

  const activeGroupFullBottles = useMemo(
    () =>
      activeGroupForSheet
        ? getInStockBottlesForGroup(inventoryBottles, activeGroupForSheet.groupKey)
        : [],
    [activeGroupForSheet, inventoryBottles]
  );

  const activeGroupInventorySummary = useMemo(
    () =>
      activeGroupForSheet
        ? {
            total: activeGroupFullBottles.length,
            opened: activeGroupFullBottles.filter((b) => b.status === 'opened').length,
            unopened: activeGroupFullBottles.filter((b) => b.status === 'unopened').length,
          }
        : null,
    [activeGroupForSheet, activeGroupFullBottles]
  );

  const selectedBottleForDetail = useMemo(
    () => (selectedBottleIdForDetail ? bottlesById.get(selectedBottleIdForDetail) ?? null : null),
    [selectedBottleIdForDetail, bottlesById]
  );

  const isDetailInStock =
    selectedBottleForDetail !== null && isInStockBottle(selectedBottleForDetail);

  const detailGroupFullBottles = useMemo(
    () =>
      isDetailInStock && selectedBottleForDetail
        ? getInStockBottlesForGroup(inventoryBottles, generateGroupKey(selectedBottleForDetail))
        : [],
    [isDetailInStock, selectedBottleForDetail, inventoryBottles]
  );

  const detailGroupInventorySummary = useMemo(
    () =>
      isDetailInStock
        ? {
            total: detailGroupFullBottles.length,
            opened: detailGroupFullBottles.filter((b) => b.status === 'opened').length,
            unopened: detailGroupFullBottles.filter((b) => b.status === 'unopened').length,
          }
        : null,
    [isDetailInStock, detailGroupFullBottles]
  );

  const adjustmentTargetInStockBottles = useMemo(
    () =>
      adjustmentTargetGroupKey
        ? getInStockBottlesForGroup(inventoryBottles, adjustmentTargetGroupKey)
        : [],
    [adjustmentTargetGroupKey, inventoryBottles]
  );

  const adjustmentTargetFilteredCount = useMemo(
    () =>
      adjustmentTargetGroupKey
        ? getInStockBottlesForGroup(filteredInventoryBottles, adjustmentTargetGroupKey).length
        : undefined,
    [adjustmentTargetGroupKey, filteredInventoryBottles]
  );

  const adjustmentTargetHistoryCounts = useMemo(
    () =>
      adjustmentTargetGroupKey
        ? getHistoryCountsForGroup(bottles, adjustmentTargetGroupKey)
        : { finished: 0, disposed: 0 },
    [adjustmentTargetGroupKey, bottles]
  );

  const bottleForExplanationCorrection = useMemo(
    () =>
      explanationCorrectionBottleId
        ? bottlesById.get(explanationCorrectionBottleId) ?? null
        : null,
    [explanationCorrectionBottleId, bottlesById]
  );

  const explanationCorrectionTarget = useMemo(
    () =>
      bottleForExplanationCorrection
        ? toExplanationCorrectionTarget(bottleForExplanationCorrection)
        : null,
    [bottleForExplanationCorrection]
  );

  const bottleForReferencePriceEstimate = useMemo(
    () =>
      referencePriceEstimateBottleId
        ? bottlesById.get(referencePriceEstimateBottleId) ?? null
        : null,
    [referencePriceEstimateBottleId, bottlesById]
  );

  const referencePriceEstimateTarget = useMemo(
    () =>
      bottleForReferencePriceEstimate
        ? toReferencePriceEstimateTarget(bottleForReferencePriceEstimate)
        : null,
    [bottleForReferencePriceEstimate]
  );

  const editingBottle = useMemo(
    () => (editingBottleId ? bottlesById.get(editingBottleId) ?? null : null),
    [editingBottleId, bottlesById]
  );

  const handleInventoryStatusFilterChange = (status: BottleStatus | 'all') => {
    setInventoryStatusFilter(status);
    if (isSelectionMode) {
      clearPreviousStatusFilter();
    }
  };

  const handleSelectTab = (tab: TabKey) => {
    if (tab !== 'inventory' && isSelectionMode) {
      exitSelectionMode({ restoreStatusFilter: true });
    }
    setActiveTab(tab);
  };

  // グループタップ時のハンドラー（通常: 1本なら詳細/2本以上ならシート、選択モード: 未開封を1本単位で選択）
  const handleSelectGroup = (group: BottleGroup) => {
    if (isSelectionMode) {
      if (group.bottles.length === 1 && group.bottles[0]) {
        toggleBottle(group.bottles[0]);
      } else if (group.bottles.some((b) => !b.deleted && b.status === 'unopened')) {
        setSelectedGroupKeyForSheet(group.groupKey);
      }
      return;
    }

    if (group.bottles.length === 1 && group.bottles[0]) {
      setDetailAdjustmentNotice(null);
      setSelectedBottleIdForDetail(group.bottles[0].id);
    } else {
      setSheetAdjustmentNotice(null);
      setSelectedGroupKeyForSheet(group.groupKey);
    }
  };

  // 本数の直接調整を確定保存
  const handleConfirmCountAdjustment = async (request: CountAdjustmentRequest) => {
    const result = await adjustBottleCounts(request);
    setAdjustmentTargetGroupKey(null);

    const view = resolvePostCountAdjustmentView({
      groupKey: request.groupKey,
      inventoryBottles,
      filter: {
        query: searchQuery,
        category: selectedCategory,
        status: inventoryStatusFilter,
      },
      result,
      selectedGroupKeyForSheet,
      selectedBottleIdForDetail,
    });

    if (!view.keepDetailOpen) {
      setSelectedBottleIdForDetail(null);
      setDetailExplanationNotice(null);
      setDetailReferencePriceNotice(null);
      setDetailAdjustmentNotice(null);
    }

    if (!view.keepSheetOpen) {
      setSelectedGroupKeyForSheet(null);
      setSheetAdjustmentNotice(null);
    }

    if (view.noticeTarget === 'detail') {
      setDetailAdjustmentNotice(view.notice);
    } else if (view.noticeTarget === 'sheet') {
      setSheetAdjustmentNotice(view.notice);
    } else {
      setInventoryAdjustmentNotice(view.notice);
    }
  };

  // 詳細モーダルから「また買いたい」のトグル
  const handleToggleWantToBuyAgain = async (bottle: BottleRecord) => {
    const updated: BottleRecord = {
      ...bottle,
      wantToBuyAgain: !bottle.wantToBuyAgain,
      updatedAt: new Date().toISOString(),
    };
    await updateBottle(updated);
  };

  // 状態変更ハンドラー
  const handleChangeStatus = async (
    bottleId: string,
    newStatus: BottleStatus,
    dateOverride?: string | null
  ) => {
    const res = await changeBottleStatus(bottleId, newStatus, dateOverride);
    if (res && selectedGroupKeyForSheet) {
      // シート表示中の場合は閉じる
      setSelectedGroupKeyForSheet(null);
    }
    return res;
  };

  // 編集モーダルを開く
  const handleOpenEdit = (bottle: BottleRecord) => {
    setDetailExplanationNotice(null);
    setDetailReferencePriceNotice(null);
    setEditingBottleId(bottle.id);
    setIsFormModalOpen(true);
  };

  // 詳細画面からの説明修正を確定保存
  const handleConfirmExplanationCorrection = async (
    proposal: ExplanationCorrectionProposal
  ) => {
    if (!bottleForExplanationCorrection) return;
    const updated = applyExplanationCorrection(bottleForExplanationCorrection, proposal);
    await updateBottle(updated);
    setDetailExplanationNotice('指定されたURLの内容をもとに説明を更新しました。');
    setExplanationCorrectionBottleId(null);
  };

  // 詳細画面からの相場目安再推定を確定保存
  const handleConfirmReferencePriceEstimate = async (
    proposal: ReferencePriceEstimateProposal
  ) => {
    if (!bottleForReferencePriceEstimate) return;
    const updated = applyReferencePriceEstimate(bottleForReferencePriceEstimate, proposal);
    await updateBottle(updated);
    setDetailReferencePriceNotice('相場目安を更新しました。');
    setReferencePriceEstimateBottleId(null);
  };

  // 新規登録モーダルを開く
  const handleOpenCreate = () => {
    if (isSelectionMode) {
      exitSelectionMode({ restoreStatusFilter: true });
    }
    setEditingBottleId(null);
    setIsFormModalOpen(true);
  };

  // 新規・一括登録後の画面遷移と詳細表示 (PR #5 規則)
  const navigateAfterRegister = (bottle: BottleRecord) => {
    const nextTab = resolveTabAfterCreate(bottle.status);
    setActiveTab(nextTab.activeTab);
    if (nextTab.historySubTab) {
      setHistorySubTab(nextTab.historySubTab);
    }
    setSelectedBottleIdForDetail(bottle.id);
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
    } else if (quantity > 1) {
      // 複数本一括登録
      const batch = createBottlesBatch(data, quantity);
      await saveBottlesBatch(batch.bottles, draftPhotos, batch.photosToClone);
      if (batch.bottles[0]) {
        navigateAfterRegister(batch.bottles[0]);
      }
    } else {
      // 1本登録
      const newBottle = createNewBottle(data);
      const syncedPhotos = draftPhotos.map((p) => ({ ...p, bottleId: newBottle.id }));
      await saveBottleAndPhotos(newBottle, syncedPhotos);
      navigateAfterRegister(newBottle);
    }
  };

  // 複数銘柄の一括登録ハンドラー（Gemini 配列一括取り込み）
  const handleBatchSubmit = async (
    bottlesToSave: BottleRecord[],
    photosToSave: PhotoRecord[]
  ) => {
    await saveBottlesBatch(bottlesToSave, photosToSave, []);
    if (bottlesToSave[0]) {
      navigateAfterRegister(bottlesToSave[0]);
    }
  };

  return (
    <div className="min-h-screen bg-stone-100 text-stone-900 pb-24 select-none sm:select-auto">
      {/* グローバルヘッダー */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur-sm border-b border-stone-200">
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
          <EmptyCollectionBanner
            onSyncComplete={refresh}
            onOpenCreate={handleOpenCreate}
            onResetSampleData={resetWithSampleData}
          />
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
                  <DismissibleBanner
                    message={bulkOpenNotice}
                    onDismiss={dismissBulkOpenNotice}
                    dismissAriaLabel="通知を閉じる"
                    className="p-3"
                  />
                )}

                {inventoryAdjustmentNotice && !isSelectionMode && (
                  <DismissibleBanner
                    message={inventoryAdjustmentNotice}
                    onDismiss={() => setInventoryAdjustmentNotice(null)}
                    dismissAriaLabel="本数調整の通知を閉じる"
                    className="p-3"
                  />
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
                      onClick={enterSelectionMode}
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
                        onClick={selectAllVisibleUnopened}
                        disabled={visibleUnopenedCount === 0}
                        className="min-h-touch px-3 py-1.5 bg-white hover:bg-emerald-100 disabled:opacity-50 border border-emerald-300 text-emerald-900 font-semibold text-xs rounded-xl transition"
                      >
                        表示中の未開封を全選択（{visibleUnopenedCount}本）
                      </button>
                      <button
                        type="button"
                        onClick={clearSelection}
                        disabled={effectiveSelectedBottleIds.size === 0}
                        className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 disabled:opacity-50 border border-stone-300 text-stone-700 font-semibold text-xs rounded-xl transition"
                      >
                        選択をすべて解除
                      </button>
                      <button
                        type="button"
                        onClick={() => exitSelectionMode({ restoreStatusFilter: true })}
                        className="min-h-touch px-3 py-1.5 bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-xs rounded-xl transition ml-auto"
                      >
                        キャンセル
                      </button>
                    </div>
                  </div>
                )}

                <BottleGrid
                  groups={inventoryGroups}
                  primaryPhotoMap={primaryPhotoMap}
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
                        ? 'bg-white text-stone-900 shadow-xs'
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
                        ? 'bg-white text-stone-900 shadow-xs'
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    手放した酒 ({filteredDisposedBottles.length})
                  </button>
                </div>

                {historySubTab === 'finished' ? (
                  <BottleHistoryList
                    bottles={filteredFinishedBottles}
                    primaryPhotoMap={primaryPhotoMap}
                    onSelectBottle={(bottle) => setSelectedBottleIdForDetail(bottle.id)}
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
                    primaryPhotoMap={primaryPhotoMap}
                    onSelectBottle={(bottle) => setSelectedBottleIdForDetail(bottle.id)}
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
                photoCount={photoCount}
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
            setSelectedGroupKeyForSheet(null);
            setSheetAdjustmentNotice(null);
          }}
          onSelectBottle={(bottle) => {
            setDetailAdjustmentNotice(null);
            setSelectedBottleIdForDetail(bottle.id);
          }}
          selectionMode={isSelectionMode}
          selectedBottleIds={effectiveSelectedBottleIds}
          onToggleBottle={toggleBottle}
          onToggleAllUnopened={toggleGroupUnopened}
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
        onConfirm={confirmBulkOpen}
      />

      {/* ボトル詳細モーダル */}
      {selectedBottleForDetail && (
        <BottleDetailModal
          key={selectedBottleForDetail.id}
          bottle={selectedBottleForDetail}
          primaryPhotoMap={primaryPhotoMap}
          pendingRemotePhotoCount={pendingRemotePhotoCountMap.get(selectedBottleForDetail.id) ?? 0}
          onClose={() => {
            setSelectedBottleIdForDetail(null);
            setDetailExplanationNotice(null);
            setDetailReferencePriceNotice(null);
            setDetailAdjustmentNotice(null);
          }}
          onEdit={handleOpenEdit}
          onDelete={async (id) => {
            await deleteBottle(id);
            setSelectedBottleIdForDetail(null);
            setDetailExplanationNotice(null);
            setDetailReferencePriceNotice(null);
            setDetailAdjustmentNotice(null);
          }}
          onChangeStatus={handleChangeStatus}
          onToggleWantToBuyAgain={handleToggleWantToBuyAgain}
          onOpenExplanationCorrection={(bottle) => {
            setDetailExplanationNotice(null);
            setExplanationCorrectionBottleId(bottle.id);
          }}
          explanationNotice={detailExplanationNotice}
          onDismissExplanationNotice={() => setDetailExplanationNotice(null)}
          onOpenReferencePriceEstimate={(bottle) => {
            setDetailReferencePriceNotice(null);
            setReferencePriceEstimateBottleId(bottle.id);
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
      {explanationCorrectionTarget && (
        <ExplanationCorrectionModal
          isOpen={true}
          target={explanationCorrectionTarget}
          mode="save"
          onClose={() => setExplanationCorrectionBottleId(null)}
          onConfirm={handleConfirmExplanationCorrection}
        />
      )}

      {/* 相場目安の再推定モーダル（詳細画面起点） */}
      {bottleForReferencePriceEstimate && referencePriceEstimateTarget && (
        <ReferencePriceEstimateModal
          key={`reference-price-${bottleForReferencePriceEstimate.id}`}
          isOpen={true}
          target={referencePriceEstimateTarget}
          mode="save"
          onClose={() => setReferencePriceEstimateBottleId(null)}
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
      {isFormModalOpen && (editingBottleId === null || editingBottle !== null) && (
        <BottleFormModal
          key={editingBottle ? `edit-${editingBottle.id}` : 'create'}
          initialBottle={editingBottle}
          allBottles={allBottles}
          primaryPhotoMap={primaryPhotoMap}
          pendingRemotePhotoCount={
            editingBottle ? (pendingRemotePhotoCountMap.get(editingBottle.id) ?? 0) : 0
          }
          isOpen={isFormModalOpen}
          onClose={() => {
            setIsFormModalOpen(false);
            setEditingBottleId(null);
          }}
          onSubmit={handleFormSubmit}
          onBatchSubmit={handleBatchSubmit}
        />
      )}

      {/* 選択モード下部アクションバー または 主要ボトムナビゲーション */}
      {isSelectionMode ? (
        <BulkOpenActionBar
          selectedCount={effectiveSelectedBottleIds.size}
          onCancel={() => exitSelectionMode({ restoreStatusFilter: true })}
          onProceed={() => setIsBulkOpenConfirmOpen(true)}
        />
      ) : (
        <Navigation
          activeTab={activeTab}
          isRegisterOpen={isFormModalOpen && editingBottleId === null}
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

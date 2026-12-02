import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { BottleRecord } from '../types/sake';
import {
  CountAdjustmentRemovalMode,
  CountAdjustmentRequest,
  CountAdjustmentTargetOverrides,
  DEFAULT_REMOVAL_MODE,
  MIN_TOTAL_COUNT,
  getMaxAllowedTotalCount,
  resolveCountAdjustmentTargets,
} from '../domain/bottleCountAdjustment';
import { getTodayDateString } from '../domain/bottleUtils';
import { validateBulkOpenedDate } from '../domain/bulkOpen';
import { hasVintageYearCategory } from '../domain/categories';
import { formatYen } from '../utils/format';
import { CategoryBadge, StatusBadge } from './Badge';
import { CloseIcon, CheckIcon, ChevronDownIcon } from './Icons';
import { ModalShell } from './ModalShell';

export interface BottleCountAdjustmentModalProps {
  isOpen: boolean;
  groupKey: string | null;
  /** 常に実在庫全件（フィルタ前）から抽出した当該 groupKey のボトル群 */
  inStockBottles: BottleRecord[];
  /** 一覧絞り込み条件に合致している同銘柄の現在表示本数 */
  filteredCount?: number;
  /** 同一 groupKey の未削除履歴件数 */
  historyCounts: { finished: number; disposed: number };
  onClose: () => void;
  onConfirm: (request: CountAdjustmentRequest) => Promise<void>;
}

type SelectionCategoryKey =
  | 'removeOpened'
  | 'removeUnopened'
  | 'openExisting'
  | 'revertToUnopened';

const REMOVAL_MODE_OPTIONS: Array<{
  value: CountAdjustmentRemovalMode;
  label: string;
  shortLabel: string;
}> = [
  { value: 'finished', label: '飲み切り（飲んだ記録へ）', shortLabel: '飲み切り' },
  { value: 'disposed', label: '手放した', shortLabel: '手放した' },
  { value: 'delete', label: '削除（記録を残さない）', shortLabel: '削除' },
];

export const BottleCountAdjustmentModal: React.FC<BottleCountAdjustmentModalProps> = ({
  isOpen,
  groupKey,
  inStockBottles,
  filteredCount,
  historyCounts,
  onClose,
  onConfirm,
}) => {
  const initialTotal = inStockBottles.length;
  const initialOpened = useMemo(
    () => inStockBottles.filter((b) => b.status === 'opened').length,
    [inStockBottles]
  );

  const latestCountsRef = useRef<{ total: number; opened: number }>({
    total: initialTotal,
    opened: initialOpened,
  });
  latestCountsRef.current = { total: initialTotal, opened: initialOpened };

  const [baselineCounts, setBaselineCounts] = useState<{ total: number; opened: number }>({
    total: initialTotal,
    opened: initialOpened,
  });
  const [targetTotal, setTargetTotal] = useState<number>(initialTotal);
  const [targetOpened, setTargetOpened] = useState<number>(initialOpened);
  const [removalMode, setRemovalMode] =
    useState<CountAdjustmentRemovalMode>(DEFAULT_REMOVAL_MODE);
  const [openedDateInput, setOpenedDateInput] = useState<string>(getTodayDateString());
  const [removalDateInput, setRemovalDateInput] = useState<string>(getTodayDateString());
  const [customOverrides, setCustomOverrides] = useState<CountAdjustmentTargetOverrides>({});
  const [expandedOverrides, setExpandedOverrides] = useState<
    Partial<Record<SelectionCategoryKey, boolean>>
  >({});
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const resetFormToCurrentCounts = useCallback((total: number, opened: number) => {
    setBaselineCounts({ total, opened });
    setTargetTotal(total);
    setTargetOpened(opened);
    setRemovalMode(DEFAULT_REMOVAL_MODE);
    setOpenedDateInput(getTodayDateString());
    setRemovalDateInput(getTodayDateString());
    setCustomOverrides({});
    setExpandedOverrides({});
    setIsSubmitting(false);
    setErrorMessage(null);
  }, []);

  const activeInitKey = isOpen && groupKey ? groupKey : null;
  const prevInitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeInitKey === null) {
      prevInitKeyRef.current = null;
      return;
    }
    if (prevInitKeyRef.current !== activeInitKey) {
      prevInitKeyRef.current = activeInitKey;
      resetFormToCurrentCounts(latestCountsRef.current.total, latestCountsRef.current.opened);
    }
  }, [activeInitKey, resetFormToCurrentCounts]);

  const hasInventoryChangedWhileOpen =
    isOpen &&
    !isSubmitting &&
    (initialTotal !== baselineCounts.total || initialOpened !== baselineCounts.opened);

  const maxAllowedTotal = getMaxAllowedTotalCount(initialTotal);
  const safeTargetTotal = Math.max(MIN_TOTAL_COUNT, Math.min(maxAllowedTotal, targetTotal));
  const safeTargetOpened = Math.max(0, Math.min(safeTargetTotal, targetOpened));

  const selectionPreview = useMemo(() => {
    if (!isOpen || inStockBottles.length === 0) return null;
    try {
      return resolveCountAdjustmentTargets(inStockBottles, {
        targetTotal: safeTargetTotal,
        targetOpened: safeTargetOpened,
        removalMode,
        targetOverrides: customOverrides,
      });
    } catch {
      return resolveCountAdjustmentTargets(inStockBottles, {
        targetTotal: safeTargetTotal,
        targetOpened: safeTargetOpened,
        removalMode,
      });
    }
  }, [isOpen, inStockBottles, safeTargetTotal, safeTargetOpened, removalMode, customOverrides]);

  const canRenderContent = Boolean(isOpen && groupKey && inStockBottles.length > 0 && selectionPreview);
  const isEmptyWhileOpen = Boolean(isOpen && groupKey && inStockBottles.length === 0);

  const representative = inStockBottles[0];
  const vintageYear =
    representative && hasVintageYearCategory(representative.category)
      ? (representative.categoryAttributes as { vintageYear?: number | null }).vintageYear ?? null
      : null;

  const deltas = selectionPreview?.deltas ?? {
    addUnopenedCount: 0,
    addOpenedCount: 0,
    openExistingCount: 0,
    revertToUnopenedCount: 0,
    removeOpenedCount: 0,
    removeUnopenedCount: 0,
  };
  const targetUnopened = safeTargetTotal - safeTargetOpened;
  const hasChanges = safeTargetTotal !== initialTotal || safeTargetOpened !== initialOpened;

  const hasOpenIncrease = deltas.openExistingCount + deltas.addOpenedCount > 0;
  const removeCount = deltas.removeOpenedCount + deltas.removeUnopenedCount;
  const hasRemove = removeCount > 0;

  const openedDateValidation = hasOpenIncrease
    ? validateBulkOpenedDate(openedDateInput)
    : { valid: true, normalizedDate: null };
  const removalDateValidation =
    hasRemove && (removalMode === 'finished' || removalMode === 'disposed')
      ? validateBulkOpenedDate(removalDateInput)
      : { valid: true, normalizedDate: null };

  const selectedRemoveOpenedIds =
    customOverrides.removeOpenedIds ?? selectionPreview?.removeOpenedIds ?? [];
  const selectedRemoveUnopenedIds =
    customOverrides.removeUnopenedIds ?? selectionPreview?.removeUnopenedIds ?? [];
  const selectedOpenExistingIds =
    customOverrides.openExistingIds ?? selectionPreview?.openExistingIds ?? [];
  const selectedRevertToUnopenedIds =
    customOverrides.revertToUnopenedIds ?? selectionPreview?.revertToUnopenedIds ?? [];

  const isTargetSelectionCountComplete =
    selectedRemoveOpenedIds.length === deltas.removeOpenedCount &&
    selectedRemoveUnopenedIds.length === deltas.removeUnopenedCount &&
    selectedOpenExistingIds.length === deltas.openExistingCount &&
    selectedRevertToUnopenedIds.length === deltas.revertToUnopenedCount;

  const canSubmit =
    !isSubmitting &&
    !hasInventoryChangedWhileOpen &&
    hasChanges &&
    openedDateValidation.valid &&
    removalDateValidation.valid &&
    isTargetSelectionCountComplete;

  const resetSelectionState = () => {
    setCustomOverrides({});
    setExpandedOverrides({});
    setErrorMessage(null);
  };

  const handleStepTotal = (delta: number) => {
    const nextTotal = Math.max(
      MIN_TOTAL_COUNT,
      Math.min(maxAllowedTotal, safeTargetTotal + delta)
    );
    const nextOpened = Math.min(safeTargetOpened, nextTotal);
    setTargetTotal(nextTotal);
    setTargetOpened(nextOpened);
    resetSelectionState();
  };

  const handleStepOpened = (delta: number) => {
    const nextOpened = Math.max(0, Math.min(safeTargetTotal, safeTargetOpened + delta));
    setTargetOpened(nextOpened);
    resetSelectionState();
  };

  const handleChangeRemovalMode = (mode: CountAdjustmentRemovalMode) => {
    setRemovalMode(mode);
    resetSelectionState();
  };

  const updateOverrideSelection = (
    key: SelectionCategoryKey,
    neededCount: number,
    bottleId: string,
    currentSelected: string[]
  ) => {
    const overrideKeyMap: Record<SelectionCategoryKey, keyof CountAdjustmentTargetOverrides> = {
      removeOpened: 'removeOpenedIds',
      removeUnopened: 'removeUnopenedIds',
      openExisting: 'openExistingIds',
      revertToUnopened: 'revertToUnopenedIds',
    };
    const overrideKey = overrideKeyMap[key];

    let nextIds: string[];
    if (neededCount === 1) {
      nextIds = [bottleId];
    } else if (currentSelected.includes(bottleId)) {
      nextIds = currentSelected.filter((id) => id !== bottleId);
    } else if (currentSelected.length < neededCount) {
      nextIds = [...currentSelected, bottleId];
    } else {
      return;
    }

    setCustomOverrides((prev) => ({
      ...prev,
      [overrideKey]: nextIds,
    }));
  };

  const handleSubmit = async () => {
    if (!canSubmit || !groupKey) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const targetOverrides: CountAdjustmentTargetOverrides = {};
      if (deltas.removeOpenedCount > 0) {
        targetOverrides.removeOpenedIds = selectedRemoveOpenedIds;
      }
      if (deltas.removeUnopenedCount > 0) {
        targetOverrides.removeUnopenedIds = selectedRemoveUnopenedIds;
      }
      if (deltas.openExistingCount > 0) {
        targetOverrides.openExistingIds = selectedOpenExistingIds;
      }
      if (deltas.revertToUnopenedCount > 0) {
        targetOverrides.revertToUnopenedIds = selectedRevertToUnopenedIds;
      }

      await onConfirm({
        groupKey,
        targetTotal: safeTargetTotal,
        targetOpened: safeTargetOpened,
        removalMode: hasRemove ? removalMode : undefined,
        openedDate: hasOpenIncrease ? openedDateValidation.normalizedDate : undefined,
        removalDate:
          hasRemove && (removalMode === 'finished' || removalMode === 'disposed')
            ? removalDateValidation.normalizedDate
            : undefined,
        targetOverrides,
        expectedCurrentTotal: baselineCounts.total,
        expectedCurrentOpened: baselineCounts.opened,
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : '本数の調整に失敗しました。もう一度お試しください。'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const removalShortLabel =
    REMOVAL_MODE_OPTIONS.find((opt) => opt.value === removalMode)?.shortLabel ?? '飲み切り';

  const previewItems: string[] = [];
  if (deltas.addUnopenedCount > 0) {
    previewItems.push(`新規ボトルを ${deltas.addUnopenedCount}本 追加（未開封）`);
  }
  if (deltas.addOpenedCount > 0) {
    previewItems.push(`新規ボトルを ${deltas.addOpenedCount}本 追加（開封済み）`);
  }
  if (deltas.openExistingCount > 0) {
    previewItems.push(`既存の未開封 ${deltas.openExistingCount}本 を開封済みに変更`);
  }
  if (deltas.revertToUnopenedCount > 0) {
    previewItems.push(`既存の開封済み ${deltas.revertToUnopenedCount}本 を未開封に戻す`);
  }
  if (deltas.removeOpenedCount > 0) {
    previewItems.push(`既存の開封済み ${deltas.removeOpenedCount}本 を${removalShortLabel}にする`);
  }
  if (deltas.removeUnopenedCount > 0) {
    previewItems.push(`既存の未開封 ${deltas.removeUnopenedCount}本 を${removalShortLabel}にする`);
  }

  const openedBottles = inStockBottles.filter((b) => b.status === 'opened');
  const unopenedBottles = inStockBottles.filter((b) => b.status === 'unopened');

  const historyNoticeParts: string[] = [];
  if (historyCounts.finished > 0) {
    historyNoticeParts.push(`飲み切り ${historyCounts.finished}本`);
  }
  if (historyCounts.disposed > 0) {
    historyNoticeParts.push(`手放した ${historyCounts.disposed}本`);
  }

  const targetSelectors: Array<{
    key: SelectionCategoryKey;
    title: string;
    neededCount: number;
    pool: BottleRecord[];
    selectedIds: string[];
    pairedExcludedIds: ReadonlySet<string>;
    pairedExcludedLabel: string;
    autoExpand: boolean;
  }> = [];

  if (selectionPreview && deltas.removeOpenedCount > 0 && deltas.removeOpenedCount < openedBottles.length) {
    targetSelectors.push({
      key: 'removeOpened',
      title: `${removalShortLabel}にする開封済みボトル`,
      neededCount: deltas.removeOpenedCount,
      pool: openedBottles,
      selectedIds: selectedRemoveOpenedIds,
      pairedExcludedIds: new Set(selectedRevertToUnopenedIds),
      pairedExcludedLabel: '未開封戻し対象',
      autoExpand: selectionPreview.hasDifferences.removeOpened,
    });
  }
  if (selectionPreview && deltas.removeUnopenedCount > 0 && deltas.removeUnopenedCount < unopenedBottles.length) {
    targetSelectors.push({
      key: 'removeUnopened',
      title: `${removalShortLabel}にする未開封ボトル`,
      neededCount: deltas.removeUnopenedCount,
      pool: unopenedBottles,
      selectedIds: selectedRemoveUnopenedIds,
      pairedExcludedIds: new Set(selectedOpenExistingIds),
      pairedExcludedLabel: '開封対象',
      autoExpand: selectionPreview.hasDifferences.removeUnopened,
    });
  }
  if (selectionPreview && deltas.openExistingCount > 0 && deltas.openExistingCount < unopenedBottles.length) {
    targetSelectors.push({
      key: 'openExisting',
      title: '開封済みにする未開封ボトル',
      neededCount: deltas.openExistingCount,
      pool: unopenedBottles,
      selectedIds: selectedOpenExistingIds,
      pairedExcludedIds: new Set(selectedRemoveUnopenedIds),
      pairedExcludedLabel: `${removalShortLabel}対象`,
      autoExpand: selectionPreview.hasDifferences.openExisting,
    });
  }
  if (selectionPreview && deltas.revertToUnopenedCount > 0 && deltas.revertToUnopenedCount < openedBottles.length) {
    targetSelectors.push({
      key: 'revertToUnopened',
      title: '未開封に戻す開封済みボトル',
      neededCount: deltas.revertToUnopenedCount,
      pool: openedBottles,
      selectedIds: selectedRevertToUnopenedIds,
      pairedExcludedIds: new Set(selectedRemoveOpenedIds),
      pairedExcludedLabel: `${removalShortLabel}対象`,
      autoExpand: selectionPreview.hasDifferences.revertToUnopened,
    });
  }

  let submitButtonLabel = '変更を保存';
  if (!hasChanges) {
    submitButtonLabel = '変更がありません';
  } else if (isSubmitting) {
    submitButtonLabel = '保存中...';
  } else if (hasRemove && removalMode === 'delete') {
    submitButtonLabel = `変更を保存（${removeCount}本を削除）`;
  } else if (hasRemove) {
    submitButtonLabel = `変更を保存（${removeCount}本を${removalShortLabel}へ）`;
  }

  return (
    <ModalShell
      isOpen={canRenderContent || isEmptyWhileOpen}
      onClose={onClose}
      ariaLabel="本数の調整"
      zLayer="nested"
      variant="sheet"
      closeDisabled={isSubmitting}
      panelClassName="bg-white w-full max-w-md sm:max-w-lg rounded-t-3xl sm:rounded-3xl max-h-[88vh] max-h-[88dvh] flex flex-col shadow-2xl overflow-hidden"
    >
      {canRenderContent && representative && selectionPreview ? (
        <>
        {/* ヘッダー */}
        <div className="p-4 sm:p-5 border-b border-stone-200 flex items-start justify-between gap-3 bg-stone-50 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap mb-1">
              <CategoryBadge category={representative.category} />
              {vintageYear !== null && (
                <span className="text-[11px] font-semibold text-stone-600 bg-stone-200 px-2 py-0.5 rounded">
                  {vintageYear}年
                </span>
              )}
              {representative.volumeMl !== null && (
                <span className="text-xs text-stone-500 font-medium">
                  {representative.volumeMl}ml
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold text-stone-900 leading-tight">
              本数の調整
            </h2>
            <p className="text-xs font-semibold text-stone-700 mt-0.5 line-clamp-2">
              {representative.name}
            </p>
            {filteredCount !== undefined && filteredCount !== initialTotal && (
              <p className="text-[11px] text-amber-700 mt-1">
                ※ 絞り込み条件にかかわらず、この銘柄の在庫全体（全{initialTotal}本）を表示しています。
              </p>
            )}
            {historyNoticeParts.length > 0 && (
              <p className="text-[11px] text-stone-500 mt-0.5">
                ※ 履歴の{historyNoticeParts.join('・')}は所持本数に含みません。
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="閉じる"
            className="min-h-touch min-w-touch p-2 -mr-2 -mt-1 text-stone-400 hover:text-stone-700 disabled:opacity-40 transition flex items-center justify-center rounded-full hover:bg-stone-200 shrink-0"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        {/* スクロールコンテンツ */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          {hasInventoryChangedWhileOpen && (
            <div
              role="alert"
              className="p-3.5 bg-amber-50 border border-amber-300 rounded-2xl space-y-2.5 text-xs text-amber-950"
            >
              <p className="font-medium leading-relaxed">
                同期などにより、この銘柄の現在の在庫数が変更されました（開いた時点: 全
                {baselineCounts.total}本・開封{baselineCounts.opened}本 → 最新: 全{initialTotal}
                本・開封{initialOpened}本）。最新の在庫数でやり直してください。
              </p>
              <button
                type="button"
                onClick={() => resetFormToCurrentCounts(initialTotal, initialOpened)}
                className="min-h-touch px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl transition"
              >
                最新の在庫数でやり直す
              </button>
            </div>
          )}

          {/* 数値ステッパー領域 */}
          <div className="bg-stone-50 p-4 rounded-2xl border border-stone-200 space-y-3">
            {/* 行1: 持っている本数 */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-bold text-stone-900">持っている本数</div>
                <div className="text-xs text-stone-500">現在 {initialTotal}本</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleStepTotal(-1)}
                  disabled={isSubmitting || safeTargetTotal <= MIN_TOTAL_COUNT}
                  aria-label="持っている本数を減らす"
                  className="min-h-touch min-w-touch w-11 h-11 rounded-xl border border-stone-300 bg-white hover:bg-stone-100 active:bg-stone-200 disabled:opacity-40 disabled:cursor-not-allowed text-lg font-bold text-stone-800 flex items-center justify-center transition"
                >
                  −
                </button>
                <span
                  aria-live="polite"
                  className="w-10 text-center text-xl font-black text-stone-900 tabular-nums"
                >
                  {safeTargetTotal}
                </span>
                <button
                  type="button"
                  onClick={() => handleStepTotal(1)}
                  disabled={isSubmitting || safeTargetTotal >= maxAllowedTotal}
                  aria-label="持っている本数を増やす"
                  className="min-h-touch min-w-touch w-11 h-11 rounded-xl border border-stone-300 bg-white hover:bg-stone-100 active:bg-stone-200 disabled:opacity-40 disabled:cursor-not-allowed text-lg font-bold text-stone-800 flex items-center justify-center transition"
                >
                  ＋
                </button>
              </div>
            </div>

            <div className="border-t border-stone-200" />

            {/* 行2: うち開封済み */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-bold text-stone-900">うち開封済み</div>
                <div className="text-xs text-stone-500">現在 {initialOpened}本</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleStepOpened(-1)}
                  disabled={isSubmitting || safeTargetOpened <= 0}
                  aria-label="開封済みの本数を減らす"
                  className="min-h-touch min-w-touch w-11 h-11 rounded-xl border border-stone-300 bg-white hover:bg-stone-100 active:bg-stone-200 disabled:opacity-40 disabled:cursor-not-allowed text-lg font-bold text-stone-800 flex items-center justify-center transition"
                >
                  −
                </button>
                <span
                  aria-live="polite"
                  className="w-10 text-center text-xl font-black text-emerald-700 tabular-nums"
                >
                  {safeTargetOpened}
                </span>
                <button
                  type="button"
                  onClick={() => handleStepOpened(1)}
                  disabled={isSubmitting || safeTargetOpened >= safeTargetTotal}
                  aria-label="開封済みの本数を増やす"
                  className="min-h-touch min-w-touch w-11 h-11 rounded-xl border border-stone-300 bg-white hover:bg-stone-100 active:bg-stone-200 disabled:opacity-40 disabled:cursor-not-allowed text-lg font-bold text-stone-800 flex items-center justify-center transition"
                >
                  ＋
                </button>
              </div>
            </div>

            <div className="pt-2 border-t border-stone-200 text-xs text-stone-600 font-medium">
              変更後の内訳：未開封 {targetUnopened}本 ／ 開封済み {safeTargetOpened}本（合計{' '}
              {safeTargetTotal}本）
            </div>
          </div>

          {/* 変更内容プレビュー */}
          {hasChanges && previewItems.length > 0 && (
            <div className="bg-amber-50/60 border border-amber-200 rounded-2xl p-3.5 space-y-1.5">
              <div className="text-xs font-bold text-amber-900">変更内容</div>
              <ul className="space-y-1 text-xs text-amber-950 list-disc list-inside">
                {previewItems.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {/* 開封増時の開封日入力 */}
          {hasOpenIncrease && (
            <div className="bg-stone-50 p-3.5 rounded-2xl border border-stone-200 space-y-2.5">
              <label
                htmlFor="count-adj-opened-date"
                className="block text-xs font-bold text-stone-700"
              >
                開封日（空欄可）
              </label>
              <input
                id="count-adj-opened-date"
                type="date"
                value={openedDateInput}
                onChange={(e) => setOpenedDateInput(e.target.value)}
                disabled={isSubmitting}
                className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm text-stone-900 disabled:bg-stone-100"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setOpenedDateInput(getTodayDateString())}
                  disabled={isSubmitting}
                  className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold rounded-lg transition disabled:opacity-50"
                >
                  今日にする
                </button>
                <button
                  type="button"
                  onClick={() => setOpenedDateInput('')}
                  disabled={isSubmitting}
                  className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold rounded-lg transition disabled:opacity-50"
                >
                  日付を空欄にする
                </button>
              </div>
              {!openedDateValidation.valid ? (
                <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 p-2 rounded-lg">
                  {openedDateValidation.error}
                </p>
              ) : (
                <p className="text-[11px] text-stone-600">
                  {openedDateValidation.normalizedDate
                    ? `新しく開封済みになるボトルに開封日「${openedDateValidation.normalizedDate}」を設定します。`
                    : '開封日は未設定（空欄）として開封済みにします。'}
                </p>
              )}
            </div>
          )}

          {/* 本数減少時の扱いセレクタ・日付・警告 */}
          {hasRemove && (
            <div className="bg-stone-50 p-3.5 rounded-2xl border border-stone-200 space-y-3">
              <div className="text-xs font-bold text-stone-700">
                減らした {removeCount}本の扱い
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {REMOVAL_MODE_OPTIONS.map((opt) => {
                  const isActive = removalMode === opt.value;
                  const activeClass =
                    opt.value === 'delete'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-stone-900 text-white border-stone-900';
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleChangeRemovalMode(opt.value)}
                      disabled={isSubmitting}
                      aria-pressed={isActive}
                      className={`min-h-touch px-2.5 py-2 rounded-xl text-xs font-bold border transition text-center ${
                        isActive
                          ? activeClass
                          : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {(removalMode === 'finished' || removalMode === 'disposed') && (
                <div className="space-y-2 pt-1">
                  <label
                    htmlFor="count-adj-removal-date"
                    className="block text-xs font-medium text-stone-700"
                  >
                    {removalMode === 'finished' ? '飲み切り日（空欄可）' : '手放した日（空欄可）'}
                  </label>
                  <input
                    id="count-adj-removal-date"
                    type="date"
                    value={removalDateInput}
                    onChange={(e) => setRemovalDateInput(e.target.value)}
                    disabled={isSubmitting}
                    className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm text-stone-900 disabled:bg-stone-100"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setRemovalDateInput(getTodayDateString())}
                      disabled={isSubmitting}
                      className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold rounded-lg transition disabled:opacity-50"
                    >
                      今日にする
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemovalDateInput('')}
                      disabled={isSubmitting}
                      className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold rounded-lg transition disabled:opacity-50"
                    >
                      日付を空欄にする
                    </button>
                  </div>
                  {!removalDateValidation.valid && (
                    <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 p-2 rounded-lg">
                      {removalDateValidation.error}
                    </p>
                  )}
                </div>
              )}

              {removalMode === 'delete' && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 space-y-1">
                  <p className="font-bold">
                    削除されたボトルと紐づく写真は復元できません。
                  </p>
                  {selectionPreview.deletedWithIndividualInfoCount > 0 && (
                    <p>
                      対象のうち {selectionPreview.deletedWithIndividualInfoCount}本
                      には購入情報・メモ・または「また買いたい」印が記録されています。
                    </p>
                  )}
                </div>
              )}

              {safeTargetTotal === 0 && (
                <p
                  className={`p-2.5 rounded-xl text-xs font-medium border ${
                    removalMode === 'delete'
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {removalMode === 'delete'
                    ? '所持本数が 0本 になるため、この銘柄の在庫がすべて削除されます（復元できません）。'
                    : '所持本数が 0本 になるため、この銘柄は「いま家にある酒」一覧から外れます。'}
                </p>
              )}
            </div>
          )}

          {/* 未開封戻し時の開封日クリア注意 */}
          {selectionPreview.revertedWithOpenedDateCount > 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 font-medium">
              未開封に戻すボトル（{selectionPreview.revertedWithOpenedDateCount}
              本）の開封日はクリア（未設定）になります。
            </div>
          )}

          {/* 対象ボトルの確認・差し替えセクション */}
          {targetSelectors.map((selector) => {
            const isExpanded = expandedOverrides[selector.key] ?? selector.autoExpand;
            const isCountOk = selector.selectedIds.length === selector.neededCount;

            return (
              <div
                key={selector.key}
                className="bg-stone-50 rounded-2xl border border-stone-200 overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedOverrides((prev) => ({
                      ...prev,
                      [selector.key]: !isExpanded,
                    }))
                  }
                  aria-expanded={isExpanded}
                  className="w-full min-h-touch px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-stone-100 transition"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-stone-800">{selector.title}</div>
                    <div className="text-[11px] text-stone-500">
                      {selector.pool.length}本中 {selector.selectedIds.length}本を選択（必要:{' '}
                      {selector.neededCount}本）
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 text-xs font-semibold text-stone-600">
                    <span>{isExpanded ? '閉じる' : '対象を確認・変更'}</span>
                    <ChevronDownIcon
                      className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                    />
                  </div>
                </button>

                {isExpanded && (
                  <div className="p-3 pt-1 space-y-2 border-t border-stone-200">
                    {!isCountOk && (
                      <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 p-2 rounded-lg">
                        対象をちょうど {selector.neededCount}本 選択してください（現在{' '}
                        {selector.selectedIds.length}本）。
                      </p>
                    )}

                    {selector.pool.map((bottle, idx) => {
                      const isSelected = selector.selectedIds.includes(bottle.id);
                      const isExcludedByPaired = selector.pairedExcludedIds.has(bottle.id);
                      const isDisabled =
                        isSubmitting ||
                        isExcludedByPaired ||
                        (selector.neededCount > 1 &&
                          !isSelected &&
                          selector.selectedIds.length >= selector.neededCount);

                      return (
                        <button
                          key={bottle.id}
                          type="button"
                          disabled={isDisabled}
                          aria-pressed={isSelected}
                          onClick={() =>
                            updateOverrideSelection(
                              selector.key,
                              selector.neededCount,
                              bottle.id,
                              selector.selectedIds
                            )
                          }
                          className={`w-full min-h-touch p-2.5 rounded-xl border text-left transition flex items-start gap-2.5 ${
                            isExcludedByPaired
                              ? 'bg-stone-100 border-stone-200 opacity-55 cursor-not-allowed'
                              : isSelected
                              ? 'bg-emerald-50/80 border-emerald-600 ring-1 ring-emerald-600'
                              : 'bg-white border-stone-200 hover:border-stone-400 disabled:opacity-50'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                              isSelected
                                ? 'bg-emerald-600 text-white'
                                : 'bg-white border-2 border-stone-400 text-transparent'
                            }`}
                          >
                            <CheckIcon className="w-3.5 h-3.5" />
                          </span>

                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[11px] font-bold text-stone-400">
                                #{idx + 1}
                              </span>
                              <StatusBadge status={bottle.status} />
                              {isExcludedByPaired && (
                                <span className="text-[10px] font-semibold text-stone-500 bg-stone-200 px-1.5 py-0.5 rounded">
                                  {selector.pairedExcludedLabel}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-stone-600 flex flex-wrap gap-x-2.5 gap-y-0.5">
                              <span>
                                購入日: {bottle.purchaseInfo.purchaseDate ?? '未入力'}
                              </span>
                              {bottle.purchaseInfo.purchasePriceYen !== null && (
                                <span>
                                  価格: {formatYen(bottle.purchaseInfo.purchasePriceYen)}
                                </span>
                              )}
                              {bottle.openedDate && <span>開封日: {bottle.openedDate}</span>}
                            </div>
                            {bottle.tastingNote && (
                              <p className="text-[11px] text-stone-500 line-clamp-1">
                                メモ: {bottle.tastingNote}
                              </p>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* エラー表示 */}
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium">
              {errorMessage}
            </div>
          )}
        </div>

        {/* フッター */}
        <div className="p-3 sm:p-4 bg-stone-50 border-t border-stone-200 flex gap-2.5 sm:justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="w-1/3 sm:w-auto sm:px-5 min-h-touch bg-stone-200 hover:bg-stone-300 disabled:opacity-50 text-stone-800 font-semibold text-sm rounded-xl transition"
          >
            キャンセル
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className={`w-2/3 sm:w-auto sm:min-w-[200px] sm:px-5 min-h-touch font-bold text-sm rounded-xl shadow-sm transition flex items-center justify-center gap-1.5 disabled:bg-stone-300 disabled:text-stone-500 ${
              hasRemove && removalMode === 'delete'
                ? 'bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white'
                : 'bg-stone-900 hover:bg-stone-800 active:bg-black text-white'
            }`}
          >
            <CheckIcon className="w-4 h-4" />
            <span>{submitButtonLabel}</span>
          </button>
        </div>
        </>
      ) : isEmptyWhileOpen ? (
        <>
          <div className="p-4 sm:p-5 border-b border-stone-200 flex items-center justify-between gap-3 bg-stone-50 shrink-0">
            <h2 className="text-lg font-bold text-stone-900 leading-tight">本数の調整</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="閉じる"
              className="min-h-touch min-w-touch p-2 -mr-2 text-stone-400 hover:text-stone-700 transition flex items-center justify-center rounded-full hover:bg-stone-200 shrink-0"
            >
              <CloseIcon className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 text-sm text-stone-700 leading-relaxed">
            同期などにより、この銘柄の在庫がなくなったため本数を調整できません。
          </div>
          <div className="p-3 sm:p-4 bg-stone-50 border-t border-stone-200 flex justify-end shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="min-h-touch px-5 bg-stone-900 hover:bg-stone-800 text-white font-bold text-sm rounded-xl transition"
            >
              閉じる
            </button>
          </div>
        </>
      ) : null}
    </ModalShell>
  );
};

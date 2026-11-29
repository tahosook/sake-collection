import React from 'react';
import { BottleGroup } from '../domain/sortAndGroup';
import {
  getGroupSelectionSummary,
  isBottleBulkOpenEligible,
} from '../domain/bulkOpen';
import { BottleRecord } from '../types/sake';
import { StatusBadge, CategoryBadge } from './Badge';
import { calculateOpenedDays } from '../domain/bottleUtils';
import { CloseIcon, ChevronRightIcon, CheckIcon } from './Icons';

const EMPTY_SELECTED_IDS = new Set<string>();

export interface GroupDetailSheetProps {
  group: BottleGroup | null;
  onClose: () => void;
  onSelectBottle: (bottle: BottleRecord) => void;
  selectionMode?: boolean;
  selectedBottleIds?: ReadonlySet<string>;
  onToggleBottle?: (bottle: BottleRecord) => void;
  onToggleAllUnopened?: (group: BottleGroup) => void;
  fullInventorySummary?: {
    total: number;
    opened: number;
    unopened: number;
  } | null;
  onOpenCountAdjustment?: (group: BottleGroup) => void;
  adjustmentNotice?: string | null;
  onDismissAdjustmentNotice?: () => void;
}

export const GroupDetailSheet: React.FC<GroupDetailSheetProps> = ({
  group,
  onClose,
  onSelectBottle,
  selectionMode = false,
  selectedBottleIds = EMPTY_SELECTED_IDS,
  onToggleBottle,
  onToggleAllUnopened,
  fullInventorySummary,
  onOpenCountAdjustment,
  adjustmentNotice,
  onDismissAdjustmentNotice,
}) => {
  if (!group) return null;

  const selectionSummary = selectionMode
    ? getGroupSelectionSummary(group, selectedBottleIds)
    : null;

  const fallbackOpened = group.bottles.filter((b) => b.status === 'opened').length;
  const fallbackUnopened = group.bottles.length - fallbackOpened;
  const inventorySummary = fullInventorySummary ?? {
    total: group.bottles.length,
    opened: fallbackOpened,
    unopened: fallbackUnopened,
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4 transition-opacity overflow-hidden sm:overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="同一銘柄の個別一覧"
    >
      <div className="bg-white w-full max-w-lg md:max-w-xl rounded-t-3xl sm:rounded-3xl max-h-[85vh] max-h-[85dvh] flex flex-col shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6 duration-200">
        {/* シートヘッダー */}
        <div className="p-4 sm:p-5 border-b border-stone-200 flex items-start justify-between gap-3 bg-stone-50 shrink-0">
          <div>
            <div className="flex items-center gap-2 mb-1.5 flex-wrap">
              <CategoryBadge category={group.category} />
              {group.vintageYear !== null && (
                <span className="text-xs font-semibold text-stone-600 bg-stone-200 px-2 py-0.5 rounded">
                  {group.vintageYear}年
                </span>
              )}
              {group.volumeMl !== null && (
                <span className="text-xs text-stone-500 font-medium">
                  {group.volumeMl}ml
                </span>
              )}
              <span className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                全{group.bottles.length}本
              </span>
            </div>
            <h2 className="text-lg font-bold text-stone-900 leading-tight">
              {group.name}
            </h2>
            <p className="text-xs text-stone-500 mt-1">
              {selectionMode
                ? '開封済みにする個体を選択してください（未開封のみ選択できます）'
                : '確認したい個体を選択してください（1本ずつ詳細を表示できます）'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="min-h-touch min-w-touch p-2 -mr-2 -mt-1 text-stone-400 hover:text-stone-700 transition flex items-center justify-center rounded-full hover:bg-stone-200"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        {/* 通常モード時: 在庫サマリー＋本数直接調整入口バー */}
        {!selectionMode && onOpenCountAdjustment && (
          <div className="px-4 py-2.5 bg-amber-50/70 border-b border-amber-200 flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-stone-800">
              所持 {inventorySummary.total}本（開封済み {inventorySummary.opened}本・未開封{' '}
              {inventorySummary.unopened}本）
            </span>
            <button
              type="button"
              onClick={() => onOpenCountAdjustment(group)}
              className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-800 text-xs font-bold rounded-xl transition shrink-0"
            >
              本数を調整
            </button>
          </div>
        )}

        {/* 通常モード時: 調整完了通知バナー */}
        {!selectionMode && adjustmentNotice && (
          <div className="mx-4 mt-3 p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{adjustmentNotice}</span>
            </div>
            {onDismissAdjustmentNotice && (
              <button
                type="button"
                onClick={onDismissAdjustmentNotice}
                aria-label="本数調整の通知を閉じる"
                className="min-h-touch min-w-touch p-1 text-emerald-700 hover:text-emerald-950 rounded-lg hover:bg-emerald-100 transition flex items-center justify-center shrink-0"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        {/* 選択モード時: グループ内未開封の一括選択・解除バー */}
        {selectionMode && selectionSummary && selectionSummary.unopenedCount >= 2 && onToggleAllUnopened && (
          <div className="px-4 py-2.5 bg-emerald-50/70 border-b border-emerald-200 flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-emerald-900">
              未開封 {selectionSummary.unopenedCount}本中 {selectionSummary.selectedCount}本を選択中
            </span>
            <button
              type="button"
              onClick={() => onToggleAllUnopened(group)}
              className="min-h-touch px-3 py-1.5 bg-white hover:bg-emerald-100 border border-emerald-300 text-emerald-800 text-xs font-bold rounded-lg transition"
            >
              {selectionSummary.isAllUnopenedSelected
                ? 'この銘柄の選択を解除'
                : '未開封をすべて選択'}
            </button>
          </div>
        )}

        {/* 個体リスト */}
        <div className="p-4 pb-8 sm:pb-4 space-y-3 overflow-y-auto flex-1">
          {group.bottles.map((bottle, index) => {
            const openedDays = calculateOpenedDays(bottle);
            const isEligible = isBottleBulkOpenEligible(bottle);
            const isSelected = selectionMode && isEligible && selectedBottleIds.has(bottle.id);

            const rowClass = !selectionMode
              ? 'border-stone-200 hover:border-stone-400 bg-white hover:bg-stone-50/80 active:scale-[0.99]'
              : !isEligible
              ? 'border-stone-200 bg-stone-50 opacity-55 cursor-not-allowed'
              : isSelected
              ? 'border-emerald-600 bg-emerald-50/70 ring-1 ring-emerald-600 active:scale-[0.99]'
              : 'border-stone-200 hover:border-stone-400 bg-white hover:bg-stone-50/80 active:scale-[0.99]';

            return (
              <button
                key={bottle.id}
                type="button"
                disabled={selectionMode && !isEligible}
                aria-pressed={selectionMode && isEligible ? isSelected : undefined}
                onClick={() => {
                  if (selectionMode) {
                    if (isEligible) {
                      onToggleBottle?.(bottle);
                    }
                    return;
                  }
                  onSelectBottle(bottle);
                }}
                className={`w-full min-h-touch text-left p-3.5 rounded-2xl border transition flex items-center justify-between gap-3 shadow-sm ${rowClass}`}
              >
                {selectionMode && (
                  <div className="shrink-0" aria-hidden="true">
                    {isEligible ? (
                      <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center transition ${
                          isSelected
                            ? 'bg-emerald-600 text-white'
                            : 'bg-white border-2 border-stone-400 text-transparent'
                        }`}
                      >
                        <CheckIcon className="w-4 h-4" />
                      </span>
                    ) : (
                      <span className="w-6 h-6 rounded-full flex items-center justify-center bg-stone-200 border border-stone-300" />
                    )}
                  </div>
                )}

                <div className="space-y-1.5 flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-stone-400">
                      #{index + 1}
                    </span>
                    <StatusBadge status={bottle.status} />
                    {bottle.status === 'opened' && bottle.openedDate && openedDays !== null && (
                      <span className="text-xs text-emerald-700 font-semibold bg-emerald-50 px-2 py-0.5 rounded">
                        開封から{openedDays}日
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-stone-600 flex flex-wrap gap-x-3 gap-y-1">
                    {bottle.purchaseInfo.purchaseDate && (
                      <span>購入日: {bottle.purchaseInfo.purchaseDate}</span>
                    )}
                    {bottle.purchaseInfo.purchasePriceYen !== null && (
                      <span>購入価格: ¥{bottle.purchaseInfo.purchasePriceYen.toLocaleString()}</span>
                    )}
                    {bottle.openedDate && (
                      <span>開封日: {bottle.openedDate}</span>
                    )}
                  </div>

                  {bottle.tastingNote && (
                    <p className="text-xs text-stone-500 italic line-clamp-1">
                      メモ: {bottle.tastingNote}
                    </p>
                  )}
                </div>

                {!selectionMode ? (
                  <div className="text-stone-400 shrink-0">
                    <ChevronRightIcon className="w-5 h-5" />
                  </div>
                ) : !isEligible ? (
                  <span className="text-[11px] font-semibold text-stone-400 shrink-0">
                    開封済み（対象外）
                  </span>
                ) : isSelected ? (
                  <span className="text-xs font-bold text-emerald-700 shrink-0">
                    選択中
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* シートフッター */}
        <div className="p-3 bg-stone-50 border-t border-stone-200 text-center md:flex md:justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="w-full md:w-auto md:min-w-[140px] md:px-6 min-h-touch bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-sm rounded-xl transition"
          >
            {selectionMode ? '完了' : '閉じる'}
          </button>
        </div>
      </div>
    </div>
  );
};

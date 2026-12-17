import React from 'react';
import { BottleGroup, summarizeGroupReferencePrice } from '../domain/sortAndGroup';
import { GroupSelectionSummary } from '../domain/bulkOpen';
import { PhotoRecord } from '../types/sake';
import { formatYen } from '../utils/format';
import { StatusBadge, GroupCountBadge, CategoryBadge } from './Badge';
import { BottlePlaceholderIcon, CheckIcon } from './Icons';

export interface BottleCardProps {
  group: BottleGroup;
  photo?: PhotoRecord;
  onClick: (group: BottleGroup) => void;
  selectionMode?: boolean;
  selectionSummary?: GroupSelectionSummary;
}

export const BottleCard: React.FC<BottleCardProps> = ({
  group,
  photo,
  onClick,
  selectionMode = false,
  selectionSummary,
}) => {
  const isSelectable = selectionMode ? (selectionSummary?.isSelectable ?? false) : true;
  const isSingle = group.bottles.length === 1;
  const selectedCount = selectionSummary?.selectedCount ?? 0;
  const unopenedCount = selectionSummary?.unopenedCount ?? 0;
  const isSelected = selectionMode && selectedCount > 0;
  const referencePriceSummary = summarizeGroupReferencePrice(group.bottles);

  const buttonStateClass = !selectionMode
    ? 'border-stone-200 hover:border-stone-400 active:scale-[0.98]'
    : !isSelectable
    ? 'border-stone-200 opacity-50 cursor-not-allowed'
    : isSelected
    ? 'border-emerald-600 ring-2 ring-emerald-600 hover:border-emerald-700 active:scale-[0.98]'
    : 'border-stone-200 hover:border-stone-400 active:scale-[0.98]';

  return (
    <button
      type="button"
      onClick={() => {
        if (!isSelectable) return;
        onClick(group);
      }}
      disabled={selectionMode && !isSelectable}
      aria-pressed={selectionMode && isSingle && isSelectable ? isSelected : undefined}
      className={`flex flex-col text-left bg-white rounded-2xl overflow-hidden border shadow-xs hover:shadow-sm transition w-full min-h-touch group ${buttonStateClass}`}
    >
      {/* 写真エリアまたはプレースホルダー */}
      <div className="relative aspect-[3/4] w-full bg-stone-100 overflow-hidden flex items-center justify-center">
        {photo ? (
          <img
            src={photo.dataUrl}
            alt={group.name}
            className="w-full h-full object-cover object-[50%_90%]"
            loading="lazy"
          />
        ) : (
          <div className="flex flex-col items-center justify-center text-stone-400 p-4 text-center">
            <BottlePlaceholderIcon className="w-12 h-12 stroke-[1.25] text-stone-300" />
            <span className="text-[11px] font-medium text-stone-500 mt-1 line-clamp-1">
              {group.name}
            </span>
          </div>
        )}

        {/* 選択時の淡いオーバーレイ */}
        {isSelected && (
          <div className="absolute inset-0 bg-emerald-500/10 pointer-events-none" />
        )}

        {/* 状態バッジ (左上) */}
        <div className="absolute top-2 left-2 flex gap-1 items-center">
          <StatusBadge status={group.priorityStatus} className="shadow-xs" />
        </div>

        {/* 右上表示: 通常モードは本数バッジ、選択モードは選択状態インジケータ */}
        {!selectionMode && group.bottles.length >= 2 && (
          <div className="absolute top-2 right-2">
            <GroupCountBadge count={group.bottles.length} />
          </div>
        )}

        {selectionMode && isSelectable && isSingle && (
          <div className="absolute top-2 right-2">
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center shadow-xs transition ${
                isSelected
                  ? 'bg-emerald-600 text-white'
                  : 'bg-white/90 border-2 border-stone-400 text-transparent'
              }`}
              aria-hidden="true"
            >
              <CheckIcon className="w-4 h-4" />
            </span>
          </div>
        )}

        {selectionMode && isSelectable && !isSingle && (
          <div className="absolute top-2 right-2">
            {selectedCount > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-600 text-white shadow-xs">
                <CheckIcon className="w-3.5 h-3.5" />
                <span>
                  {selectedCount}/{unopenedCount}選択
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-white/95 text-stone-700 border border-stone-300 shadow-xs">
                未開封{unopenedCount}本
              </span>
            )}
          </div>
        )}
      </div>

      {/* テキスト・属性エリア */}
      <div className="p-3 flex-1 flex flex-col justify-between space-y-1.5">
        <div>
          <div className="flex items-center gap-1.5 flex-wrap mb-1">
            <CategoryBadge category={group.category} />
            {group.vintageYear !== null && (
              <span className="text-[11px] font-semibold text-stone-600 bg-stone-100 px-1.5 py-0.5 rounded-sm">
                {group.vintageYear}年
              </span>
            )}
            {group.volumeMl !== null && (
              <span className="text-[11px] text-stone-500">
                {group.volumeMl}ml
              </span>
            )}
          </div>
          <h3 className="font-bold text-stone-900 text-sm leading-snug line-clamp-2">
            {group.name}
          </h3>
          {referencePriceSummary && (
            <p className="mt-1 text-[11px] leading-tight text-stone-600 font-medium tabular-nums">
              {referencePriceSummary.kind === 'single'
                ? `相場目安 ${formatYen(referencePriceSummary.priceYen)}`
                : `${formatYen(referencePriceSummary.minPriceYen)}〜${formatYen(referencePriceSummary.maxPriceYen)}`}
            </p>
          )}
        </div>

        {/* 複数本グループ / 選択モード時の補助ラベル */}
        {!selectionMode && group.bottles.length >= 2 && (
          <div className="pt-1 text-[11px] text-amber-700 font-medium">
            全{group.bottles.length}本（タップして展開）
          </div>
        )}

        {selectionMode && !isSelectable && (
          <div className="pt-1 text-[11px] text-stone-400 font-medium">
            開封済み（対象外）
          </div>
        )}

        {selectionMode && isSelectable && !isSingle && (
          <div className="pt-1 text-[11px] text-emerald-700 font-medium">
            {unopenedCount === 1
              ? selectedCount > 0
                ? '1本を選択中'
                : '未開封1本（タップして選択）'
              : selectedCount > 0
              ? `未開封${unopenedCount}本中 ${selectedCount}本を選択中`
              : `未開封${unopenedCount}本（タップして選択）`}
          </div>
        )}
      </div>
    </button>
  );
};

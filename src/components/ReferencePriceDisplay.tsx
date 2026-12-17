import React from 'react';
import { ReferencePriceInfo } from '../types/sake';
import { formatYen } from '../utils/format';
import { ReferencePriceBasisBadge } from './Badge';

export interface ReferencePriceDisplayProps {
  referencePrice: ReferencePriceInfo | null;
  variant?: 'card' | 'compact';
  tone?: 'amber' | 'stone';
  emptyText?: string;
}

/**
 * 相場目安（金額・根拠区分バッジ・取得日・推測根拠/補足メモ）の共通表示コンポーネント
 */
export const ReferencePriceDisplay: React.FC<ReferencePriceDisplayProps> = ({
  referencePrice,
  variant = 'card',
  tone = 'amber',
  emptyText = '相場目安データはありません',
}) => {
  if (!referencePrice) {
    if (variant === 'compact') return null;
    return (
      <p className={`text-xs text-stone-400 ${tone === 'stone' ? 'py-1 italic' : ''}`}>
        {emptyText}
      </p>
    );
  }

  const hasPrice =
    referencePrice.estimatedPriceYen !== null &&
    referencePrice.estimatedPriceYen !== undefined;
  const isInferred = hasPrice && referencePrice.estimationBasis === 'inferred';

  if (variant === 'compact') {
    if (!hasPrice || referencePrice.estimatedPriceYen === null) {
      return null;
    }
    return (
      <div className="text-xs text-stone-700 bg-stone-100/80 px-2.5 py-1.5 rounded-lg space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-bold">
            {isInferred ? '相場目安（推測）:' : '相場目安:'}
          </span>
          <span className="font-semibold text-stone-900">
            {formatYen(referencePrice.estimatedPriceYen)}
          </span>
          <ReferencePriceBasisBadge basis={referencePrice.estimationBasis} />
          {referencePrice.fetchedDate && (
            <span className="text-[11px] text-stone-500">
              （取得日: {referencePrice.fetchedDate}）
            </span>
          )}
        </div>
        {referencePrice.note && (
          <div
            className={
              isInferred
                ? 'text-[11px] text-orange-950 bg-orange-50/80 border border-orange-200/70 rounded-sm px-2 py-1'
                : 'text-[11px] text-stone-500'
            }
          >
            {isInferred ? (
              <>
                <span className="font-semibold">根拠: </span>
                <span>{referencePrice.note}</span>
              </>
            ) : (
              <span>※{referencePrice.note}</span>
            )}
          </div>
        )}
      </div>
    );
  }

  const isStone = tone === 'stone';
  const containerTextClass = isStone ? 'text-stone-700' : 'text-amber-900';
  const labelClass = isStone ? 'text-stone-500' : 'text-amber-700';
  const priceTextClass = isStone ? 'text-stone-900' : 'text-amber-950';
  const inferredBoxClass = isStone
    ? 'text-xs text-stone-800 bg-white border border-stone-200 rounded-lg px-2.5 py-1.5 leading-relaxed'
    : 'text-xs text-amber-950 bg-orange-50/80 border border-orange-200/80 rounded-lg px-2.5 py-1.5 leading-relaxed';
  const inferredTitleClass = isStone ? 'font-semibold' : 'font-semibold text-orange-900';
  const noteClass = isStone
    ? 'text-[11px] text-stone-500 italic'
    : 'text-[11px] text-amber-800 italic';

  return (
    <div className={`space-y-1.5 text-xs ${containerTextClass}`}>
      <div>
        <span className={`${labelClass} block`}>
          {isInferred ? '推測相場:' : '推定相場:'}
        </span>
        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
          <span className={`text-sm font-bold ${priceTextClass}`}>
            {referencePrice.estimatedPriceYen !== null
              ? formatYen(referencePrice.estimatedPriceYen)
              : '未取得'}
          </span>
          {hasPrice && (
            <ReferencePriceBasisBadge basis={referencePrice.estimationBasis} />
          )}
        </div>
      </div>
      <div>
        <span className={`${labelClass} block`}>取得日:</span>
        <span className="font-medium">
          {referencePrice.fetchedDate ?? '未記録'}
        </span>
      </div>
      {isInferred ? (
        <div className={inferredBoxClass}>
          <span className={inferredTitleClass}>推測根拠: </span>
          <span>{referencePrice.note || '未記載'}</span>
        </div>
      ) : (
        referencePrice.note && (
          <div className={noteClass}>
            補足: {referencePrice.note}
          </div>
        )
      )}
    </div>
  );
};

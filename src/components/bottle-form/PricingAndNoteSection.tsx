import React from 'react';
import { ReferencePriceBasis } from '../../types/sake';
import { BOTTLE_TEXT_MAX_LENGTHS } from '../../domain/validation';
import { DismissibleBanner } from '../DismissibleBanner';
import { SparklesIcon } from '../Icons';

export interface PricingAndNoteSectionProps {
  estimatedPriceYen: string;
  fetchedDate: string;
  estimationBasis: ReferencePriceBasis | '';
  referencePriceNote: string;
  purchaseDate: string;
  purchasePlace: string;
  purchasePriceYen: string;
  tastingNote: string;
  wantToBuyAgain: boolean;
  quantity: number;
  isEditing: boolean;
  appliedNotice: string | null;
  onDismissAppliedNotice: () => void;
  onOpenReferencePriceEstimate: () => void;
  onEstimatedPriceYenChange: (value: string) => void;
  onFetchedDateChange: (value: string) => void;
  onEstimationBasisChange: (value: ReferencePriceBasis | '') => void;
  onReferencePriceNoteChange: (value: string) => void;
  onPurchaseDateChange: (value: string) => void;
  onPurchasePlaceChange: (value: string) => void;
  onPurchasePriceYenChange: (value: string) => void;
  onTastingNoteChange: (value: string) => void;
  onWantToBuyAgainChange: (checked: boolean) => void;
  onQuantityChange: (quantity: number) => void;
}

/**
 * 相場目安・購入情報・感想メモ・また買いたい・登録本数入力セクション
 */
export const PricingAndNoteSection: React.FC<PricingAndNoteSectionProps> = ({
  estimatedPriceYen,
  fetchedDate,
  estimationBasis,
  referencePriceNote,
  purchaseDate,
  purchasePlace,
  purchasePriceYen,
  tastingNote,
  wantToBuyAgain,
  quantity,
  isEditing,
  appliedNotice,
  onDismissAppliedNotice,
  onOpenReferencePriceEstimate,
  onEstimatedPriceYenChange,
  onFetchedDateChange,
  onEstimationBasisChange,
  onReferencePriceNoteChange,
  onPurchaseDateChange,
  onPurchasePlaceChange,
  onPurchasePriceYenChange,
  onTastingNoteChange,
  onWantToBuyAgainChange,
  onQuantityChange,
}) => {
  return (
    <>
      <div className="p-3.5 bg-amber-50/70 rounded-2xl border border-amber-200 space-y-3">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-xs font-bold text-amber-900">相場目安（市場参考値・任意）</h3>
            <p className="text-[11px] text-amber-800">
              ※購入価格とは構造上完全に分離されています。Gemini 相談で取得または手入力可能。
            </p>
          </div>
          {isEditing && (
            <button
              type="button"
              onClick={onOpenReferencePriceEstimate}
              className="min-h-touch px-3 py-1.5 bg-white hover:bg-amber-100/70 border border-amber-300 text-amber-900 text-xs font-bold rounded-xl transition inline-flex items-center gap-1.5 shrink-0"
            >
              <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />
              <span>
                {estimatedPriceYen.trim() === '' ? '相場目安を調べる' : '相場目安を再推定'}
              </span>
            </button>
          )}
        </div>

        {appliedNotice && (
          <DismissibleBanner
            message={appliedNotice}
            onDismiss={onDismissAppliedNotice}
            dismissAriaLabel="相場目安反映の通知を閉じる"
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-amber-900 mb-1">
              推定相場（円・税込目安）
            </label>
            <input
              type="number"
              value={estimatedPriceYen}
              onChange={(e) => onEstimatedPriceYenChange(e.target.value)}
              placeholder="例: 1800"
              min="0"
              className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-sm outline-hidden"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-amber-900 mb-1">
              取得日
            </label>
            <input
              type="date"
              value={fetchedDate}
              onChange={(e) => onFetchedDateChange(e.target.value)}
              className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-amber-900 mb-1">
            推定の根拠区分
          </label>
          <select
            value={estimationBasis}
            disabled={estimatedPriceYen.trim() === ''}
            onChange={(e) => {
              const val = e.target.value;
              onEstimationBasisChange(
                val === 'market' || val === 'inferred' ? val : ''
              );
            }}
            className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-sm outline-hidden disabled:bg-amber-50/50 disabled:text-stone-400 disabled:cursor-not-allowed"
          >
            <option value="">未指定</option>
            <option value="market">販売情報ベース（国内販売価格より）</option>
            <option value="inferred">根拠から推測（定価・類似銘柄等）</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-amber-900 mb-1">
            {estimationBasis === 'inferred' ? '推測の根拠（一言）' : '相場の補足メモ'}
          </label>
          <input
            type="text"
            value={referencePriceNote}
            onChange={(e) => onReferencePriceNoteChange(e.target.value)}
            maxLength={BOTTLE_TEXT_MAX_LENGTHS.generalText}
            placeholder={
              estimationBasis === 'inferred'
                ? '例: 720ml メーカー希望小売価格（税込定価）から推測'
                : '例: 720ml 国内酒販店の税込実売目安、公式通販価格など'
            }
            className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-xs outline-hidden"
          />
        </div>
      </div>

      <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
        <h3 className="text-xs font-bold text-stone-700">購入情報（任意）</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">
              購入日
            </label>
            <input
              type="date"
              value={purchaseDate}
              onChange={(e) => onPurchaseDateChange(e.target.value)}
              className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">
              購入価格（円）
            </label>
            <input
              type="number"
              value={purchasePriceYen}
              onChange={(e) => onPurchasePriceYenChange(e.target.value)}
              placeholder="例: 3500"
              min="0"
              className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-600 mb-1">
            購入場所・店舗
          </label>
          <input
            type="text"
            value={purchasePlace}
            onChange={(e) => onPurchasePlaceChange(e.target.value)}
            placeholder="例: 地元の酒販店、やまや"
            maxLength={BOTTLE_TEXT_MAX_LENGTHS.generalText}
            className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
          />
        </div>
      </div>

      <div className="space-y-3">
        <div>
          <label className="block text-xs font-bold text-stone-700 mb-1">
            感想・メモ（任意）
          </label>
          <textarea
            value={tastingNote}
            onChange={(e) => onTastingNoteChange(e.target.value)}
            placeholder="味わいや飲んだ際の感想、合わせたい料理など"
            maxLength={BOTTLE_TEXT_MAX_LENGTHS.tastingNote}
            rows={2}
            className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
          />
        </div>

        <div className="flex items-center gap-2">
          <label className="min-h-touch flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={wantToBuyAgain}
              onChange={(e) => onWantToBuyAgainChange(e.target.checked)}
              className="w-5 h-5 rounded-sm text-stone-900 focus:ring-0 border-stone-300 cursor-pointer"
            />
            <span className="text-sm font-semibold text-stone-800">
              また買いたい（お気に入りに登録）
            </span>
          </label>
        </div>
      </div>

      {!isEditing && (
        <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-stone-700">登録本数</h3>
              <p className="text-[11px] text-stone-500">
                同じ銘柄を複数本同時に登録できます（各ボトル独立管理）
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={quantity <= 1}
                onClick={() => onQuantityChange(Math.max(1, quantity - 1))}
                className="min-h-touch min-w-touch p-2 bg-white border border-stone-300 hover:bg-stone-100 disabled:opacity-40 rounded-xl font-bold text-sm flex items-center justify-center transition"
                aria-label="本数を1減らす"
              >
                −
              </button>
              <span className="w-8 text-center text-sm font-bold text-stone-900">
                {quantity}
              </span>
              <button
                type="button"
                disabled={quantity >= 10}
                onClick={() => onQuantityChange(Math.min(10, quantity + 1))}
                className="min-h-touch min-w-touch p-2 bg-white border border-stone-300 hover:bg-stone-100 disabled:opacity-40 rounded-xl font-bold text-sm flex items-center justify-center transition"
                aria-label="本数を1増やす"
              >
                ＋
              </button>
            </div>
          </div>
          {quantity > 1 && (
            <p className="text-[11px] text-amber-800 bg-amber-50 p-2 rounded-lg font-medium">
              ※同じ内容で {quantity} 本のボトルを一括登録します。写真は各ボトルに個別に複製されます。
            </p>
          )}
        </div>
      )}
    </>
  );
};

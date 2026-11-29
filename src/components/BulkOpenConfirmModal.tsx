import React, { useState, useEffect } from 'react';
import { BottleRecord } from '../types/sake';
import { getTodayDateString } from '../domain/bottleUtils';
import { validateBulkOpenedDate } from '../domain/bulkOpen';
import { hasVintageYearCategory } from '../domain/categories';
import { CategoryBadge } from './Badge';
import { CloseIcon, CheckIcon } from './Icons';

export interface BulkOpenConfirmModalProps {
  isOpen: boolean;
  selectedBottles: BottleRecord[];
  onClose: () => void;
  onConfirm: (openedDate: string | null) => Promise<void>;
}

export const BulkOpenConfirmModal: React.FC<BulkOpenConfirmModalProps> = ({
  isOpen,
  selectedBottles,
  onClose,
  onConfirm,
}) => {
  const [openedDateInput, setOpenedDateInput] = useState<string>(getTodayDateString());
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setOpenedDateInput(getTodayDateString());
      setIsSubmitting(false);
      setErrorMessage(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const dateValidation = validateBulkOpenedDate(openedDateInput);
  const canSubmit = !isSubmitting && dateValidation.valid && selectedBottles.length > 0;

  const handleConfirm = async () => {
    if (!canSubmit) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      await onConfirm(dateValidation.normalizedDate);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : '開封済みへの変更に失敗しました。もう一度お試しください。'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-4 overflow-hidden sm:overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="まとめて開封の確認"
    >
      <div className="bg-white w-full max-w-md sm:max-w-lg rounded-3xl max-h-[85vh] max-h-[85dvh] flex flex-col shadow-2xl overflow-hidden animate-in fade-in duration-200">
        {/* ヘッダー */}
        <div className="p-4 sm:p-5 border-b border-stone-200 flex items-start justify-between gap-3 bg-stone-50 shrink-0">
          <div>
            <h2 className="text-lg font-bold text-stone-900 leading-tight">
              まとめて開封済みへ変更
            </h2>
            <p className="text-xs text-stone-600 mt-1">
              選択した <span className="font-bold text-stone-900">{selectedBottles.length}本</span>{' '}
              を「開封済み」に変更します。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="閉じる"
            className="min-h-touch min-w-touch p-2 -mr-2 -mt-1 text-stone-400 hover:text-stone-700 disabled:opacity-40 transition flex items-center justify-center rounded-full hover:bg-stone-200"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        {/* スクロール領域 */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          {/* 開封日一括指定エリア */}
          <div className="bg-stone-50 p-3.5 rounded-2xl border border-stone-200 space-y-2.5">
            <label
              htmlFor="bulk-open-date-input"
              className="block text-xs font-bold text-stone-700"
            >
              開封日（一括設定）
            </label>
            <input
              id="bulk-open-date-input"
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

            {!dateValidation.valid ? (
              <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 p-2 rounded-lg">
                {dateValidation.error}
              </p>
            ) : dateValidation.normalizedDate ? (
              <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 p-2 rounded-lg">
                すべての対象に開封日「{dateValidation.normalizedDate}」を設定します（後から1本ずつ変更できます）。
              </p>
            ) : (
              <p className="text-xs text-stone-600 bg-white border border-stone-200 p-2 rounded-lg">
                開封日は未設定（空欄）として「開封済み」に変更します。
              </p>
            )}
          </div>

          {/* 対象ボトル一覧 */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-stone-500 uppercase tracking-wider">
              対象ボトル一覧（{selectedBottles.length}本）
            </h3>
            <ul className="space-y-2">
              {selectedBottles.map((bottle) => {
                const vintageYear = hasVintageYearCategory(bottle.category)
                  ? (bottle.categoryAttributes as { vintageYear?: number | null }).vintageYear ?? null
                  : null;
                return (
                  <li
                    key={bottle.id}
                    className="p-3 rounded-xl border border-stone-200 bg-white space-y-1"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <CategoryBadge category={bottle.category} />
                      {vintageYear !== null && vintageYear !== undefined && (
                        <span className="text-[11px] font-semibold text-stone-600 bg-stone-100 px-1.5 py-0.5 rounded">
                          {vintageYear}年
                        </span>
                      )}
                      {bottle.volumeMl !== null && (
                        <span className="text-[11px] text-stone-500">{bottle.volumeMl}ml</span>
                      )}
                    </div>
                    <p className="text-sm font-bold text-stone-900 leading-snug">{bottle.name}</p>
                    {(bottle.purchaseInfo.purchaseDate ||
                      bottle.purchaseInfo.purchasePriceYen !== null ||
                      bottle.tastingNote) && (
                      <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-3 gap-y-0.5">
                        {bottle.purchaseInfo.purchaseDate && (
                          <span>購入日: {bottle.purchaseInfo.purchaseDate}</span>
                        )}
                        {bottle.purchaseInfo.purchasePriceYen !== null && (
                          <span>
                            購入価格: ¥{bottle.purchaseInfo.purchasePriceYen.toLocaleString()}
                          </span>
                        )}
                        {bottle.tastingNote && (
                          <span className="line-clamp-1">メモ: {bottle.tastingNote}</span>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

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
            戻る
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!canSubmit}
            className="w-2/3 sm:w-auto sm:min-w-[200px] sm:px-5 min-h-touch bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:bg-stone-300 disabled:text-stone-500 text-white font-bold text-sm rounded-xl shadow-sm transition flex items-center justify-center gap-1.5"
          >
            <CheckIcon className="w-4 h-4" />
            <span>
              {isSubmitting ? '変更中...' : `${selectedBottles.length}本を開封済みにする`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

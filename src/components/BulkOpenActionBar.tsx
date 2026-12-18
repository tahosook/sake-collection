import React from 'react';
import { CheckIcon } from './Icons';

export interface BulkOpenActionBarProps {
  selectedCount: number;
  onCancel: () => void;
  onProceed: () => void;
}

export const BulkOpenActionBar: React.FC<BulkOpenActionBarProps> = ({
  selectedCount,
  onCancel,
  onProceed,
}) => {
  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-sm border-t border-stone-200 shadow-lg"
      role="region"
      aria-label="まとめて開封操作バー"
    >
      <div className="max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-touch px-3.5 py-2 bg-stone-100 hover:bg-stone-200 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition shrink-0"
          >
            キャンセル
          </button>
          <span className="text-xs sm:text-sm font-bold text-stone-800 truncate">
            {selectedCount > 0 ? `${selectedCount}本選択中` : '未開封の瓶を選択'}
          </span>
        </div>

        <button
          type="button"
          onClick={onProceed}
          disabled={selectedCount === 0}
          className="min-h-touch px-4 sm:px-5 py-2 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:bg-stone-300 disabled:text-stone-500 text-white font-bold text-xs sm:text-sm rounded-xl shadow-xs transition flex items-center gap-1.5 shrink-0"
        >
          <CheckIcon className="w-4 h-4" />
          <span>{selectedCount}本を開封済みにする</span>
        </button>
      </div>
    </div>
  );
};

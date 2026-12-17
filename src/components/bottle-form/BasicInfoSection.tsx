import React from 'react';
import {
  BOTTLE_STATUSES,
  BottleStatus,
  SAKE_CATEGORIES,
  SakeCategory,
} from '../../types/sake';
import { STATUS_LABELS } from '../../domain/status';
import { BOTTLE_TEXT_MAX_LENGTHS } from '../../domain/validation';

export interface BasicInfoSectionProps {
  name: string;
  category: SakeCategory;
  status: BottleStatus;
  volumeMl: string;
  abv: string;
  openedDate: string;
  finishedDate: string;
  disposedDate: string;
  onNameChange: (name: string) => void;
  onCategoryChange: (category: SakeCategory) => void;
  onStatusChange: (status: BottleStatus) => void;
  onVolumeMlChange: (volumeMl: string) => void;
  onAbvChange: (abv: string) => void;
  onOpenedDateChange: (openedDate: string) => void;
  onFinishedDateChange: (finishedDate: string) => void;
  onDisposedDateChange: (disposedDate: string) => void;
}

/**
 * ボトル登録・編集フォームの基本スペックおよび状態連動日付セクション
 */
export const BasicInfoSection: React.FC<BasicInfoSectionProps> = ({
  name,
  category,
  status,
  volumeMl,
  abv,
  openedDate,
  finishedDate,
  disposedDate,
  onNameChange,
  onCategoryChange,
  onStatusChange,
  onVolumeMlChange,
  onAbvChange,
  onOpenedDateChange,
  onFinishedDateChange,
  onDisposedDateChange,
}) => {
  return (
    <>
      <div className="space-y-3">
        <h3 className="text-xs font-bold text-stone-700">基本スペック</h3>
        <div>
          <label className="block text-xs font-bold text-stone-700 mb-1">
            名前・銘柄名 <span className="text-rose-500">*</span>
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder="例: 獺祭 純米大吟醸45"
            maxLength={BOTTLE_TEXT_MAX_LENGTHS.name}
            required
            className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-stone-700 mb-1">
              種類 <span className="text-rose-500">*</span>
            </label>
            <select
              value={category}
              onChange={(e) => onCategoryChange(e.target.value as SakeCategory)}
              className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
            >
              {SAKE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700 mb-1">
              状態 <span className="text-rose-500">*</span>
            </label>
            <select
              value={status}
              onChange={(e) => onStatusChange(e.target.value as BottleStatus)}
              className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
            >
              {BOTTLE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">
              容量（ml）
            </label>
            <input
              type="number"
              value={volumeMl}
              onChange={(e) => onVolumeMlChange(e.target.value)}
              placeholder="例: 720"
              min="1"
              className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">
              度数（%）
            </label>
            <input
              type="number"
              step="0.1"
              value={abv}
              onChange={(e) => onAbvChange(e.target.value)}
              placeholder="例: 15.5"
              min="0"
              max="100"
              className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
            />
          </div>
        </div>
      </div>

      {status !== 'unopened' && (
        <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
          <h3 className="text-xs font-bold text-stone-700">状態に関する日付</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">
                開封日（任意）
              </label>
              <input
                type="date"
                value={openedDate}
                onChange={(e) => onOpenedDateChange(e.target.value)}
                className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
              />
            </div>

            {status === 'finished' && (
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  飲み切り日（任意）
                </label>
                <input
                  type="date"
                  value={finishedDate}
                  onChange={(e) => onFinishedDateChange(e.target.value)}
                  className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                />
              </div>
            )}

            {status === 'disposed' && (
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  手放した日（任意）
                </label>
                <input
                  type="date"
                  value={disposedDate}
                  onChange={(e) => onDisposedDateChange(e.target.value)}
                  className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};

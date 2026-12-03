import React from 'react';
import { getTodayDateString } from '../domain/bottleUtils';

export interface DateInputWithShortcutsProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  labelClassName?: string;
  children?: React.ReactNode;
}

/**
 * 日付入力と「今日にする」「日付を空欄にする」ショートカットボタンの共通 UI コンポーネント
 */
export const DateInputWithShortcuts: React.FC<DateInputWithShortcutsProps> = ({
  id,
  label,
  value,
  onChange,
  disabled = false,
  labelClassName = 'block text-xs font-bold text-stone-700',
  children,
}) => {
  return (
    <>
      <label htmlFor={id} className={labelClassName}>
        {label}
      </label>
      <input
        id={id}
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm text-stone-900 disabled:bg-stone-100"
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onChange(getTodayDateString())}
          disabled={disabled}
          className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold rounded-lg transition disabled:opacity-50"
        >
          今日にする
        </button>
        <button
          type="button"
          onClick={() => onChange('')}
          disabled={disabled}
          className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold rounded-lg transition disabled:opacity-50"
        >
          日付を空欄にする
        </button>
      </div>
      {children}
    </>
  );
};

import React from 'react';
import { CheckIcon, CloseIcon } from './Icons';

export interface DismissibleBannerProps {
  message: string;
  onDismiss?: () => void;
  dismissAriaLabel?: string;
  tone?: 'success' | 'error' | 'info';
  size?: 'compact' | 'default';
  role?: React.AriaRole;
  className?: string;
}

const TONE_CLASS_MAP: Record<NonNullable<DismissibleBannerProps['tone']>, string> = {
  success: 'bg-emerald-50 border-emerald-200 text-emerald-900',
  error: 'bg-rose-50 border-rose-200 text-rose-900',
  info: 'bg-stone-50 border-stone-200 text-stone-900',
};

const DISMISS_BUTTON_CLASS_MAP: Record<NonNullable<DismissibleBannerProps['tone']>, string> = {
  success: 'text-emerald-700 hover:text-emerald-950 hover:bg-emerald-100',
  error: 'text-rose-600 hover:text-rose-900 hover:bg-rose-100',
  info: 'text-stone-400 hover:text-stone-700 hover:bg-stone-100',
};

/**
 * 閉じるボタン付きの共通通知バナー
 */
export const DismissibleBanner: React.FC<DismissibleBannerProps> = ({
  message,
  onDismiss,
  dismissAriaLabel = '通知を閉じる',
  tone = 'success',
  size = 'compact',
  role,
  className = '',
}) => {
  const containerSizeClass =
    size === 'default'
      ? 'p-4 rounded-2xl text-sm whitespace-pre-line leading-relaxed items-start gap-3'
      : 'p-2.5 rounded-xl text-xs items-center justify-between gap-2';

  return (
    <div
      className={`border font-medium flex ${containerSizeClass} ${TONE_CLASS_MAP[tone]} ${className}`.trim()}
      role={role}
    >
      <div className={`flex ${size === 'default' ? 'items-start gap-3 flex-1 min-w-0' : 'items-center gap-1.5 min-w-0'}`}>
        {tone === 'success' && (
          <CheckIcon
            className={`${size === 'default' ? 'w-5 h-5 mt-0.5' : 'w-4 h-4'} text-emerald-600 shrink-0`}
          />
        )}
        <span className="min-w-0">{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissAriaLabel}
          className={`min-h-touch min-w-touch p-1 rounded-lg transition flex items-center justify-center shrink-0 ${
            size === 'default' ? '-mr-2 -mt-2' : ''
          } ${DISMISS_BUTTON_CLASS_MAP[tone]}`}
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};

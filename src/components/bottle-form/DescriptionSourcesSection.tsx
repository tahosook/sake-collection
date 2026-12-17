import React, { useEffect, useState } from 'react';
import { DescriptionSource, SakeDescription } from '../../types/sake';
import { validateSourceUrlInput } from '../../domain/bottleForm';
import { BOTTLE_TEXT_MAX_LENGTHS } from '../../domain/validation';
import { DESCRIPTION_SECTION_DEFS } from '../../utils/format';
import { DismissibleBanner } from '../DismissibleBanner';
import { PlusIcon, SparklesIcon, TrashIcon } from '../Icons';

const DESCRIPTION_PLACEHOLDERS: Record<keyof SakeDescription, string> = {
  summary: '例: 洋梨のような華やかな香りと透明感のあるキレが際立つ一本',
  tasteProfile: '例: 上品な甘みと爽やかな酸味が調和し、口に含むと心地よい余韻が続きます',
  background: '例: 山口県岩国市の旭酒造が手掛ける純米大吟醸。山田錦を45%まで磨き上げて仕込んでいます',
  servingSuggestion: '例: 10〜12℃に冷やしてワイングラスで楽しむのがおすすめ。白身魚の刺身やカルパッチョと好相性',
};

export interface DescriptionSourcesSectionProps {
  summary: string;
  tasteProfile: string;
  background: string;
  servingSuggestion: string;
  sources: DescriptionSource[];
  isEditing: boolean;
  disabled: boolean;
  appliedNotice: string | null;
  resetSignal: number;
  onDismissAppliedNotice: () => void;
  onOpenExplanationCorrection: () => void;
  onDescriptionChange: (field: keyof SakeDescription, value: string) => void;
  onAddSource: (source: DescriptionSource) => void;
  onRemoveSource: (index: number) => void;
  onValidationError: (message: string | null) => void;
}

/**
 * 4 部構成のお酒解説および出典 URL 管理セクション
 */
export const DescriptionSourcesSection: React.FC<DescriptionSourcesSectionProps> = ({
  summary,
  tasteProfile,
  background,
  servingSuggestion,
  sources,
  isEditing,
  disabled,
  appliedNotice,
  resetSignal,
  onDismissAppliedNotice,
  onOpenExplanationCorrection,
  onDescriptionChange,
  onAddSource,
  onRemoveSource,
  onValidationError,
}) => {
  const [newSourceUrl, setNewSourceUrl] = useState<string>('');
  const [newSourceTitle, setNewSourceTitle] = useState<string>('');

  useEffect(() => {
    setNewSourceUrl('');
    setNewSourceTitle('');
  }, [resetSignal]);

  const descriptionValues: Record<keyof SakeDescription, string> = {
    summary,
    tasteProfile,
    background,
    servingSuggestion,
  };

  const handleAddSource = () => {
    if (!newSourceUrl.trim()) return;
    const validation = validateSourceUrlInput(newSourceUrl);
    if (!validation.valid) {
      onValidationError(validation.error);
      return;
    }

    onAddSource({
      url: validation.url,
      ...(newSourceTitle.trim() ? { title: newSourceTitle.trim() } : {}),
    });
    setNewSourceUrl('');
    setNewSourceTitle('');
    onValidationError(null);
  };

  return (
    <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div>
          <h3 className="text-xs font-bold text-stone-700">お酒の解説（4部構成・任意）</h3>
          <p className="text-[11px] text-stone-500">
            目安300〜500字。Gemini 相談で自動入力、または手入力・修正できます。
          </p>
        </div>
        {isEditing && (
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenExplanationCorrection}
            className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 disabled:opacity-50 border border-stone-300 text-stone-800 text-xs font-bold rounded-xl transition inline-flex items-center gap-1.5 shrink-0"
          >
            <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />
            <span>URLから説明を修正</span>
          </button>
        )}
      </div>

      {isEditing && appliedNotice && (
        <DismissibleBanner
          message={appliedNotice}
          onDismiss={onDismissAppliedNotice}
          dismissAriaLabel="反映通知を閉じる"
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {DESCRIPTION_SECTION_DEFS.map(({ key, title }) => (
          <div key={key}>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              {title}
            </label>
            <textarea
              value={descriptionValues[key]}
              onChange={(e) => onDescriptionChange(key, e.target.value)}
              placeholder={DESCRIPTION_PLACEHOLDERS[key]}
              maxLength={BOTTLE_TEXT_MAX_LENGTHS.descriptionSection}
              rows={2}
              className="w-full px-3 py-2 bg-white border border-stone-300 rounded-xl text-xs outline-hidden"
            />
          </div>
        ))}
      </div>

      <div className="pt-2 border-t border-stone-200 space-y-2">
        <label className="block text-xs font-bold text-stone-700">出典（任意）</label>
        {sources.length > 0 && (
          <ul className="space-y-1.5">
            {sources.map((src, i) => (
              <li
                key={i}
                className="p-2 bg-white rounded-xl border border-stone-200 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  {src.title && <span className="font-bold block truncate">{src.title}</span>}
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-stone-500 hover:text-stone-900 underline truncate block"
                  >
                    {src.url}
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveSource(i)}
                  className="min-h-touch min-w-touch p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg flex items-center justify-center shrink-0"
                  aria-label="出典を削除"
                >
                  <TrashIcon className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="url"
              value={newSourceUrl}
              onChange={(e) => setNewSourceUrl(e.target.value)}
              placeholder="出典URL (https://...)"
              maxLength={BOTTLE_TEXT_MAX_LENGTHS.generalText}
              className="w-full min-h-touch px-3 py-1.5 bg-white border border-stone-300 rounded-xl text-xs outline-hidden"
            />
            <input
              type="text"
              value={newSourceTitle}
              onChange={(e) => setNewSourceTitle(e.target.value)}
              placeholder="出典タイトル（任意）"
              maxLength={BOTTLE_TEXT_MAX_LENGTHS.generalText}
              className="w-full min-h-touch px-3 py-1.5 bg-white border border-stone-300 rounded-xl text-xs outline-hidden"
            />
          </div>
          <button
            type="button"
            onClick={handleAddSource}
            disabled={!newSourceUrl.trim()}
            className="min-h-touch px-3 py-1.5 bg-stone-200 hover:bg-stone-300 disabled:opacity-50 text-stone-800 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            <span>出典を追加</span>
          </button>
        </div>
      </div>
    </div>
  );
};

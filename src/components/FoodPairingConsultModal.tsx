import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BottleRecord, SakeCategory } from '../types/sake';
import {
  FoodPairingConsultInput,
  MAX_ADDITIONAL_NOTE_CHARS,
  MAX_MEAL_DESCRIPTION_CHARS,
  OpenedBottlePreference,
  PAIRING_QUICK_PREFERENCE_CHIPS,
  SUGGESTION_COUNT_OPTIONS,
  buildFoodPairingPrompt,
  collectPairingSections,
  createInitialFoodPairingInput,
  getInStockPairingInventorySummary,
  toggleQuickPreferenceChip,
} from '../domain/foodPairingPrompt';
import { CheckIcon, CloseIcon, CopyIcon, SparklesIcon } from './Icons';

export interface FoodPairingConsultModalProps {
  isOpen: boolean;
  bottles: BottleRecord[];
  onClose: () => void;
}

const OPENED_PREFERENCE_OPTIONS: Array<{
  value: OpenedBottlePreference;
  label: string;
}> = [
  { value: 'prefer_opened', label: '開封済みを優先' },
  { value: 'opened_only', label: '開封済みのみ' },
  { value: 'no_preference', label: 'こだわりなし' },
];

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // フォールバックへ進む
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const FoodPairingConsultModal: React.FC<FoodPairingConsultModalProps> = ({
  isOpen,
  bottles,
  onClose,
}) => {
  const [input, setInput] = useState<FoodPairingConsultInput>(() =>
    createInitialFoodPairingInput(bottles)
  );
  const [showPromptPreview, setShowPromptPreview] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const prevIsOpenRef = useRef<boolean>(isOpen);

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;
    if (!wasOpen && isOpen) {
      setInput(createInitialFoodPairingInput(bottles));
      setShowPromptPreview(false);
      setCopied(false);
      setClipboardError(null);
    }
  }, [isOpen, bottles]);

  const inventorySummary = useMemo(
    () => getInStockPairingInventorySummary(bottles),
    [bottles]
  );

  const filteredSections = useMemo(
    () =>
      collectPairingSections(bottles, {
        openedPreference: input.openedPreference,
        selectedCategories: input.selectedCategories,
        includeTasteSummary: input.includeTasteSummary,
      }),
    [bottles, input.openedPreference, input.selectedCategories, input.includeTasteSummary]
  );

  const filteredSummary = useMemo(() => {
    let totalGroups = 0;
    let openedBottles = 0;
    let unopenedBottles = 0;
    for (const section of filteredSections) {
      totalGroups += section.groups.length;
      for (const group of section.groups) {
        openedBottles += group.openedCount;
        unopenedBottles += group.unopenedCount;
      }
    }
    return {
      totalGroups,
      totalBottles: openedBottles + unopenedBottles,
      openedBottles,
      unopenedBottles,
    };
  }, [filteredSections]);

  const promptResult = useMemo(
    () => buildFoodPairingPrompt(bottles, input),
    [bottles, input]
  );

  if (!isOpen) return null;

  const hasAnyOpenedBottles = inventorySummary.openedBottles > 0;
  const mealCharCount = Array.from(input.mealDescription).length;
  const noteCharCount = Array.from(input.additionalNote).length;
  const activeNoteSegments = input.additionalNote
    .split('、')
    .map((segment) => segment.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((segment) => segment.length > 0);

  const initialInput = createInitialFoodPairingInput(bottles);
  const isAtInitialState =
    input.mealDescription === initialInput.mealDescription &&
    input.openedPreference === initialInput.openedPreference &&
    input.selectedCategories.length === 0 &&
    input.suggestionCount === initialInput.suggestionCount &&
    input.additionalNote === initialInput.additionalNote &&
    input.includeTasteSummary === initialInput.includeTasteSummary;

  const updateInput = (
    updater: (prev: FoodPairingConsultInput) => FoodPairingConsultInput
  ) => {
    setInput(updater);
    setCopied(false);
    setClipboardError(null);
  };

  const handleToggleCategory = (category: SakeCategory) => {
    updateInput((prev) => {
      const exists = prev.selectedCategories.includes(category);
      const nextCategories = exists
        ? prev.selectedCategories.filter((c) => c !== category)
        : [...prev.selectedCategories, category];
      return { ...prev, selectedCategories: nextCategories };
    });
  };

  const handleClear = () => {
    setInput(createInitialFoodPairingInput(bottles));
    setShowPromptPreview(false);
    setCopied(false);
    setClipboardError(null);
  };

  const handleCopyPrompt = async () => {
    if (!promptResult.ok) return;
    setClipboardError(null);
    const didCopy = await copyTextToClipboard(promptResult.prompt);
    if (didCopy) {
      setCopied(true);
    } else {
      setCopied(false);
      setClipboardError(
        '自動コピーできなかったため、下のプロンプト欄から手動でコピーしてください。'
      );
      setShowPromptPreview(true);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 overflow-hidden sm:overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="食事に合うお酒を相談"
    >
      <div className="bg-white w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden animate-in fade-in duration-200">
        {/* ヘッダー */}
        <div className="sticky top-0 z-20 bg-stone-50 border-b border-stone-200 px-4 py-3 shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                  <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />
                  <span>Gemini 相談プロンプト</span>
                </span>
              </div>
              <h2 className="text-base sm:text-lg font-bold text-stone-900 mt-1">
                食事に合うお酒を相談
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="閉じる"
              className="min-h-touch min-w-touch p-2 -mr-2 -mt-1 text-stone-400 hover:text-stone-700 rounded-full hover:bg-stone-200 transition flex items-center justify-center shrink-0"
            >
              <CloseIcon className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* スクロール可能ボディ */}
        <div className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1">
          {/* プライバシー・使い方の安心注記 */}
          <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 leading-relaxed">
            <p>
              いま家にあるお酒（未開封・開封済み）と食事の内容から Gemini 用プロンプトを作成します。
              <strong className="font-bold">
                購入価格・購入情報・感想メモ・飲み切り／手放したお酒は含まれません。
              </strong>
            </p>
          </div>

          {/* 1. 今日の食事（必須） */}
          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="pairing-meal-input"
                className="text-xs font-bold text-stone-900 flex items-center gap-1.5"
              >
                <span>1. 今日の食事</span>
                <span className="text-[10px] font-bold bg-rose-100 text-rose-800 px-1.5 py-0.5 rounded">
                  必須
                </span>
              </label>
              <span className="text-[11px] text-stone-500 tabular-nums">
                {mealCharCount} / {MAX_MEAL_DESCRIPTION_CHARS}
              </span>
            </div>
            <textarea
              id="pairing-meal-input"
              rows={3}
              maxLength={MAX_MEAL_DESCRIPTION_CHARS}
              value={input.mealDescription}
              onChange={(e) => {
                const nextValue = e.target.value;
                updateInput((prev) => ({ ...prev, mealDescription: nextValue }));
              }}
              placeholder="例: 鶏の唐揚げ、枝豆、冷奴。味付けはやや濃いめ。"
              className="w-full px-3 py-2.5 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm text-stone-900 placeholder-stone-400 outline-none transition"
            />
          </section>

          {/* 2. 希望条件 */}
          <section className="space-y-4">
            <h3 className="text-xs font-bold text-stone-900">2. 希望条件</h3>

            {/* 開封済みの扱い */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-bold text-stone-700">
                開封済みの扱い
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {OPENED_PREFERENCE_OPTIONS.map((opt) => {
                  const isDisabled = opt.value === 'opened_only' && !hasAnyOpenedBottles;
                  const isSelected = input.openedPreference === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={isDisabled}
                      aria-pressed={isSelected}
                      onClick={() =>
                        updateInput((prev) => ({ ...prev, openedPreference: opt.value }))
                      }
                      className={`min-h-touch px-2 py-2 rounded-xl text-xs font-bold border transition text-center ${
                        isSelected
                          ? 'bg-stone-900 text-white border-stone-900 shadow-sm'
                          : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                      } disabled:opacity-40 disabled:bg-stone-100 disabled:hover:bg-stone-100 disabled:cursor-not-allowed`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {!hasAnyOpenedBottles && (
                <p className="text-[11px] text-stone-500">
                  ※現在、在庫に開封済みのお酒がないため「こだわりなし」が選ばれています。
                </p>
              )}
            </div>

            {/* 提案本数 */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-bold text-stone-700">
                提案してほしい本数
              </span>
              <div className="grid grid-cols-2 gap-2">
                {SUGGESTION_COUNT_OPTIONS.map((count) => {
                  const isSelected = input.suggestionCount === count;
                  return (
                    <button
                      key={count}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() =>
                        updateInput((prev) => ({ ...prev, suggestionCount: count }))
                      }
                      className={`min-h-touch px-3 py-2 rounded-xl text-xs font-bold border transition ${
                        isSelected
                          ? 'bg-stone-900 text-white border-stone-900 shadow-sm'
                          : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                      }`}
                    >
                      {count === 3 ? '3本（おすすめ）' : '5本（じっくり比較）'}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 対象にするお酒の種類（任意） */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-stone-700">
                  対象にするお酒の種類（任意）
                </span>
                <span className="text-[11px] text-stone-500">
                  {input.selectedCategories.length === 0
                    ? 'すべて対象'
                    : `${input.selectedCategories.length}種類を選択中`}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  aria-pressed={input.selectedCategories.length === 0}
                  onClick={() =>
                    updateInput((prev) => ({ ...prev, selectedCategories: [] }))
                  }
                  className={`min-h-touch px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                    input.selectedCategories.length === 0
                      ? 'bg-stone-900 text-white border-stone-900 shadow-sm'
                      : 'bg-stone-100 text-stone-700 border-stone-200 hover:bg-stone-200'
                  }`}
                >
                  すべての種類
                </button>
                {inventorySummary.categoryBottleCounts.map(({ category, count }) => {
                  const isSelected = input.selectedCategories.includes(category);
                  return (
                    <button
                      key={category}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleToggleCategory(category)}
                      className={`min-h-touch px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                        isSelected
                          ? 'bg-stone-900 text-white border-stone-900 shadow-sm'
                          : 'bg-stone-100 text-stone-700 border-stone-200 hover:bg-stone-200'
                      }`}
                    >
                      {category} ({count})
                    </button>
                  );
                })}
              </div>
            </div>

            {/* その他の希望・気分（任意） */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pairing-additional-note"
                  className="text-[11px] font-bold text-stone-700"
                >
                  その他の希望・気分（任意）
                </label>
                <span className="text-[11px] text-stone-500 tabular-nums">
                  {noteCharCount} / {MAX_ADDITIONAL_NOTE_CHARS}
                </span>
              </div>
              <input
                id="pairing-additional-note"
                type="text"
                maxLength={MAX_ADDITIONAL_NOTE_CHARS}
                value={input.additionalNote}
                onChange={(e) => {
                  const nextNote = e.target.value;
                  updateInput((prev) => ({ ...prev, additionalNote: nextNote }));
                }}
                placeholder="例: さっぱり合わせたい、1杯目は軽めなど"
                className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm text-stone-900 placeholder-stone-400 outline-none transition"
              />
              <div className="flex flex-wrap gap-1.5">
                {PAIRING_QUICK_PREFERENCE_CHIPS.map((chip) => {
                  const isSelected = activeNoteSegments.includes(chip);
                  const wouldExceedLimit =
                    !isSelected &&
                    toggleQuickPreferenceChip(input.additionalNote, chip) ===
                      input.additionalNote;
                  return (
                    <button
                      key={chip}
                      type="button"
                      disabled={wouldExceedLimit}
                      aria-pressed={isSelected}
                      onClick={() =>
                        updateInput((prev) => ({
                          ...prev,
                          additionalNote: toggleQuickPreferenceChip(
                            prev.additionalNote,
                            chip
                          ),
                        }))
                      }
                      className={`min-h-touch px-2.5 py-1.5 rounded-full text-xs font-medium border transition ${
                        isSelected
                          ? 'bg-amber-100 text-amber-950 border-amber-400 font-bold'
                          : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                      } disabled:opacity-40 disabled:cursor-not-allowed`}
                    >
                      {chip}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 文字数オプション（味わいの要約を含める） */}
            <label className="min-h-touch flex items-start gap-2.5 p-3 bg-stone-50 border border-stone-200 rounded-2xl cursor-pointer hover:bg-stone-100/70 transition">
              <input
                type="checkbox"
                checked={input.includeTasteSummary}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateInput((prev) => ({ ...prev, includeTasteSummary: checked }));
                }}
                className="mt-0.5 w-4 h-4 rounded border-stone-300 text-stone-900 focus:ring-stone-900 shrink-0"
              />
              <span className="text-xs leading-relaxed">
                <span className="font-bold text-stone-900 block">
                  味わいの要約を含める（推奨・精度アップ）
                </span>
                <span className="text-[11px] text-stone-600">
                  オフにするとプロンプトの文字数を約半分に抑えられます
                </span>
              </span>
            </label>
          </section>

          {/* 3. 出力サマリー＆プレビュー */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-bold text-stone-900">
              3. 出力サマリー・プレビュー
            </h3>

            <div className="p-3 bg-stone-50 border border-stone-200 rounded-2xl space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-bold text-stone-800">
                  対象: {filteredSummary.totalGroups}銘柄（{filteredSummary.totalBottles}
                  本・うち開封済み {filteredSummary.openedBottles}本）
                </span>
                <span className="text-[11px] font-semibold text-stone-600 tabular-nums">
                  {promptResult.ok
                    ? `約 ${promptResult.charCount.toLocaleString()} 文字`
                    : filteredSummary.totalGroups > 0
                    ? '食事を入力すると文字数を表示'
                    : '対象 0 件'}
                </span>
              </div>
            </div>

            {filteredSummary.totalGroups === 0 && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-900 text-xs rounded-xl font-medium">
                条件に一致するお酒がありません。種類の選択や「開封済みの扱い」を見直してください。
              </div>
            )}

            {!promptResult.ok &&
              promptResult.reason !== 'empty_meal' &&
              promptResult.reason !== 'no_matching_bottles' && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-900 text-xs rounded-xl font-medium">
                  {promptResult.message}
                </div>
              )}

            {promptResult.ok && promptResult.isLongPrompt && (
              <div className="p-3 bg-amber-50 border border-amber-200 text-amber-950 text-xs rounded-xl leading-relaxed">
                プロンプトが長めです（約 {promptResult.charCount.toLocaleString()} 文字）。
                貼り付けが重い場合は「対象の種類」を絞る、「開封済みのみ」にする、または「味わいの要約を含める」をオフにすると短くできます。
              </div>
            )}

            {/* 折りたたみ式プロンプトプレビュー */}
            <div className="border border-stone-200 rounded-2xl overflow-hidden bg-stone-50">
              <button
                type="button"
                disabled={!promptResult.ok}
                aria-expanded={showPromptPreview && promptResult.ok}
                onClick={() => setShowPromptPreview((prev) => !prev)}
                className="w-full min-h-touch px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-stone-700 hover:bg-stone-100 disabled:opacity-50 disabled:hover:bg-stone-50 transition"
              >
                <span>生成されるプロンプトを確認</span>
                <span>{showPromptPreview && promptResult.ok ? '閉じる ▲' : '開く ▼'}</span>
              </button>
              {showPromptPreview && promptResult.ok && (
                <textarea
                  readOnly
                  value={promptResult.prompt}
                  rows={8}
                  aria-label="生成されたプロンプト"
                  className="w-full p-3 bg-white border-t border-stone-200 text-[11px] text-stone-700 font-mono leading-relaxed resize-y outline-none select-text"
                />
              )}
            </div>

            {/* コピー結果・フォールバック通知 */}
            {copied && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center gap-2">
                <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  プロンプトをコピーしました。Gemini を開いて貼り付けて送信してください（結果の貼り戻しは不要です）。
                </span>
              </div>
            )}

            {clipboardError && (
              <div className="p-3 bg-amber-50 border border-amber-200 text-amber-950 text-xs rounded-xl font-medium">
                {clipboardError}
              </div>
            )}
          </section>
        </div>

        {/* フッター */}
        <div className="sticky bottom-0 bg-stone-50 border-t border-stone-200 px-3 sm:px-4 py-3 flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleClear}
            disabled={isAtInitialState && !copied && clipboardError === null}
            className="min-h-touch px-2.5 text-xs font-semibold text-stone-600 hover:text-stone-900 hover:bg-stone-200/60 disabled:opacity-40 rounded-xl transition shrink-0"
          >
            入力をクリア
          </button>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="min-h-touch px-3 bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition shrink-0"
            >
              閉じる
            </button>
            <button
              type="button"
              onClick={handleCopyPrompt}
              disabled={!promptResult.ok}
              className={`min-h-touch px-3.5 sm:px-5 font-bold text-xs sm:text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 shrink-0 ${
                copied
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-amber-500 hover:bg-amber-600 disabled:bg-stone-200 text-white disabled:text-stone-400'
              }`}
            >
              {copied ? (
                <>
                  <CheckIcon className="w-4 h-4 shrink-0" />
                  <span>コピーしました</span>
                </>
              ) : (
                <>
                  <CopyIcon className="w-4 h-4 shrink-0" />
                  <span>プロンプトをコピー</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

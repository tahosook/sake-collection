import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BottleRecord, SakeCategory } from '../types/sake';
import {
  FoodPairingConsultInput,
  MAX_ADDITIONAL_NOTE_CHARS,
  MAX_MEAL_DESCRIPTION_CHARS,
  NO_MATCHING_BOTTLES_MESSAGE,
  OpenedBottlePreference,
  PAIRING_QUICK_PREFERENCE_CHIPS,
  REFERENCE_PRICE_FILTER_OPTIONS,
  ReferencePriceFilter,
  buildFoodPairingPromptFromSections,
  collectPairingSections,
  createInitialFoodPairingInput,
  getInStockPairingInventorySummary,
  toggleQuickPreferenceChip,
} from '../domain/foodPairingPrompt';
import {
  PairingResponseBlock,
  PairingResponseInline,
  parsePairingResponseBlocks,
} from '../domain/pairingResponseFormat';
import {
  GEMINI_MODEL_ID,
  GEMINI_MODEL_LABEL,
  GeminiApiSettings,
  PairingConsultMode,
  hasConfiguredGeminiApiKey,
  loadGeminiApiSettings,
  resolveInitialPairingConsultMode,
  updateGeminiPreferredMode,
} from '../storage/geminiSettingsStorage';
import {
  GeminiApiError,
  generateFoodPairingWithGemini,
} from '../services/geminiApiService';
import { copyTextToClipboard } from '../utils/clipboard';
import { GeminiApiSettingsPanel } from './GeminiApiSettingsPanel';
import { ArrowPathIcon, CheckIcon, CloseIcon, CopyIcon, SparklesIcon } from './Icons';
import { ModalShell } from './ModalShell';

export interface FoodPairingConsultModalProps {
  isOpen: boolean;
  bottles: BottleRecord[];
  onClose: () => void;
}

interface PairingApiResultState {
  text: string;
  modelId: string;
  truncated: boolean;
  promptSnapshot: string;
  totalGroups: number;
  totalBottles: number;
  openedBottles: number;
}

const OPENED_PREFERENCE_OPTIONS: Array<{
  value: OpenedBottlePreference;
  label: string;
}> = [
  { value: 'prefer_opened', label: '開封済みを優先' },
  { value: 'opened_only', label: '開封済みのみ' },
  { value: 'no_preference', label: 'こだわりなし' },
];

const REFERENCE_PRICE_FILTER_LABELS: Record<ReferencePriceFilter, string> = {
  all: '指定なし',
  under_5000: '5,000円未満',
};

function renderInlines(inlines: PairingResponseInline[], keyPrefix: string): React.ReactNode {
  return inlines.map((token, idx) =>
    token.type === 'strong' ? (
      <strong key={`${keyPrefix}-${idx}`} className="font-bold text-stone-900">
        {token.text}
      </strong>
    ) : (
      <React.Fragment key={`${keyPrefix}-${idx}`}>{token.text}</React.Fragment>
    )
  );
}

function renderResponseBlocks(blocks: PairingResponseBlock[]): React.ReactNode {
  return blocks.map((block, idx) => {
    const key = `pairing-block-${idx}`;
    switch (block.type) {
      case 'heading': {
        const headingClass =
          block.level === 1
            ? 'text-sm font-bold text-stone-900 pt-1'
            : block.level === 2
              ? 'text-xs font-bold text-stone-900 pt-1 border-b border-stone-200 pb-1'
              : 'text-xs font-bold text-stone-800';
        return (
          <h4 key={key} className={headingClass}>
            {renderInlines(block.inlines, key)}
          </h4>
        );
      }
      case 'bullet_list':
        return (
          <ul key={key} className="list-disc pl-5 space-y-1.5 text-xs text-stone-800 leading-relaxed">
            {block.items.map((item, itemIdx) => (
              <li key={`${key}-li-${itemIdx}`}>{renderInlines(item, `${key}-li-${itemIdx}`)}</li>
            ))}
          </ul>
        );
      case 'ordered_list':
        return (
          <ol
            key={key}
            className="list-decimal pl-5 space-y-2 text-xs text-stone-800 leading-relaxed"
          >
            {block.items.map((item, itemIdx) => (
              <li key={`${key}-ol-${itemIdx}`}>
                {renderInlines(item.inlines, `${key}-ol-${itemIdx}`)}
              </li>
            ))}
          </ol>
        );
      case 'paragraph':
        return (
          <p
            key={key}
            className="text-xs text-stone-800 leading-relaxed whitespace-pre-wrap break-words"
          >
            {renderInlines(block.inlines, key)}
          </p>
        );
    }
  });
}

export const FoodPairingConsultModal: React.FC<FoodPairingConsultModalProps> = ({
  isOpen,
  bottles,
  onClose,
}) => {
  const [geminiSettings, setGeminiSettings] = useState<GeminiApiSettings | null>(() =>
    loadGeminiApiSettings()
  );
  const [consultMode, setConsultMode] = useState<PairingConsultMode>(() =>
    resolveInitialPairingConsultMode(loadGeminiApiSettings())
  );
  const [input, setInput] = useState<FoodPairingConsultInput>(() =>
    createInitialFoodPairingInput()
  );
  const [showPromptPreview, setShowPromptPreview] = useState<boolean>(false);
  const [isApiSettingsOpen, setIsApiSettingsOpen] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [copiedResult, setCopiedResult] = useState<boolean>(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [isConsultingApi, setIsConsultingApi] = useState<boolean>(false);
  const [apiResult, setApiResult] = useState<PairingApiResultState | null>(null);
  const [apiError, setApiError] = useState<GeminiApiError | null>(null);

  const prevIsOpenRef = useRef<boolean>(isOpen);
  const abortControllerRef = useRef<AbortController | null>(null);

  const abortInFlightRequest = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;

    if (!wasOpen && isOpen) {
      const latestSettings = loadGeminiApiSettings();
      setGeminiSettings(latestSettings);
      setConsultMode(resolveInitialPairingConsultMode(latestSettings));
      setInput(createInitialFoodPairingInput());
      setShowPromptPreview(false);
      setIsApiSettingsOpen(!hasConfiguredGeminiApiKey(latestSettings));
      setCopied(false);
      setCopiedResult(false);
      setClipboardError(null);
      setIsConsultingApi(false);
      setApiResult(null);
      setApiError(null);
    } else if (wasOpen && !isOpen) {
      abortInFlightRequest();
      setIsConsultingApi(false);
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      abortInFlightRequest();
    };
  }, []);

  const inventorySummary = useMemo(
    () => getInStockPairingInventorySummary(bottles),
    [bottles]
  );

  const filteredSections = useMemo(
    () =>
      collectPairingSections(bottles, {
        openedPreference: input.openedPreference,
        referencePriceFilter: input.referencePriceFilter,
        selectedCategories: input.selectedCategories,
      }),
    [
      bottles,
      input.openedPreference,
      input.referencePriceFilter,
      input.selectedCategories,
    ]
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
    () => buildFoodPairingPromptFromSections(filteredSections, input),
    [filteredSections, input]
  );

  const parsedApiBlocks = useMemo(
    () => (apiResult ? parsePairingResponseBlocks(apiResult.text) : []),
    [apiResult]
  );

  const isApiKeyConfigured = hasConfiguredGeminiApiKey(geminiSettings);
  const hasAnyOpenedBottles = inventorySummary.openedBottles > 0;
  const mealCharCount = Array.from(input.mealDescription).length;
  const noteCharCount = Array.from(input.additionalNote).length;
  const activeNoteSegments = input.additionalNote
    .split('、')
    .map((segment) => segment.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((segment) => segment.length > 0);

  const initialInput = useMemo(() => createInitialFoodPairingInput(), []);
  const isAtInitialState =
    input.mealDescription === initialInput.mealDescription &&
    input.openedPreference === initialInput.openedPreference &&
    input.referencePriceFilter === initialInput.referencePriceFilter &&
    input.selectedCategories.length === 0 &&
    input.additionalNote === initialInput.additionalNote;

  const isApiResultStale =
    apiResult !== null &&
    promptResult.ok &&
    promptResult.prompt !== apiResult.promptSnapshot;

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

  const handleSelectConsultMode = (nextMode: PairingConsultMode) => {
    if (nextMode === consultMode) return;
    if (isConsultingApi) {
      abortInFlightRequest();
      setIsConsultingApi(false);
    }
    setConsultMode(nextMode);
    setCopied(false);
    setClipboardError(null);
    if (nextMode === 'api' && !isApiKeyConfigured) {
      setIsApiSettingsOpen(true);
    }
    if (isApiKeyConfigured) {
      const updated = updateGeminiPreferredMode(nextMode);
      if (updated) {
        setGeminiSettings(updated);
      }
    }
  };

  const handleSettingsChange = (nextSettings: GeminiApiSettings | null) => {
    setGeminiSettings(nextSettings);
    setApiError(null);
    if (hasConfiguredGeminiApiKey(nextSettings)) {
      setIsApiSettingsOpen(false);
    } else if (consultMode === 'api') {
      setIsApiSettingsOpen(true);
    }
  };

  const handleClear = () => {
    abortInFlightRequest();
    setIsConsultingApi(false);
    setInput(createInitialFoodPairingInput());
    setShowPromptPreview(false);
    setCopied(false);
    setCopiedResult(false);
    setClipboardError(null);
    setApiResult(null);
    setApiError(null);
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

  /**
   * 1 タップフォールバック: 入力を保持したままプロンプトをコピーし、コピー方式へ一時切替
   */
  const handleFallbackToPromptCopy = async () => {
    if (!promptResult.ok) {
      setConsultMode('prompt_copy');
      return;
    }
    abortInFlightRequest();
    setIsConsultingApi(false);
    setConsultMode('prompt_copy');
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

  const handleCopyApiResult = async () => {
    if (!apiResult) return;
    const didCopy = await copyTextToClipboard(apiResult.text);
    setCopiedResult(didCopy);
    if (!didCopy) {
      setClipboardError('提案結果の自動コピーに失敗しました。手動で選択してコピーしてください。');
    } else {
      setClipboardError(null);
    }
  };

  const handleConsultViaApi = async () => {
    if (isConsultingApi || !promptResult.ok) return;
    if (!geminiSettings || !isApiKeyConfigured) {
      setIsApiSettingsOpen(true);
      return;
    }

    abortInFlightRequest();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsConsultingApi(true);
    setApiError(null);
    setCopiedResult(false);
    setClipboardError(null);

    const promptSnapshot = promptResult.prompt;
    const summarySnapshot = promptResult.summary;

    try {
      const res = await generateFoodPairingWithGemini({
        apiKey: geminiSettings.apiKey,
        prompt: promptSnapshot,
        signal: controller.signal,
      });

      if (abortControllerRef.current !== controller) {
        return;
      }

      if (res.ok) {
        setApiResult({
          text: res.text,
          modelId: res.modelId,
          truncated: res.truncated,
          promptSnapshot,
          totalGroups: summarySnapshot.totalGroups,
          totalBottles: summarySnapshot.totalBottles,
          openedBottles: summarySnapshot.openedBottles,
        });
      } else if (res.error.code !== 'aborted') {
        setApiError(res.error);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsConsultingApi(false);
      }
    }
  };

  const handleCancelApiRequest = () => {
    abortInFlightRequest();
    setIsConsultingApi(false);
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="食事に合うお酒を相談"
      zLayer="base"
      panelClassName="bg-white w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden"
    >
      {/* ヘッダー */}
      <div className="sticky top-0 z-20 bg-stone-50 border-b border-stone-200 px-4 py-3 shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />
                <span>
                  {consultMode === 'api'
                    ? `Gemini API（${GEMINI_MODEL_LABEL}）`
                    : 'Gemini 相談プロンプト'}
                </span>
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

        {/* 方式切替タブ */}
        <div
          role="tablist"
          aria-label="相談方式の切り替え"
          className="grid grid-cols-2 gap-1 p-1 mt-3 bg-stone-200/80 rounded-xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={consultMode === 'api'}
            onClick={() => handleSelectConsultMode('api')}
            className={`min-h-touch px-2.5 py-2 rounded-lg text-xs font-bold transition ${
              consultMode === 'api'
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            アプリ内で相談（API）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={consultMode === 'prompt_copy'}
            onClick={() => handleSelectConsultMode('prompt_copy')}
            className={`min-h-touch px-2.5 py-2 rounded-lg text-xs font-bold transition ${
              consultMode === 'prompt_copy'
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            プロンプトをコピー
          </button>
        </div>
      </div>

      {/* スクロール可能ボディ */}
      <div className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1">
        {/* プライバシー・使い方の安心注記 */}
        <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 leading-relaxed">
          {consultMode === 'api' ? (
            <p>
              いま家にあるお酒（未開封・開封済み）と食事の内容を Google の Gemini API（
              <code className="font-mono text-[11px]">{GEMINI_MODEL_ID}</code>
              ）へ送信して提案を取得します。
              <strong className="font-bold">
                購入価格・購入情報・感想メモ・飲み切り／手放したお酒は送信されません。
              </strong>
            </p>
          ) : (
            <p>
              いま家にあるお酒（未開封・開封済み）と食事の内容から Gemini 用プロンプトを作成します。
              <strong className="font-bold">
                購入価格・購入情報・感想メモ・飲み切り／手放したお酒は含まれません。
              </strong>
            </p>
          )}
        </div>

        {/* API 方式時のインライン設定 */}
        {consultMode === 'api' && (
          <section className="space-y-2">
            {!isApiKeyConfigured && (
              <div className="p-3 bg-stone-50 border border-stone-200 rounded-2xl text-xs text-stone-700 leading-relaxed flex flex-wrap items-center justify-between gap-2">
                <span>
                  アプリ内相談を使うには Gemini API キーの設定が必要です。無料枠がない場合はプロンプトコピー方式も使えます。
                </span>
                <button
                  type="button"
                  onClick={() => handleSelectConsultMode('prompt_copy')}
                  className="min-h-touch px-3 py-1.5 rounded-xl bg-white hover:bg-stone-100 border border-stone-300 font-bold text-xs text-stone-800 transition shrink-0"
                >
                  コピー方式を使う
                </button>
              </div>
            )}

            <div className="border border-stone-200 rounded-2xl overflow-hidden bg-stone-50">
              <button
                type="button"
                aria-expanded={isApiSettingsOpen}
                onClick={() => setIsApiSettingsOpen((prev) => !prev)}
                className="w-full min-h-touch px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-stone-700 hover:bg-stone-100 transition"
              >
                <span>
                  API 設定（{GEMINI_MODEL_LABEL}・{isApiKeyConfigured ? '設定済み' : '未設定'}）
                </span>
                <span>{isApiSettingsOpen ? '閉じる ▲' : '開く ▼'}</span>
              </button>
              {isApiSettingsOpen && (
                <div className="p-3 border-t border-stone-200 bg-white">
                  <GeminiApiSettingsPanel
                    idPrefix="pairing-modal-gemini-api"
                    compact
                    onSettingsChange={handleSettingsChange}
                  />
                </div>
              )}
            </div>
          </section>
        )}

        {/* 1. 今日の食事（必須） */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="pairing-meal-input"
              className="text-xs font-bold text-stone-900 flex items-center gap-1.5"
            >
              <span>1. 今日の食事</span>
              <span className="text-[10px] font-bold bg-rose-100 text-rose-800 px-1.5 py-0.5 rounded-sm">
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
            className="w-full px-3 py-2.5 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm text-stone-900 placeholder-stone-400 outline-hidden transition"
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
                        ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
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
                ※現在、在庫に開封済みのお酒がないため「開封済みのみ」は選択できません。
              </p>
            )}
          </div>

          {/* 相場目安 */}
          <div className="space-y-1.5">
            <span className="block text-[11px] font-bold text-stone-700">
              相場目安
            </span>
            <div className="grid grid-cols-2 gap-2">
              {REFERENCE_PRICE_FILTER_OPTIONS.map((option) => {
                const isSelected = input.referencePriceFilter === option;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() =>
                      updateInput((prev) => ({
                        ...prev,
                        referencePriceFilter: option,
                      }))
                    }
                    className={`min-h-touch px-3 py-2 rounded-xl text-xs font-bold border transition ${
                      isSelected
                        ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
                        : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                    }`}
                  >
                    {REFERENCE_PRICE_FILTER_LABELS[option]}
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
                    ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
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
                        ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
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
              className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm text-stone-900 placeholder-stone-400 outline-hidden transition"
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
        </section>

        {/* 3. 出力サマリー＆プレビュー / 提案結果 */}
        <section className="space-y-2.5">
          <h3 className="text-xs font-bold text-stone-900">
            {consultMode === 'api' ? '3. 相談対象サマリー・結果' : '3. 出力サマリー・プレビュー'}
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
            {promptResult.ok && promptResult.tasteSummaryMode === 'short' && (
              <p className="text-[11px] text-stone-600">
                ※プロンプト全体が長くなるため、味わいの要約を自動で短縮しています。
              </p>
            )}
            {promptResult.ok && promptResult.tasteSummaryMode === 'omitted' && (
              <p className="text-[11px] text-stone-600">
                ※対象銘柄数が多いため、味わいの要約を自動で省略してサイズを抑えています。
              </p>
            )}
          </div>

          {filteredSummary.totalGroups === 0 && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-900 text-xs rounded-xl font-medium">
              {NO_MATCHING_BOTTLES_MESSAGE}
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
              貼り付けや応答が重い場合は「対象の種類」を絞る、または「開封済みのみ」にすると短くできます。
            </div>
          )}

          {/* API 通信中表示 */}
          {consultMode === 'api' && isConsultingApi && (
            <div
              role="status"
              className="p-4 bg-amber-50/70 border border-amber-200 rounded-2xl flex items-center gap-3 text-xs font-bold text-amber-950"
            >
              <ArrowPathIcon className="w-5 h-5 animate-spin text-amber-700 shrink-0" />
              <span>{GEMINI_MODEL_LABEL} に相談しています…</span>
            </div>
          )}

          {/* API エラー表示＋1 タップフォールバック */}
          {consultMode === 'api' && apiError && !isConsultingApi && (
            <div
              role="alert"
              className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl space-y-3"
            >
              <p className="text-xs font-bold text-rose-900 leading-relaxed">
                {apiError.message}
              </p>
              <div className="flex flex-wrap gap-2">
                {promptResult.ok && apiError.shouldSuggestFallback && (
                  <button
                    type="button"
                    onClick={handleFallbackToPromptCopy}
                    className="min-h-touch px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-xl transition flex items-center gap-1.5 shadow-xs"
                  >
                    <CopyIcon className="w-4 h-4 shrink-0" />
                    <span>プロンプトをコピーして切替</span>
                  </button>
                )}
                {(apiError.code === 'invalid_api_key' || apiError.code === 'model_not_found') && (
                  <button
                    type="button"
                    onClick={() => setIsApiSettingsOpen(true)}
                    className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition"
                  >
                    API 設定を開く
                  </button>
                )}
                {apiError.retryable && promptResult.ok && isApiKeyConfigured && (
                  <button
                    type="button"
                    onClick={handleConsultViaApi}
                    className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition"
                  >
                    もう一度試す
                  </button>
                )}
              </div>
            </div>
          )}

          {/* API 提案結果カード */}
          {consultMode === 'api' && apiResult && !isConsultingApi && (
            <div
              aria-label="Gemini 提案結果"
              className="p-4 bg-emerald-50/40 border border-emerald-200 rounded-2xl space-y-3"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap border-b border-emerald-200/80 pb-2">
                <div className="flex items-center gap-1.5">
                  <SparklesIcon className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="text-xs font-bold text-emerald-950">提案結果</span>
                </div>
                <span className="text-[11px] font-medium text-emerald-900">
                  {apiResult.modelId}（{apiResult.totalGroups}銘柄・{apiResult.totalBottles}本対象）
                </span>
              </div>

              {isApiResultStale && (
                <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-1.5">
                  ※現在の条件が結果生成時から変更されています。「Gemini に相談する」で再相談できます。
                </p>
              )}

              {apiResult.truncated && (
                <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-1.5">
                  ※応答が長いため途中で切れた可能性があります。種類を絞るか外部 Gemini も併用してください。
                </p>
              )}

              <div className="space-y-2.5 bg-white p-3.5 rounded-xl border border-emerald-200/70">
                {renderResponseBlocks(parsedApiBlocks)}
              </div>

              <div className="flex flex-wrap gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={handleCopyApiResult}
                  className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition flex items-center gap-1.5"
                >
                  {copiedResult ? (
                    <>
                      <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>結果をコピーしました</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="w-4 h-4 shrink-0" />
                      <span>結果をコピー</span>
                    </>
                  )}
                </button>
                {promptResult.ok && (
                  <button
                    type="button"
                    onClick={handleFallbackToPromptCopy}
                    className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-700 border border-stone-300 font-semibold text-xs rounded-xl transition"
                  >
                    プロンプトをコピーして切替
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 折りたたみ式プロンプトプレビュー（両方式で共通表示） */}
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
                className="w-full p-3 bg-white border-t border-stone-200 text-[11px] text-stone-700 font-mono leading-relaxed resize-y outline-hidden select-text"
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
          disabled={
            isAtInitialState &&
            !copied &&
            !copiedResult &&
            clipboardError === null &&
            apiResult === null &&
            apiError === null &&
            !isConsultingApi
          }
          className="min-h-touch px-2.5 text-xs font-semibold text-stone-600 hover:text-stone-900 hover:bg-stone-200/60 disabled:opacity-40 rounded-xl transition shrink-0"
        >
          入力をクリア
        </button>

        <div className="flex items-center gap-2 ml-auto">
          {consultMode === 'api' && isConsultingApi ? (
            <button
              type="button"
              onClick={handleCancelApiRequest}
              className="min-h-touch px-4 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs sm:text-sm rounded-xl transition shrink-0"
            >
              キャンセル
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="min-h-touch px-3 bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition shrink-0"
            >
              閉じる
            </button>
          )}

          {consultMode === 'api' ? (
            <button
              type="button"
              onClick={handleConsultViaApi}
              disabled={!promptResult.ok || !isApiKeyConfigured || isConsultingApi}
              className="min-h-touch px-3.5 sm:px-5 bg-stone-900 hover:bg-stone-800 disabled:bg-stone-200 text-white disabled:text-stone-400 font-bold text-xs sm:text-sm rounded-xl transition shadow-xs flex items-center justify-center gap-1.5 shrink-0"
            >
              {isConsultingApi ? (
                <>
                  <ArrowPathIcon className="w-4 h-4 animate-spin shrink-0" />
                  <span>相談中...</span>
                </>
              ) : (
                <>
                  <SparklesIcon className="w-4 h-4 shrink-0" />
                  <span>Gemini に相談する</span>
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCopyPrompt}
              disabled={!promptResult.ok}
              className={`min-h-touch px-3.5 sm:px-5 font-bold text-xs sm:text-sm rounded-xl transition shadow-xs flex items-center justify-center gap-1.5 shrink-0 ${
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
          )}
        </div>
      </div>
    </ModalShell>
  );
};

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { SakeCategory } from '../types/sake';
import { copyTextToClipboard } from '../utils/clipboard';
import { CategoryBadge } from './Badge';
import { CloseIcon, CopyIcon, CheckIcon, SparklesIcon, ArrowPathIcon } from './Icons';
import { ModalShell } from './ModalShell';

export interface GeminiWizardStepItem {
  key: string;
  label: string;
}

export interface GeminiWizardFailureInfo {
  tone?: 'rose' | 'amber';
  title: string;
  reasons: string[];
  hint: string;
  unchangedNotice: string;
}

export interface GeminiWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  ariaLabel: string;
  panelClassName: string;
  category: SakeCategory;
  badgeLabel: string;
  bottleTitle: string;
  steps: readonly [GeminiWizardStepItem, GeminiWizardStepItem, GeminiWizardStepItem];
  currentStepIndex: 0 | 1 | 2;
  isSubmitting: boolean;
  headerSlot?: React.ReactNode;
  /* Step 1 */
  renderStep1Body: () => React.ReactNode;
  step1PrimaryLabel: string;
  step1PrimaryDisabled?: boolean;
  step1PrimaryIcon?: 'copy' | 'sparkles';
  step1IsBusy?: boolean;
  step1BusyLabel?: string;
  onStep1Cancel?: () => void;
  onStep1PrimaryAction?: () => Promise<void> | void;
  onStep1GeneratePrompt: () => string | null;
  /* Step 2 */
  generatedPrompt: string;
  step2PromptHeaderTitle: string;
  step2ContextSlot?: React.ReactNode;
  step2SafetyGuide: string;
  jsonInputId: string;
  jsonText: string;
  onChangeJsonText: (value: string) => void;
  jsonInputPlaceholder: string;
  parseFailure: GeminiWizardFailureInfo | null;
  step2BackLabel: string;
  onBackToStep1: () => void;
  step2ValidateLabel: string;
  onValidateJson: () => void;
  /* Step 3 */
  renderStep3Body: () => React.ReactNode;
  step3ExtraSlot?: React.ReactNode;
  saveError: string | null;
  onBackToStep2: () => void;
  confirmLabel: string;
  canConfirm: boolean;
  onConfirm: () => Promise<void> | void;
}

/**
 * Gemini 3 ステップ相談ウィザードの共通モーダル枠
 * （説明修正モーダル・相場目安再推定モーダルで共有）
 */
export const GeminiWizardModal: React.FC<GeminiWizardModalProps> = ({
  isOpen,
  onClose,
  ariaLabel,
  panelClassName,
  category,
  badgeLabel,
  bottleTitle,
  steps,
  currentStepIndex,
  isSubmitting,
  headerSlot,
  renderStep1Body,
  step1PrimaryLabel,
  step1PrimaryDisabled = false,
  step1PrimaryIcon = 'copy',
  step1IsBusy = false,
  step1BusyLabel = '処理中...',
  onStep1Cancel,
  onStep1PrimaryAction,
  onStep1GeneratePrompt,
  generatedPrompt,
  step2PromptHeaderTitle,
  step2ContextSlot,
  step2SafetyGuide,
  jsonInputId,
  jsonText,
  onChangeJsonText,
  jsonInputPlaceholder,
  parseFailure,
  step2BackLabel,
  onBackToStep1,
  step2ValidateLabel,
  onValidateJson,
  renderStep3Body,
  step3ExtraSlot,
  saveError,
  onBackToStep2,
  confirmLabel,
  canConfirm,
  onConfirm,
}) => {
  const [copied, setCopied] = useState<boolean>(false);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [showStep2PromptPreview, setShowStep2PromptPreview] = useState<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      clearCopyTimer();
      setCopied(false);
      setClipboardNotice(null);
      setShowStep2PromptPreview(false);
    }
  }, [isOpen, clearCopyTimer]);

  useEffect(() => clearCopyTimer, [clearCopyTimer]);

  const copyPromptWithFeedback = async (prompt: string) => {
    clearCopyTimer();
    const didCopy = await copyTextToClipboard(prompt);
    setCopied(didCopy);
    if (!didCopy) {
      setClipboardNotice(
        '自動コピーできなかったため、下の「生成されたプロンプト」から手動でコピーしてください。'
      );
      setShowStep2PromptPreview(true);
    } else {
      setClipboardNotice(null);
      setShowStep2PromptPreview(false);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 3000);
    }
  };

  const handleStep1Primary = async () => {
    if (onStep1PrimaryAction) {
      await onStep1PrimaryAction();
      return;
    }
    setClipboardNotice(null);
    const prompt = onStep1GeneratePrompt();
    if (prompt === null) {
      return;
    }
    await copyPromptWithFeedback(prompt);
  };

  const handleRecopyPrompt = async () => {
    if (!generatedPrompt) return;
    await copyPromptWithFeedback(generatedPrompt);
  };

  const handleStep2Back = () => {
    clearCopyTimer();
    setCopied(false);
    setClipboardNotice(null);
    setShowStep2PromptPreview(false);
    onBackToStep1();
  };

  const failureTone = parseFailure?.tone ?? 'rose';

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel={ariaLabel}
      zLayer="nested"
      closeDisabled={isSubmitting}
      panelClassName={panelClassName}
    >
      {/* ヘッダー */}
      <div className="sticky top-0 z-20 bg-stone-50 border-b border-stone-200 px-4 py-3 shrink-0 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <CategoryBadge category={category} />
              <span className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                {badgeLabel}
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-bold text-stone-900 mt-1 truncate">
              {bottleTitle || '名称未設定のお酒'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="閉じる"
            className="min-h-touch min-w-touch p-2 -mr-2 -mt-1 text-stone-400 hover:text-stone-700 disabled:opacity-40 rounded-full hover:bg-stone-200 transition flex items-center justify-center shrink-0"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        {headerSlot}

        {/* ステップインジケータ */}
        <div className="grid grid-cols-3 gap-1.5" aria-label="進行ステップ">
          {steps.map((item, idx) => {
            const isCurrent = idx === currentStepIndex;
            const isCompleted = idx < currentStepIndex;
            return (
              <div
                key={item.key}
                className={`px-2 py-1.5 rounded-xl text-[11px] font-bold text-center border transition ${
                  isCurrent
                    ? 'bg-stone-900 text-white border-stone-900'
                    : isCompleted
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-white text-stone-400 border-stone-200'
                }`}
              >
                {item.label}
              </div>
            );
          })}
        </div>
      </div>

      {/* スクロール可能ボディ */}
      <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
        {currentStepIndex === 0 && renderStep1Body()}

        {currentStepIndex === 1 && (
          <div className="space-y-4">
            {copied && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center gap-2">
                <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  プロンプトをコピーしました。Gemini に貼り付けて実行し、返ってきた JSON を下に入力してください。
                </span>
              </div>
            )}

            {clipboardNotice && (
              <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl font-medium">
                {clipboardNotice}
              </div>
            )}

            <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-2xl space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-stone-700">
                  {step2PromptHeaderTitle}
                </span>
                <button
                  type="button"
                  onClick={handleRecopyPrompt}
                  className="min-h-touch px-3 py-1.5 bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 transition"
                >
                  <CopyIcon className="w-3.5 h-3.5" />
                  <span>プロンプトを再コピー</span>
                </button>
              </div>

              {step2ContextSlot}

              <div className={step2ContextSlot ? 'pt-1' : undefined}>
                <button
                  type="button"
                  onClick={() => setShowStep2PromptPreview((prev) => !prev)}
                  className="min-h-touch text-xs font-bold text-stone-600 hover:text-stone-900 underline"
                >
                  {showStep2PromptPreview
                    ? '生成されたプロンプトを閉じる ▲'
                    : '生成されたプロンプトを表示 ▼'}
                </button>
                {showStep2PromptPreview && (
                  <pre className="mt-2 p-3 bg-white border border-stone-200 rounded-xl text-[11px] text-stone-700 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto select-all">
                    {generatedPrompt}
                  </pre>
                )}
              </div>
            </div>

            <p className="text-xs text-stone-600 bg-stone-50 border border-stone-200 p-3 rounded-xl leading-relaxed">
              {step2SafetyGuide}
            </p>

            <div className="space-y-1.5">
              <label
                htmlFor={jsonInputId}
                className="block text-xs font-bold text-stone-800"
              >
                Gemini が返した結果 JSON を貼り付けてください
              </label>
              <textarea
                id={jsonInputId}
                value={jsonText}
                onChange={(e) => onChangeJsonText(e.target.value)}
                rows={7}
                placeholder={jsonInputPlaceholder}
                className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-xs font-mono outline-hidden transition"
              />
            </div>

            {parseFailure && (
              <div
                className={`p-3.5 text-xs rounded-2xl border space-y-2 ${
                  failureTone === 'amber'
                    ? 'bg-amber-50 border-amber-300 text-amber-950'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`font-bold ${
                      failureTone === 'amber' ? '' : 'text-rose-950'
                    }`}
                  >
                    {parseFailure.title}
                  </span>
                </div>
                <ul
                  className={`list-disc list-inside space-y-0.5 font-medium ${
                    failureTone === 'amber' ? '' : 'text-rose-800'
                  }`}
                >
                  {parseFailure.reasons.map((reason, i) => (
                    <li key={i}>{reason}</li>
                  ))}
                </ul>
                <p
                  className={`text-[11px] bg-white/80 p-2 rounded-lg border ${
                    failureTone === 'amber'
                      ? 'border-stone-200'
                      : 'text-rose-800 border-rose-200'
                  }`}
                >
                  対処方法: {parseFailure.hint}
                </p>
                <p
                  className={`text-[11px] font-bold ${
                    failureTone === 'amber' ? '' : 'text-rose-950'
                  }`}
                >
                  {parseFailure.unchangedNotice}
                </p>
              </div>
            )}
          </div>
        )}

        {currentStepIndex === 2 && (
          <>
            {renderStep3Body()}
            {step3ExtraSlot}
            {saveError && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium">
                {saveError}
              </div>
            )}
          </>
        )}
      </div>

      {/* フッター */}
      <div className="p-3 sm:p-4 bg-stone-50 border-t border-stone-200 flex flex-wrap gap-2 md:justify-end shrink-0">
        {currentStepIndex === 0 && (
          <>
            {step1IsBusy && onStep1Cancel ? (
              <button
                type="button"
                onClick={onStep1Cancel}
                className="w-1/3 md:w-auto md:px-5 min-h-touch bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm rounded-xl transition"
              >
                キャンセル
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="w-1/3 md:w-auto md:px-5 min-h-touch bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-sm rounded-xl transition"
              >
                キャンセル
              </button>
            )}
            <button
              type="button"
              onClick={handleStep1Primary}
              disabled={step1PrimaryDisabled || step1IsBusy}
              className="flex-1 md:flex-none md:min-w-[230px] md:px-6 min-h-touch bg-stone-900 hover:bg-stone-800 disabled:bg-stone-200 disabled:text-stone-400 text-white font-bold text-sm rounded-xl transition shadow-xs flex items-center justify-center gap-2"
            >
              {step1IsBusy ? (
                <>
                  <ArrowPathIcon className="w-4 h-4 animate-spin shrink-0" />
                  <span>{step1BusyLabel}</span>
                </>
              ) : (
                <>
                  {step1PrimaryIcon === 'sparkles' ? (
                    <SparklesIcon className="w-4 h-4 shrink-0" />
                  ) : (
                    <CopyIcon className="w-4 h-4 shrink-0" />
                  )}
                  <span>{step1PrimaryLabel}</span>
                </>
              )}
            </button>
          </>
        )}

        {currentStepIndex === 1 && (
          <>
            <button
              type="button"
              onClick={handleStep2Back}
              className="min-h-touch px-3.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition"
            >
              {step2BackLabel}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-touch px-3.5 bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={onValidateJson}
              disabled={!jsonText.trim()}
              className="flex-1 md:flex-none md:min-w-[200px] md:px-6 min-h-touch bg-amber-500 hover:bg-amber-600 disabled:bg-stone-200 text-white disabled:text-stone-400 font-bold text-sm rounded-xl transition shadow-xs flex items-center justify-center gap-1.5"
            >
              <SparklesIcon className="w-4 h-4" />
              <span>{step2ValidateLabel}</span>
            </button>
          </>
        )}

        {currentStepIndex === 2 && (
          <>
            <button
              type="button"
              onClick={onBackToStep2}
              disabled={isSubmitting}
              className="min-h-touch px-3.5 bg-white hover:bg-stone-100 disabled:opacity-50 border border-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition"
            >
              JSON貼り付けに戻る
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="min-h-touch px-3.5 bg-stone-200 hover:bg-stone-300 disabled:opacity-50 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isSubmitting || !canConfirm}
              className="flex-1 md:flex-none md:min-w-[240px] md:px-6 min-h-touch bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-300 text-white font-bold text-sm rounded-xl transition shadow-xs flex items-center justify-center gap-1.5"
            >
              <CheckIcon className="w-4 h-4" />
              <span>{isSubmitting ? '保存中...' : confirmLabel}</span>
            </button>
          </>
        )}
      </div>
    </ModalShell>
  );
};

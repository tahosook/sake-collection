import React, { useState, useEffect } from 'react';
import {
  MAX_CORRECTION_SOURCE_URLS,
  MAX_CORRECTION_NOTE_LENGTH,
  DESCRIPTION_MIN_GUIDELINE_CHARS,
  DESCRIPTION_MAX_GUIDELINE_CHARS,
  ExplanationCorrectionTarget,
  ExplanationCorrectionProposal,
  ExplanationCorrectionFailure,
  DescriptionFieldKey,
  validateCorrectionUrls,
  buildExplanationCorrectionPrompt,
  parseAndValidateExplanationCorrectionJson,
  diffSakeDescriptions,
} from '../domain/explanationCorrection';
import { CategoryBadge } from './Badge';
import {
  CloseIcon,
  CopyIcon,
  CheckIcon,
  SparklesIcon,
  PlusIcon,
  TrashIcon,
} from './Icons';

export interface ExplanationCorrectionModalProps {
  isOpen: boolean;
  target: ExplanationCorrectionTarget;
  mode: 'save' | 'applyToForm';
  onClose: () => void;
  onConfirm: (proposal: ExplanationCorrectionProposal) => Promise<void> | void;
}

type CorrectionStep = 'input_url' | 'paste_json' | 'compare';

const STEP_LABELS: Array<{ key: CorrectionStep; label: string }> = [
  { key: 'input_url', label: '1. URL入力' },
  { key: 'paste_json', label: '2. 結果貼り付け' },
  { key: 'compare', label: '3. 比較して確定' },
];

const DESCRIPTION_SECTIONS: Array<{ key: DescriptionFieldKey; title: string }> = [
  { key: 'summary', title: '① ひとことで' },
  { key: 'tasteProfile', title: '② 味わい' },
  { key: 'background', title: '③ 背景・歴史' },
  { key: 'servingSuggestion', title: '④ おすすめの飲み方' },
];

function canonicalizeUrlForMatch(rawUrl: string): string {
  try {
    return new URL(rawUrl.trim()).href;
  } catch {
    return rawUrl.trim();
  }
}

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

export const ExplanationCorrectionModal: React.FC<ExplanationCorrectionModalProps> = ({
  isOpen,
  target,
  mode,
  onClose,
  onConfirm,
}) => {
  const [step, setStep] = useState<CorrectionStep>('input_url');
  const [primaryUrl, setPrimaryUrl] = useState<string>('');
  const [extraUrls, setExtraUrls] = useState<string[]>([]);
  const [correctionNote, setCorrectionNote] = useState<string>('');
  const [submittedUrls, setSubmittedUrls] = useState<string[]>([]);
  const [generatedPrompt, setGeneratedPrompt] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [showPromptPreview, setShowPromptPreview] = useState<boolean>(false);
  const [urlErrors, setUrlErrors] = useState<string[]>([]);
  const [jsonText, setJsonText] = useState<string>('');
  const [parseFailure, setParseFailure] = useState<ExplanationCorrectionFailure | null>(null);
  const [proposal, setProposal] = useState<ExplanationCorrectionProposal | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setStep('input_url');
    setPrimaryUrl('');
    setExtraUrls([]);
    setCorrectionNote('');
    setSubmittedUrls([]);
    setGeneratedPrompt('');
    setCopied(false);
    setClipboardNotice(null);
    setShowPromptPreview(false);
    setUrlErrors([]);
    setJsonText('');
    setParseFailure(null);
    setProposal(null);
    setIsSubmitting(false);
    setSaveError(null);
  }, [isOpen]);

  if (!isOpen) return null;

  const allRawUrls = [primaryUrl, ...extraUrls];
  const canAddExtraUrl = 1 + extraUrls.length < MAX_CORRECTION_SOURCE_URLS;

  // Step 1 でプレビュー展開時のみプロンプトを構築
  let livePromptPreview: string | null = null;
  if (step === 'input_url' && showPromptPreview) {
    const check = validateCorrectionUrls(allRawUrls);
    if (check.valid) {
      livePromptPreview = buildExplanationCorrectionPrompt(target, {
        sourceUrls: check.normalizedUrls,
        correctionNote,
      });
    }
  }

  const handleAddExtraUrl = () => {
    if (!canAddExtraUrl) return;
    setExtraUrls((prev) => [...prev, '']);
  };

  const handleChangeExtraUrl = (index: number, value: string) => {
    setExtraUrls((prev) => prev.map((item, i) => (i === index ? value : item)));
    setUrlErrors([]);
  };

  const handleRemoveExtraUrl = (index: number) => {
    setExtraUrls((prev) => prev.filter((_, i) => i !== index));
    setUrlErrors([]);
  };

  const handleGenerateAndCopyPrompt = async () => {
    setUrlErrors([]);
    setClipboardNotice(null);

    const validation = validateCorrectionUrls(allRawUrls);
    if (!validation.valid) {
      setUrlErrors(validation.errors);
      return;
    }

    const prompt = buildExplanationCorrectionPrompt(target, {
      sourceUrls: validation.normalizedUrls,
      correctionNote,
    });

    setSubmittedUrls(validation.normalizedUrls);
    setGeneratedPrompt(prompt);
    setParseFailure(null);
    setProposal(null);
    setSaveError(null);

    const didCopy = await copyTextToClipboard(prompt);
    setCopied(didCopy);
    if (!didCopy) {
      setClipboardNotice(
        '自動コピーできなかったため、下の「生成されたプロンプト」から手動でコピーしてください。'
      );
      setShowPromptPreview(true);
    } else {
      setShowPromptPreview(false);
      setTimeout(() => setCopied(false), 3000);
    }

    setStep('paste_json');
  };

  const handleRecopyPrompt = async () => {
    if (!generatedPrompt) return;
    const didCopy = await copyTextToClipboard(generatedPrompt);
    setCopied(didCopy);
    if (didCopy) {
      setClipboardNotice(null);
      setTimeout(() => setCopied(false), 3000);
    } else {
      setClipboardNotice(
        '自動コピーできなかったため、下の「生成されたプロンプト」から手動でコピーしてください。'
      );
      setShowPromptPreview(true);
    }
  };

  const handleBackToUrlInput = () => {
    setParseFailure(null);
    setProposal(null);
    setSaveError(null);
    setClipboardNotice(null);
    setStep('input_url');
  };

  const handleValidateJson = () => {
    setParseFailure(null);
    setSaveError(null);

    const result = parseAndValidateExplanationCorrectionJson(jsonText, {
      submittedUrls,
    });
    if (!result.success) {
      setParseFailure(result.failure);
      return;
    }

    setProposal(result.proposal);
    setStep('compare');
  };

  const handleConfirmProposal = async () => {
    if (!proposal || isSubmitting) return;
    setIsSubmitting(true);
    setSaveError(null);
    try {
      await onConfirm(proposal);
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : '説明の保存に失敗しました。もう一度お試しください。'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const submittedKeySet = new Set(submittedUrls.map(canonicalizeUrlForMatch));
  const diff = proposal
    ? diffSakeDescriptions(
        { description: target.description, sources: target.sources },
        { description: proposal.description, sources: proposal.sources }
      )
    : null;

  const currentStepIndex = STEP_LABELS.findIndex((s) => s.key === step);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 overflow-hidden sm:overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="お酒の説明を修正"
    >
      <div className="bg-white w-full max-w-lg md:max-w-3xl lg:max-w-4xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[92vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden animate-in fade-in duration-200">
        {/* ヘッダー */}
        <div className="sticky top-0 z-20 bg-stone-50 border-b border-stone-200 px-4 py-3 shrink-0 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <CategoryBadge category={target.category} />
                <span className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  URLから説明を作り直す
                </span>
              </div>
              <h2 className="text-base sm:text-lg font-bold text-stone-900 mt-1 truncate">
                {target.name || '名称未設定のお酒'}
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

          {/* ステップインジケータ */}
          <div className="grid grid-cols-3 gap-1.5" aria-label="進行ステップ">
            {STEP_LABELS.map((item, idx) => {
              const isCurrent = item.key === step;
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
          {/* Step 1: URL 入力 */}
          {step === 'input_url' && (
            <div className="space-y-4">
              <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1 leading-relaxed">
                <p className="font-bold">
                  正しい情報源の URL（蔵元・公式ページ・正規販売店など）を指定してください
                </p>
                <p className="text-[11px] text-amber-900">
                  4部構成（300〜500字目安）・事実ベース・不明点は「不明」と明記するルールで再生成用プロンプトを作ります。購入情報や感想メモはプロンプトに含まれません。
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="correction-primary-url"
                    className="block text-xs font-bold text-stone-800 mb-1"
                  >
                    正しい情報源の URL <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="correction-primary-url"
                    type="url"
                    value={primaryUrl}
                    onChange={(e) => {
                      setPrimaryUrl(e.target.value);
                      setUrlErrors([]);
                    }}
                    placeholder="https://example.com/official/product"
                    className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                  />
                </div>

                {extraUrls.map((extraUrl, idx) => (
                  <div key={idx} className="space-y-1">
                    <label
                      htmlFor={`correction-extra-url-${idx}`}
                      className="block text-xs font-medium text-stone-700"
                    >
                      追加の参考 URL（任意 #{idx + 2}）
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={`correction-extra-url-${idx}`}
                        type="url"
                        value={extraUrl}
                        onChange={(e) => handleChangeExtraUrl(idx, e.target.value)}
                        placeholder="https://example.com/importer/detail"
                        className="flex-1 min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveExtraUrl(idx)}
                        aria-label={`追加URL ${idx + 2} を削除`}
                        className="min-h-touch min-w-touch p-2 text-rose-600 hover:bg-rose-50 rounded-xl border border-stone-200 flex items-center justify-center transition shrink-0"
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}

                {canAddExtraUrl && (
                  <button
                    type="button"
                    onClick={handleAddExtraUrl}
                    className="min-h-touch px-3 py-1.5 bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold rounded-xl border border-stone-300 transition inline-flex items-center gap-1.5"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>参考URLを追加（最大{MAX_CORRECTION_SOURCE_URLS}件まで）</span>
                  </button>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="correction-note"
                      className="block text-xs font-bold text-stone-700"
                    >
                      修正ポイントの補足メモ（任意）
                    </label>
                    <span className="text-[11px] text-stone-400">
                      {correctionNote.length}/{MAX_CORRECTION_NOTE_LENGTH}
                    </span>
                  </div>
                  <input
                    id="correction-note"
                    type="text"
                    maxLength={MAX_CORRECTION_NOTE_LENGTH}
                    value={correctionNote}
                    onChange={(e) => setCorrectionNote(e.target.value)}
                    placeholder="例: 同名の別銘柄と混同されているため、指定URLの蔵元に修正したい"
                    className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                  />
                </div>
              </div>

              {urlErrors.length > 0 && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl space-y-1 font-medium">
                  <p className="font-bold">URL を確認してください（現在の説明は変更されていません）:</p>
                  <ul className="list-disc list-inside space-y-0.5">
                    {urlErrors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 生成されるプロンプトの折りたたみプレビュー */}
              <div className="border border-stone-200 rounded-2xl overflow-hidden bg-stone-50">
                <button
                  type="button"
                  onClick={() => setShowPromptPreview((prev) => !prev)}
                  className="w-full min-h-touch px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-stone-700 hover:bg-stone-100 transition"
                >
                  <span>生成されるプロンプトを確認</span>
                  <span>{showPromptPreview ? '閉じる ▲' : '開く ▼'}</span>
                </button>
                {showPromptPreview && (
                  <div className="p-3 border-t border-stone-200 bg-white">
                    {livePromptPreview ? (
                      <pre className="text-[11px] text-stone-700 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto">
                        {livePromptPreview}
                      </pre>
                    ) : (
                      <p className="text-xs text-stone-500">
                        有効な公開 URL（http:// または https://）を入力すると、ここにプロンプトが表示されます。
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Step 2: Gemini 回答 JSON 貼り付け */}
          {step === 'paste_json' && (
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

              {/* 参照 URL 一覧と再コピー */}
              <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-2xl space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold text-stone-700">
                    指定した情報源 URL（確定時に出典へ記録されます）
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
                <ul className="space-y-1 text-xs text-stone-700">
                  {submittedUrls.map((url, idx) => (
                    <li key={idx} className="truncate font-mono text-[11px] bg-white px-2.5 py-1.5 rounded-lg border border-stone-200">
                      {idx + 1}. {url}
                    </li>
                  ))}
                </ul>

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowPromptPreview((prev) => !prev)}
                    className="min-h-touch text-xs font-bold text-stone-600 hover:text-stone-900 underline"
                  >
                    {showPromptPreview ? '生成されたプロンプトを閉じる ▲' : '生成されたプロンプトを表示 ▼'}
                  </button>
                  {showPromptPreview && (
                    <pre className="mt-2 p-3 bg-white border border-stone-200 rounded-xl text-[11px] text-stone-700 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto select-all">
                      {generatedPrompt}
                    </pre>
                  )}
                </div>
              </div>

              {/* 安心ガイド */}
              <p className="text-xs text-stone-600 bg-stone-50 border border-stone-200 p-3 rounded-xl leading-relaxed">
                ※URL の内容が取得できないと Gemini に言われた場合でも、キャンセルすれば現在の説明はそのまま残ります。
              </p>

              {/* JSON 貼り付け欄 */}
              <div className="space-y-1.5">
                <label
                  htmlFor="correction-json-input"
                  className="block text-xs font-bold text-stone-800"
                >
                  Gemini が返した結果 JSON を貼り付けてください
                </label>
                <textarea
                  id="correction-json-input"
                  value={jsonText}
                  onChange={(e) => {
                    setJsonText(e.target.value);
                    if (parseFailure) setParseFailure(null);
                  }}
                  rows={7}
                  placeholder={'```json\n{\n  "status": "ok",\n  "description": {\n    "summary": "...",\n    ...\n  }\n}\n```'}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-xs font-mono outline-none transition"
                />
              </div>

              {/* 失敗表示（現在説明不変の明示） */}
              {parseFailure && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 text-rose-900 text-xs rounded-2xl space-y-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-rose-950">{parseFailure.title}</span>
                    {parseFailure.errorCode && (
                      <span className="text-[10px] font-mono font-bold bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full border border-rose-300">
                        {parseFailure.errorCode}
                      </span>
                    )}
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-rose-800 font-medium">
                    {parseFailure.reasons.map((reason, i) => (
                      <li key={i}>{reason}</li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-rose-800 bg-white/80 p-2 rounded-lg border border-rose-200">
                    対処方法: {parseFailure.hint}
                  </p>
                  <p className="text-[11px] font-bold text-rose-950">
                    ※現在の説明と出典は一切変更されていません。
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Step 3: Before / After 比較・確認 */}
          {step === 'compare' && proposal && diff && (
            <div className="space-y-4">
              {/* サマリー・文字数表示 */}
              <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <p className="font-bold text-stone-900">
                    現在の説明と修正案を見比べて、確定してください
                  </p>
                  <p className="text-[11px] text-stone-600">
                    {diff.hasAnyChange
                      ? `変更箇所: ${diff.changedFields.length}項目${diff.hasSourcesChange ? ' ＋ 出典' : ''}`
                      : '現在の内容と同一です（確定すると出典・保護設定のみ最新化されます）'}
                  </p>
                </div>
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-white border border-stone-300 font-bold text-stone-800 shrink-0 self-start sm:self-auto">
                  合計 {proposal.characterCount}字（目安: {DESCRIPTION_MIN_GUIDELINE_CHARS}〜{DESCRIPTION_MAX_GUIDELINE_CHARS}字）
                </span>
              </div>

              {/* 警告バナー */}
              {proposal.warnings.length > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl space-y-1 font-medium">
                  <span className="font-bold block">確認事項:</span>
                  <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                    {proposal.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* デスクトップ用 2 カラム見出し */}
              <div className="hidden md:grid md:grid-cols-2 md:gap-4 px-1">
                <div className="text-xs font-bold text-stone-500 uppercase tracking-wider">
                  現在の説明
                </div>
                <div className="text-xs font-bold text-emerald-800 uppercase tracking-wider">
                  修正案（新しい説明）
                </div>
              </div>

              {/* 4部構成の比較行（モバイルは項目別縦並び、md以上は左右並列） */}
              <div className="space-y-3">
                {DESCRIPTION_SECTIONS.map(({ key, title }) => {
                  const currentText = target.description?.[key]?.trim() ?? '';
                  const proposedText = proposal.description[key].trim();
                  const isChanged = diff.changedFields.includes(key);

                  return (
                    <div
                      key={key}
                      className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-4"
                    >
                      {/* 現在 */}
                      <div className="p-3.5 rounded-2xl border border-stone-200 bg-stone-50 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-stone-600">{title}</span>
                          <span className="md:hidden text-[10px] font-bold text-stone-500 bg-white px-2 py-0.5 rounded-full border border-stone-200">
                            現在
                          </span>
                        </div>
                        {target.description === null ? (
                          <p className="text-xs text-stone-400 italic">（未登録）</p>
                        ) : currentText ? (
                          <p className="text-xs sm:text-sm text-stone-700 leading-relaxed whitespace-pre-wrap">
                            {currentText}
                          </p>
                        ) : (
                          <p className="text-xs text-stone-400 italic">（空欄）</p>
                        )}
                      </div>

                      {/* 修正案 */}
                      <div
                        className={`p-3.5 rounded-2xl border space-y-1.5 ${
                          isChanged
                            ? 'border-emerald-300 bg-emerald-50/50'
                            : 'border-stone-200 bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-stone-800">{title}</span>
                          <div className="flex items-center gap-1.5">
                            <span className="md:hidden text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                              修正案
                            </span>
                            {isChanged && (
                              <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-full">
                                変更あり
                              </span>
                            )}
                          </div>
                        </div>
                        {proposedText ? (
                          <p className="text-xs sm:text-sm text-stone-900 leading-relaxed whitespace-pre-wrap font-medium">
                            {proposedText}
                          </p>
                        ) : (
                          <p className="text-xs text-stone-400 italic">（空欄）</p>
                        )}
                      </div>
                    </div>
                  );
                })}

                {/* 出典 URL の比較 */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-4 pt-1">
                  {/* 現在の出典 */}
                  <div className="p-3.5 rounded-2xl border border-stone-200 bg-stone-50 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-stone-600">出典 URL</span>
                      <span className="md:hidden text-[10px] font-bold text-stone-500 bg-white px-2 py-0.5 rounded-full border border-stone-200">
                        現在
                      </span>
                    </div>
                    {target.sources.length > 0 ? (
                      <ul className="space-y-1 text-xs">
                        {target.sources.map((src, idx) => (
                          <li key={idx} className="text-stone-600 break-all">
                            {src.title && <span className="font-semibold block">{src.title}</span>}
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline hover:text-stone-900"
                            >
                              {src.url}
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-stone-400 italic">（出典なし）</p>
                    )}
                  </div>

                  {/* 新しい出典 */}
                  <div
                    className={`p-3.5 rounded-2xl border space-y-1.5 ${
                      diff.hasSourcesChange
                        ? 'border-emerald-300 bg-emerald-50/50'
                        : 'border-stone-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-stone-800">新しい出典 URL</span>
                      <div className="flex items-center gap-1.5">
                        <span className="md:hidden text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                          修正案
                        </span>
                        {diff.hasSourcesChange && (
                          <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-full">
                            更新
                          </span>
                        )}
                      </div>
                    </div>
                    <ul className="space-y-1.5 text-xs">
                      {proposal.sources.map((src, idx) => {
                        const isSubmitted = submittedKeySet.has(canonicalizeUrlForMatch(src.url));
                        return (
                          <li key={idx} className="text-stone-800 break-all">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {isSubmitted && (
                                <span className="text-[10px] font-bold bg-emerald-600 text-white px-1.5 py-0.5 rounded">
                                  指定URL
                                </span>
                              )}
                              {src.title && <span className="font-bold">{src.title}</span>}
                            </div>
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-stone-700 underline hover:text-stone-950 block mt-0.5"
                            >
                              {src.url}
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="text-[11px] text-stone-500 pt-1">
                      ※確定すると出典リストはこの新しい内容へ更新されます。
                    </p>
                  </div>
                </div>
              </div>

              {saveError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium">
                  {saveError}
                </div>
              )}
            </div>
          )}
        </div>

        {/* フッター */}
        <div className="p-3 sm:p-4 bg-stone-50 border-t border-stone-200 flex flex-wrap gap-2 md:justify-end shrink-0">
          {step === 'input_url' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="w-1/3 md:w-auto md:px-5 min-h-touch bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-sm rounded-xl transition"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleGenerateAndCopyPrompt}
                className="flex-1 md:flex-none md:min-w-[230px] md:px-6 min-h-touch bg-stone-900 hover:bg-stone-800 text-white font-bold text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-2"
              >
                <CopyIcon className="w-4 h-4" />
                <span>プロンプトを作成してコピー</span>
              </button>
            </>
          )}

          {step === 'paste_json' && (
            <>
              <button
                type="button"
                onClick={handleBackToUrlInput}
                className="min-h-touch px-3.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition"
              >
                URL入力に戻る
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
                onClick={handleValidateJson}
                disabled={!jsonText.trim()}
                className="flex-1 md:flex-none md:min-w-[200px] md:px-6 min-h-touch bg-amber-500 hover:bg-amber-600 disabled:bg-stone-200 text-white disabled:text-stone-400 font-bold text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-1.5"
              >
                <SparklesIcon className="w-4 h-4" />
                <span>修正案を確認する</span>
              </button>
            </>
          )}

          {step === 'compare' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setSaveError(null);
                  setStep('paste_json');
                }}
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
                onClick={handleConfirmProposal}
                disabled={isSubmitting || !proposal}
                className="flex-1 md:flex-none md:min-w-[240px] md:px-6 min-h-touch bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-300 text-white font-bold text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-1.5"
              >
                <CheckIcon className="w-4 h-4" />
                <span>
                  {isSubmitting
                    ? '保存中...'
                    : mode === 'save'
                    ? 'この内容で説明を保存する'
                    : 'この内容を編集フォームに反映する'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

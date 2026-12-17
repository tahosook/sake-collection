import React, { useState, useEffect } from 'react';
import {
  MAX_CORRECTION_SOURCE_URLS,
  MAX_CORRECTION_NOTE_LENGTH,
  DESCRIPTION_MIN_GUIDELINE_CHARS,
  DESCRIPTION_MAX_GUIDELINE_CHARS,
  ExplanationCorrectionTarget,
  ExplanationCorrectionProposal,
  ExplanationCorrectionFlowState,
  validateCorrectionUrls,
  buildExplanationCorrectionPrompt,
  canonicalizeUrlForMatch,
  diffSakeDescriptions,
  createInitialCorrectionFlowState,
  transitionCorrectionOnPromptGenerated,
  transitionCorrectionOnBackToUrlInput,
  transitionCorrectionOnJsonTextChange,
  transitionCorrectionOnValidateJson,
  transitionCorrectionOnBackToPasteJson,
} from '../domain/explanationCorrection';
import { DESCRIPTION_SECTION_DEFS } from '../utils/format';
import { PlusIcon, TrashIcon } from './Icons';
import { GeminiWizardModal, GeminiWizardStepItem } from './GeminiWizardModal';

export interface ExplanationCorrectionModalProps {
  isOpen: boolean;
  target: ExplanationCorrectionTarget;
  mode: 'save' | 'applyToForm';
  onClose: () => void;
  onConfirm: (proposal: ExplanationCorrectionProposal) => Promise<void> | void;
}

const STEPS: readonly [GeminiWizardStepItem, GeminiWizardStepItem, GeminiWizardStepItem] = [
  { key: 'input_url', label: '1. URL入力' },
  { key: 'paste_json', label: '2. 結果貼り付け' },
  { key: 'compare', label: '3. 比較して確定' },
];

export const ExplanationCorrectionModal: React.FC<ExplanationCorrectionModalProps> = ({
  isOpen,
  target,
  mode,
  onClose,
  onConfirm,
}) => {
  const [flowState, setFlowState] = useState<ExplanationCorrectionFlowState>(
    createInitialCorrectionFlowState
  );
  const [primaryUrl, setPrimaryUrl] = useState<string>('');
  const [extraUrls, setExtraUrls] = useState<string[]>([]);
  const [correctionNote, setCorrectionNote] = useState<string>('');
  const [showStep1Preview, setShowStep1Preview] = useState<boolean>(false);
  const [urlErrors, setUrlErrors] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const { step, submittedUrls, generatedPrompt, jsonText, parseFailure, proposal } = flowState;

  useEffect(() => {
    if (!isOpen) return;
    setFlowState(createInitialCorrectionFlowState());
    setPrimaryUrl('');
    setExtraUrls([]);
    setCorrectionNote('');
    setShowStep1Preview(false);
    setUrlErrors([]);
    setIsSubmitting(false);
    setSaveError(null);
  }, [isOpen]);

  const allRawUrls = [primaryUrl, ...extraUrls];
  const canAddExtraUrl = 1 + extraUrls.length < MAX_CORRECTION_SOURCE_URLS;

  // Step 1 でプレビュー展開時のみプロンプトを構築
  let livePromptPreview: string | null = null;
  if (step === 'input_url' && showStep1Preview) {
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

  const handleGeneratePrompt = (): string | null => {
    setUrlErrors([]);
    const validation = validateCorrectionUrls(allRawUrls);
    if (!validation.valid) {
      setUrlErrors(validation.errors);
      return null;
    }

    const prompt = buildExplanationCorrectionPrompt(target, {
      sourceUrls: validation.normalizedUrls,
      correctionNote,
    });

    setFlowState(
      transitionCorrectionOnPromptGenerated({
        submittedUrls: validation.normalizedUrls,
        generatedPrompt: prompt,
      })
    );
    setSaveError(null);
    return prompt;
  };

  const handleBackToUrlInput = () => {
    setFlowState((prev) => transitionCorrectionOnBackToUrlInput(prev));
    setSaveError(null);
  };

  const handleValidateJson = () => {
    setSaveError(null);
    setFlowState((prev) => transitionCorrectionOnValidateJson(prev));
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

  const currentStepIndex: 0 | 1 | 2 =
    step === 'input_url' ? 0 : step === 'paste_json' ? 1 : 2;

  return (
    <GeminiWizardModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="お酒の説明を修正"
      panelClassName="bg-white w-full max-w-lg md:max-w-3xl lg:max-w-4xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[92vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden"
      category={target.category}
      badgeLabel="URLから説明を作り直す"
      bottleTitle={target.name}
      steps={STEPS}
      currentStepIndex={currentStepIndex}
      isSubmitting={isSubmitting}
      step1PrimaryLabel="プロンプトを作成してコピー"
      onStep1GeneratePrompt={handleGeneratePrompt}
      renderStep1Body={() => (
        <div className="space-y-4">
          <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1 leading-relaxed">
            <p className="font-bold">
              正しい情報源の URL（蔵元・公式ページ・正規販売店など）を指定してください
            </p>
            <p className="text-[11px] text-amber-900">
              4部構成（300〜500字目安）・事実ベース・不明点は「不明」と明記するルールで作成用プロンプトを作ります。指定URLに基づく単発タスクのため高速モデルでも十分利用でき、購入情報や感想メモは含まれません。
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
                className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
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
                    className="flex-1 min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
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
                className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-hidden transition"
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
              onClick={() => setShowStep1Preview((prev) => !prev)}
              className="w-full min-h-touch px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-stone-700 hover:bg-stone-100 transition"
            >
              <span>生成されるプロンプトを確認</span>
              <span>{showStep1Preview ? '閉じる ▲' : '開く ▼'}</span>
            </button>
            {showStep1Preview && (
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
      generatedPrompt={generatedPrompt}
      step2PromptHeaderTitle="指定した情報源 URL（確定時に出典へ記録されます）"
      step2ContextSlot={
        <ul className="space-y-1 text-xs text-stone-700">
          {submittedUrls.map((url, idx) => (
            <li
              key={idx}
              className="truncate font-mono text-[11px] bg-white px-2.5 py-1.5 rounded-lg border border-stone-200"
            >
              {idx + 1}. {url}
            </li>
          ))}
        </ul>
      }
      step2SafetyGuide="※URL の内容が取得できないと Gemini に言われた場合でも、キャンセルすれば現在の説明はそのまま残ります。"
      jsonInputId="correction-json-input"
      jsonText={jsonText}
      onChangeJsonText={(nextText) =>
        setFlowState((prev) => transitionCorrectionOnJsonTextChange(prev, nextText))
      }
      jsonInputPlaceholder={'```json\n{\n  "status": "ok",\n  "description": {\n    "summary": "...",\n    ...\n  }\n}\n```'}
      parseFailure={
        parseFailure
          ? {
              tone: 'rose',
              title: parseFailure.title,
              reasons: parseFailure.reasons,
              hint: parseFailure.hint,
              unchangedNotice: '※現在の説明と出典は一切変更されていません。',
            }
          : null
      }
      step2BackLabel="URL入力に戻る"
      onBackToStep1={handleBackToUrlInput}
      step2ValidateLabel="修正案を確認する"
      onValidateJson={handleValidateJson}
      saveError={saveError}
      onBackToStep2={() => {
        setSaveError(null);
        setFlowState((prev) => transitionCorrectionOnBackToPasteJson(prev));
      }}
      confirmLabel={
        mode === 'save' ? 'この内容で説明を保存する' : 'この内容を編集フォームに反映する'
      }
      canConfirm={Boolean(proposal)}
      onConfirm={handleConfirmProposal}
      renderStep3Body={() =>
        proposal && diff ? (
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
              {DESCRIPTION_SECTION_DEFS.map(({ key, title }) => {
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
                              <span className="text-[10px] font-bold bg-emerald-600 text-white px-1.5 py-0.5 rounded-sm">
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
          </div>
        ) : null
      }
    />
  );
};

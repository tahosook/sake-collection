import React, { useState, useEffect, useRef } from 'react';
import {
  ReferencePriceEstimateTarget,
  ReferencePriceEstimateProposal,
  ReferencePriceEstimateStep,
  ReferencePriceEstimateFlowState,
  buildReferencePriceEstimatePrompt,
  createInitialReferencePriceEstimateFlowState,
  advanceToPasteJsonStep,
  updateReferencePriceJsonText,
  applyJsonParseResultToFlowState,
  returnToPromptStep,
  returnToPasteJsonStep,
} from '../domain/referencePriceEstimate';
import { CATEGORY_ATTRIBUTE_LABELS } from '../domain/categories';
import { getTodayDateString } from '../domain/bottleUtils';
import { CategoryBadge, ReferencePriceBasisBadge } from './Badge';
import { CloseIcon, CopyIcon, CheckIcon, SparklesIcon } from './Icons';

export interface ReferencePriceEstimateModalProps {
  isOpen: boolean;
  target: ReferencePriceEstimateTarget;
  mode: 'save' | 'applyToForm';
  onClose: () => void;
  onConfirm: (proposal: ReferencePriceEstimateProposal) => Promise<void> | void;
}

const STEP_LABELS: Array<{ key: ReferencePriceEstimateStep; label: string }> = [
  { key: 'prompt', label: '1. プロンプトをコピー' },
  { key: 'paste_json', label: '2. 結果を貼り付け' },
  { key: 'compare', label: '3. 比較して確定' },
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

export const ReferencePriceEstimateModal: React.FC<ReferencePriceEstimateModalProps> = ({
  isOpen,
  target,
  mode,
  onClose,
  onConfirm,
}) => {
  const [flowState, setFlowState] = useState<ReferencePriceEstimateFlowState>(() =>
    createInitialReferencePriceEstimateFlowState()
  );
  const [copied, setCopied] = useState<boolean>(false);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [showPromptPreview, setShowPromptPreview] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const latestTargetRef = useRef<ReferencePriceEstimateTarget>(target);
  latestTargetRef.current = target;

  useEffect(() => {
    if (!isOpen) return;
    const prompt = buildReferencePriceEstimatePrompt(latestTargetRef.current, {
      todayDate: getTodayDateString(),
    });
    setFlowState(createInitialReferencePriceEstimateFlowState(prompt));
    setCopied(false);
    setClipboardNotice(null);
    setShowPromptPreview(false);
    setIsSubmitting(false);
    setSaveError(null);
  }, [isOpen]);

  if (!isOpen) return null;

  const { step, generatedPrompt, jsonText, parseFailure, proposal } = flowState;
  const currentStepIndex = STEP_LABELS.findIndex((s) => s.key === step);

  const attrLabels = CATEGORY_ATTRIBUTE_LABELS[target.category] ?? {};
  const attributeEntries = Object.entries(target.categoryAttributes ?? {}).filter(
    ([, val]) => val !== undefined && val !== null && String(val).trim() !== ''
  );

  const handleCopyPromptAndNext = async () => {
    setSaveError(null);
    setClipboardNotice(null);
    const prompt =
      generatedPrompt ||
      buildReferencePriceEstimatePrompt(target, { todayDate: getTodayDateString() });
    setFlowState((prev) => advanceToPasteJsonStep(prev, prompt));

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

  const handleValidateJson = () => {
    setSaveError(null);
    setFlowState((prev) =>
      applyJsonParseResultToFlowState(prev, { todayDate: getTodayDateString() })
    );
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
          : '相場目安の保存に失敗しました。もう一度お試しください。'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const currentRef = target.currentReferencePrice;
  const currentHasPrice =
    currentRef !== null && currentRef.estimatedPriceYen !== null;
  const currentIsInferred =
    currentHasPrice && currentRef.estimationBasis === 'inferred';

  const proposedRef = proposal?.referencePrice ?? null;
  const proposedIsInferred =
    proposedRef !== null && proposedRef.estimationBasis === 'inferred';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 overflow-hidden sm:overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="相場目安を再推定"
    >
      <div className="bg-white w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden animate-in fade-in duration-200">
        {/* ヘッダー */}
        <div className="sticky top-0 z-20 bg-stone-50 border-b border-stone-200 px-4 py-3 shrink-0 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <CategoryBadge category={target.category} />
                <span className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  相場目安を調べる・再推定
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
          {/* Step 1: 対象情報確認とプロンプトコピー */}
          {step === 'prompt' && (
            <div className="space-y-4">
              <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1 leading-relaxed">
                <p className="font-bold">
                  写真なしで、登録済みの銘柄情報から相場目安だけを調べます
                </p>
                <p className="text-[11px] text-amber-900">
                  国内の販売情報を優先し、見つからない場合は定価・別容量換算・同格類似銘柄など筋の通る根拠がある場合のみ推測します。解説や購入価格・感想メモには一切触れません。
                </p>
              </div>

              {/* 送信対象情報のサマリー */}
              <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-2xl space-y-2">
                <h3 className="text-xs font-bold text-stone-700">
                  Gemini に伝えるお酒の情報（公開情報のみ）
                </h3>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  <div className="col-span-2">
                    <dt className="text-[11px] text-stone-500">銘柄名</dt>
                    <dd className="font-semibold text-stone-900">{target.name || '未入力'}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-stone-500">種類</dt>
                    <dd className="font-medium text-stone-800">{target.category}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-stone-500">容量</dt>
                    <dd className="font-medium text-stone-800">
                      {target.volumeMl !== null ? `${target.volumeMl}ml` : '未登録'}
                    </dd>
                  </div>
                  {target.abv !== null && (
                    <div>
                      <dt className="text-[11px] text-stone-500">度数</dt>
                      <dd className="font-medium text-stone-800">{target.abv}%</dd>
                    </div>
                  )}
                  {attributeEntries.map(([key, val]) => (
                    <div key={key}>
                      <dt className="text-[11px] text-stone-500">
                        {attrLabels[key] ?? key}
                      </dt>
                      <dd className="font-medium text-stone-800">{String(val)}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5 font-medium">
                  ※購入価格・購入日・購入場所・感想メモ、および現在の相場目安金額はプロンプトに含まれません。
                </p>
              </div>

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
                    <pre className="text-[11px] text-stone-700 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto">
                      {generatedPrompt}
                    </pre>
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

              <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-2xl space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold text-stone-700">
                    コピーしたプロンプトを Gemini で実行してください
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

                <div>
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

              <p className="text-xs text-stone-600 bg-stone-50 border border-stone-200 p-3 rounded-xl leading-relaxed">
                ※根拠不足で推定できなかった場合でも、キャンセルすれば現在の相場目安はそのまま残ります。
              </p>

              <div className="space-y-1.5">
                <label
                  htmlFor="reference-price-json-input"
                  className="block text-xs font-bold text-stone-800"
                >
                  Gemini が返した結果 JSON を貼り付けてください
                </label>
                <textarea
                  id="reference-price-json-input"
                  value={jsonText}
                  onChange={(e) => {
                    const nextText = e.target.value;
                    setFlowState((prev) => updateReferencePriceJsonText(prev, nextText));
                  }}
                  rows={7}
                  placeholder={'```json\n{\n  "status": "ok",\n  "referencePrice": {\n    "estimatedPriceYen": 3500,\n    "fetchedDate": "2026-11-29",\n    "estimationBasis": "inferred",\n    "note": "720ml メーカー希望小売価格（税込定価）から推測"\n  }\n}\n```'}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-xs font-mono outline-none transition"
                />
              </div>

              {parseFailure && (
                <div
                  className={`p-3.5 text-xs rounded-2xl border space-y-2 ${
                    parseFailure.kind === 'unestimable_null'
                      ? 'bg-amber-50 border-amber-300 text-amber-950'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold">{parseFailure.title}</span>
                    {parseFailure.errorCode && (
                      <span className="text-[10px] font-mono font-bold bg-white/80 px-2 py-0.5 rounded-full border border-current/30">
                        {parseFailure.errorCode}
                      </span>
                    )}
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 font-medium">
                    {parseFailure.reasons.map((reason, i) => (
                      <li key={i}>{reason}</li>
                    ))}
                  </ul>
                  <p className="text-[11px] bg-white/80 p-2 rounded-lg border border-stone-200">
                    対処方法: {parseFailure.hint}
                  </p>
                  <p className="text-[11px] font-bold">
                    ※現在の相場目安は一切変更されていません。
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Step 3: 比較確認＆確定 */}
          {step === 'compare' && proposal && proposedRef && (
            <div className="space-y-4">
              <div className="p-3.5 bg-stone-50 border border-stone-200 rounded-2xl text-xs space-y-0.5">
                <p className="font-bold text-stone-900">
                  現在の相場目安と新しい相場目安を見比べて、確定してください
                </p>
                <p className="text-[11px] text-stone-600">
                  更新されるのは相場目安のみです。解説・購入情報・属性・写真・感想メモは変更されません。
                </p>
              </div>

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

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* 現在の相場目安 */}
                <div className="p-4 rounded-2xl border border-stone-200 bg-stone-50 space-y-2">
                  <div className="text-xs font-bold text-stone-500 uppercase tracking-wider">
                    現在の相場目安
                  </div>
                  {currentRef ? (
                    <div className="space-y-1.5 text-xs text-stone-700">
                      <div>
                        <span className="text-stone-500 block">
                          {currentIsInferred ? '推測相場:' : '推定相場:'}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="text-sm font-bold text-stone-900">
                            {currentRef.estimatedPriceYen !== null
                              ? `¥${currentRef.estimatedPriceYen.toLocaleString()}`
                              : '未取得'}
                          </span>
                          {currentHasPrice && (
                            <ReferencePriceBasisBadge basis={currentRef.estimationBasis} />
                          )}
                        </div>
                      </div>
                      <div>
                        <span className="text-stone-500 block">取得日:</span>
                        <span className="font-medium">
                          {currentRef.fetchedDate ?? '未記録'}
                        </span>
                      </div>
                      {currentIsInferred ? (
                        <div className="text-xs text-stone-800 bg-white border border-stone-200 rounded-lg px-2.5 py-1.5 leading-relaxed">
                          <span className="font-semibold">推測根拠: </span>
                          <span>{currentRef.note || '未記載'}</span>
                        </div>
                      ) : (
                        currentRef.note && (
                          <div className="text-[11px] text-stone-500 italic">
                            補足: {currentRef.note}
                          </div>
                        )
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-stone-400 py-1 italic">未取得</p>
                  )}
                </div>

                {/* 新しい相場目安 */}
                <div className="p-4 rounded-2xl border border-amber-300 bg-amber-50/70 space-y-2">
                  <div className="text-xs font-bold text-amber-900 uppercase tracking-wider">
                    新しい相場目安
                  </div>
                  <div className="space-y-1.5 text-xs text-amber-950">
                    <div>
                      <span className="text-amber-800 block">
                        {proposedIsInferred ? '推測相場:' : '推定相場:'}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="text-base font-bold text-amber-950">
                          ¥{proposedRef.estimatedPriceYen?.toLocaleString() ?? '未取得'}
                        </span>
                        <ReferencePriceBasisBadge basis={proposedRef.estimationBasis} />
                      </div>
                    </div>
                    <div>
                      <span className="text-amber-800 block">取得日:</span>
                      <span className="font-medium">
                        {proposedRef.fetchedDate ?? '未記録'}
                      </span>
                    </div>
                    {proposedIsInferred ? (
                      <div className="text-xs text-amber-950 bg-orange-50/90 border border-orange-200 rounded-lg px-2.5 py-1.5 leading-relaxed">
                        <span className="font-semibold text-orange-900">推測根拠: </span>
                        <span>{proposedRef.note || '未記載'}</span>
                      </div>
                    ) : (
                      proposedRef.note && (
                        <div className="text-[11px] text-amber-800 italic">
                          補足: {proposedRef.note}
                        </div>
                      )
                    )}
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
          {step === 'prompt' && (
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
                onClick={handleCopyPromptAndNext}
                className="flex-1 md:flex-none md:min-w-[230px] md:px-6 min-h-touch bg-stone-900 hover:bg-stone-800 text-white font-bold text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-2"
              >
                <CopyIcon className="w-4 h-4" />
                <span>プロンプトをコピーして次へ</span>
              </button>
            </>
          )}

          {step === 'paste_json' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setSaveError(null);
                  setClipboardNotice(null);
                  setFlowState((prev) => returnToPromptStep(prev));
                }}
                className="min-h-touch px-3.5 bg-white hover:bg-stone-100 border border-stone-300 text-stone-800 font-semibold text-xs sm:text-sm rounded-xl transition"
              >
                プロンプト確認に戻る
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
                <span>推定結果を確認する</span>
              </button>
            </>
          )}

          {step === 'compare' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setSaveError(null);
                  setFlowState((prev) => returnToPasteJsonStep(prev));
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
                    ? 'この相場目安を保存する'
                    : 'この相場目安を編集フォームに反映する'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

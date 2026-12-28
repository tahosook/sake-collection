import React, { useState, useEffect, useRef } from 'react';
import {
  ReferencePriceEstimateTarget,
  ReferencePriceEstimateProposal,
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
import { ReferencePriceDisplay } from './ReferencePriceDisplay';
import { GeminiWizardModal, GeminiWizardStepItem } from './GeminiWizardModal';

export interface ReferencePriceEstimateModalProps {
  isOpen: boolean;
  target: ReferencePriceEstimateTarget;
  mode: 'save' | 'applyToForm';
  onClose: () => void;
  onConfirm: (proposal: ReferencePriceEstimateProposal) => Promise<void> | void;
}

const COPY_STEPS: readonly [GeminiWizardStepItem, GeminiWizardStepItem, GeminiWizardStepItem] = [
  { key: 'prompt', label: '1. プロンプトをコピー' },
  { key: 'paste_json', label: '2. 結果を貼り付け' },
  { key: 'compare', label: '3. 比較して確定' },
];

/**
 * 相場目安再推定モーダル（コピー方式専用）
 *
 * 案 B（docs/gemini-proxy-design.md §6.2 / §7）ではコピー方式のみを提供し、
 * geminiApiService.ts からの実行・状態確認呼び出しは一切持たない。
 */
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
  const [showStep1Preview, setShowStep1Preview] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const latestTargetRef = useRef<ReferencePriceEstimateTarget>(target);
  latestTargetRef.current = target;

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const prompt = buildReferencePriceEstimatePrompt(latestTargetRef.current, {
      todayDate: getTodayDateString(),
    });
    setFlowState(createInitialReferencePriceEstimateFlowState(prompt));
    setShowStep1Preview(false);
    setIsSubmitting(false);
    setSaveError(null);
  }, [isOpen]);

  const { step, generatedPrompt, jsonText, parseFailure, proposal } = flowState;
  const currentStepIndex: 0 | 1 | 2 =
    step === 'prompt' ? 0 : step === 'paste_json' ? 1 : 2;

  const attrLabels = CATEGORY_ATTRIBUTE_LABELS[target.category] ?? {};
  const attributeEntries = Object.entries(target.categoryAttributes ?? {}).filter(
    ([, val]) => val !== undefined && val !== null && String(val).trim() !== ''
  );

  const resolvePromptText = (): string =>
    generatedPrompt ||
    buildReferencePriceEstimatePrompt(target, { todayDate: getTodayDateString() });

  const handleGeneratePromptAndNext = (): string => {
    setSaveError(null);
    const prompt = resolvePromptText();
    setFlowState((prev) => advanceToPasteJsonStep(prev, prompt));
    return prompt;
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
  const proposedRef = proposal?.referencePrice ?? null;

  return (
    <GeminiWizardModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="相場目安を再推定"
      panelClassName="bg-white w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden"
      category={target.category}
      badgeLabel="相場目安を調べる・再推定"
      bottleTitle={target.name}
      steps={COPY_STEPS}
      currentStepIndex={currentStepIndex}
      isSubmitting={isSubmitting}
      step1PrimaryLabel="プロンプトをコピーして次へ"
      step1PrimaryIcon="copy"
      onStep1GeneratePrompt={handleGeneratePromptAndNext}
      renderStep1Body={() => (
        <div className="space-y-4">
          <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1 leading-relaxed">
            <p className="font-bold">
              写真なしで、登録済みの銘柄情報から相場目安だけを調べます
            </p>
            <p className="text-[11px] text-amber-900">
              国内の販売情報を優先し、見つからない場合は定価・別容量換算・同格類似銘柄など筋の通る根拠がある場合のみ推測します。解説や購入価格・感想メモには一切触れず、軽量な調査のため高速モデルでも十分利用できます。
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
              onClick={() => setShowStep1Preview((prev) => !prev)}
              className="w-full min-h-touch px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-stone-700 hover:bg-stone-100 transition"
            >
              <span>生成されるプロンプトを確認</span>
              <span>{showStep1Preview ? '閉じる ▲' : '開く ▼'}</span>
            </button>
            {showStep1Preview && (
              <div className="p-3 border-t border-stone-200 bg-white">
                <pre className="text-[11px] text-stone-700 whitespace-pre-wrap font-mono leading-relaxed max-h-48 overflow-y-auto">
                  {generatedPrompt}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
      generatedPrompt={generatedPrompt}
      step2PromptHeaderTitle="コピーしたプロンプトを Gemini で実行してください"
      step2SafetyGuide="※根拠不足で推定できなかった場合でも、キャンセルすれば現在の相場目安はそのまま残ります。"
      jsonInputId="reference-price-json-input"
      jsonText={jsonText}
      onChangeJsonText={(nextText) =>
        setFlowState((prev) => updateReferencePriceJsonText(prev, nextText))
      }
      jsonInputPlaceholder={'```json\n{\n  "status": "ok",\n  "referencePrice": {\n    "estimatedPriceYen": 3500,\n    "estimationBasis": "inferred",\n    "note": "720ml メーカー希望小売価格（税込定価）から推測"\n  }\n}\n```'}
      parseFailure={
        parseFailure
          ? {
              tone: parseFailure.kind === 'unestimable_null' ? 'amber' : 'rose',
              title: parseFailure.title,
              reasons: parseFailure.reasons,
              hint: parseFailure.hint,
              unchangedNotice: '※現在の相場目安は一切変更されていません。',
            }
          : null
      }
      step2BackLabel="プロンプト確認に戻る"
      onBackToStep1={() => {
        setSaveError(null);
        setFlowState((prev) => returnToPromptStep(prev));
      }}
      step2ValidateLabel="推定結果を確認する"
      onValidateJson={handleValidateJson}
      saveError={saveError}
      onBackToStep2={() => {
        setSaveError(null);
        setFlowState((prev) => returnToPasteJsonStep(prev));
      }}
      confirmLabel={
        mode === 'save' ? 'この相場目安を保存する' : 'この相場目安を編集フォームに反映する'
      }
      canConfirm={Boolean(proposal && proposedRef)}
      onConfirm={handleConfirmProposal}
      renderStep3Body={() =>
        proposal && proposedRef ? (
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
                <ReferencePriceDisplay
                  referencePrice={currentRef}
                  tone="stone"
                  emptyText="未取得"
                />
              </div>

              {/* 新しい相場目安 */}
              <div className="p-4 rounded-2xl border border-amber-300 bg-amber-50/70 space-y-2">
                <div className="text-xs font-bold text-amber-900 uppercase tracking-wider">
                  新しい相場目安
                </div>
                <ReferencePriceDisplay
                  referencePrice={proposedRef}
                  tone="amber"
                />
              </div>
            </div>
          </div>
        ) : null
      }
    />
  );
};

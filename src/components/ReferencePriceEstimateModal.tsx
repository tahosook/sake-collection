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
import {
  ENABLE_GROUNDED_GEMINI_API_UI,
  GEMINI_MODEL_ID,
  GEMINI_MODEL_LABEL,
  GeminiApiSettings,
  GeminiConsultMode,
  hasConfiguredGeminiApiKey,
  loadGeminiApiSettings,
  resolveInitialGeminiConsultMode,
  updateGeminiPreferredMode,
} from '../storage/geminiSettingsStorage';
import {
  GeminiApiError,
  GeminiGroundingMetadata,
  generateReferencePriceEstimateWithGemini,
} from '../services/geminiApiService';
import { copyTextToClipboard } from '../utils/clipboard';
import { GeminiApiSettingsPanel } from './GeminiApiSettingsPanel';
import { ArrowPathIcon, CheckIcon, CopyIcon } from './Icons';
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

const API_STEPS: readonly [GeminiWizardStepItem, GeminiWizardStepItem, GeminiWizardStepItem] = [
  { key: 'prompt', label: '1. APIで再推定' },
  { key: 'paste_json', label: '2. 結果の確認・補正' },
  { key: 'compare', label: '3. 比較して確定' },
];

interface ApiResponseMeta {
  modelId: string;
  truncated: boolean;
}

interface FallbackNoticeState {
  tone: 'emerald' | 'amber';
  message: string;
}

export const ReferencePriceEstimateModal: React.FC<ReferencePriceEstimateModalProps> = ({
  isOpen,
  target,
  mode,
  onClose,
  onConfirm,
}) => {
  const [geminiSettings, setGeminiSettings] = useState<GeminiApiSettings | null>(() =>
    loadGeminiApiSettings()
  );
  const [consultMode, setConsultMode] = useState<GeminiConsultMode>(() =>
    ENABLE_GROUNDED_GEMINI_API_UI
      ? resolveInitialGeminiConsultMode(loadGeminiApiSettings())
      : 'prompt_copy'
  );
  const [isApiSettingsOpen, setIsApiSettingsOpen] = useState<boolean>(false);
  const [flowState, setFlowState] = useState<ReferencePriceEstimateFlowState>(() =>
    createInitialReferencePriceEstimateFlowState()
  );
  const [showStep1Preview, setShowStep1Preview] = useState<boolean>(false);
  const [isEstimatingApi, setIsEstimatingApi] = useState<boolean>(false);
  const [apiError, setApiError] = useState<GeminiApiError | null>(null);
  const [groundingMetadata, setGroundingMetadata] = useState<GeminiGroundingMetadata | null>(
    null
  );
  const [apiResponseMeta, setApiResponseMeta] = useState<ApiResponseMeta | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<FallbackNoticeState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const latestTargetRef = useRef<ReferencePriceEstimateTarget>(target);
  latestTargetRef.current = target;
  const abortControllerRef = useRef<AbortController | null>(null);

  const abortInFlightRequest = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      abortInFlightRequest();
      setIsEstimatingApi(false);
      return;
    }
    const latestSettings = loadGeminiApiSettings();
    const prompt = buildReferencePriceEstimatePrompt(latestTargetRef.current, {
      todayDate: getTodayDateString(),
    });
    setGeminiSettings(latestSettings);
    setConsultMode(
      ENABLE_GROUNDED_GEMINI_API_UI
        ? resolveInitialGeminiConsultMode(latestSettings)
        : 'prompt_copy'
    );
    setIsApiSettingsOpen(
      ENABLE_GROUNDED_GEMINI_API_UI && !hasConfiguredGeminiApiKey(latestSettings)
    );
    setFlowState(createInitialReferencePriceEstimateFlowState(prompt));
    setShowStep1Preview(false);
    setIsEstimatingApi(false);
    setApiError(null);
    setGroundingMetadata(null);
    setApiResponseMeta(null);
    setFallbackNotice(null);
    setIsSubmitting(false);
    setSaveError(null);
  }, [isOpen]);

  useEffect(() => {
    return () => {
      abortInFlightRequest();
    };
  }, []);

  const { step, generatedPrompt, jsonText, parseFailure, proposal } = flowState;
  const currentStepIndex: 0 | 1 | 2 =
    step === 'prompt' ? 0 : step === 'paste_json' ? 1 : 2;

  const isApiKeyConfigured = hasConfiguredGeminiApiKey(geminiSettings);
  const attrLabels = CATEGORY_ATTRIBUTE_LABELS[target.category] ?? {};
  const attributeEntries = Object.entries(target.categoryAttributes ?? {}).filter(
    ([, val]) => val !== undefined && val !== null && String(val).trim() !== ''
  );

  const resolvePromptText = (): string =>
    generatedPrompt ||
    buildReferencePriceEstimatePrompt(target, { todayDate: getTodayDateString() });

  const handleSelectConsultMode = (nextMode: GeminiConsultMode) => {
    if (!ENABLE_GROUNDED_GEMINI_API_UI && nextMode === 'api') return;
    if (nextMode === consultMode) return;
    if (isEstimatingApi) {
      abortInFlightRequest();
      setIsEstimatingApi(false);
    }
    setConsultMode(nextMode);
    setSaveError(null);
    setFallbackNotice(null);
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

  const handleGeneratePromptAndNext = (): string => {
    setSaveError(null);
    setFallbackNotice(null);
    setGroundingMetadata(null);
    setApiResponseMeta(null);
    const prompt = resolvePromptText();
    setFlowState((prev) => advanceToPasteJsonStep(prev, prompt));
    return prompt;
  };

  /**
   * 1 タップフォールバック: 保存済み preferredMode を上書きせずコピー方式へ一時切替
   */
  const handleFallbackToPromptCopy = async () => {
    abortInFlightRequest();
    setIsEstimatingApi(false);
    setSaveError(null);
    const prompt = resolvePromptText();
    const keepExistingJsonText = flowState.jsonText.trim().length > 0;
    const didCopy = await copyTextToClipboard(prompt);

    setConsultMode('prompt_copy');
    if (keepExistingJsonText) {
      setFlowState((prev) => ({
        ...prev,
        generatedPrompt: prompt,
        step: 'paste_json',
      }));
    } else {
      setFlowState((prev) => advanceToPasteJsonStep(prev, prompt));
    }

    if (didCopy) {
      setFallbackNotice({
        tone: 'emerald',
        message:
          'プロンプトをコピーし、コピー方式に切り替えました。外部 Gemini に貼り付けて実行し、結果 JSON を下に入力してください。',
      });
    } else {
      setFallbackNotice({
        tone: 'amber',
        message:
          'コピー方式に切り替えました。自動コピーできなかったため、下の「生成されたプロンプトを表示」から手動でコピーしてください。',
      });
    }
  };

  const handleEstimateViaApi = async () => {
    if (isEstimatingApi) return;
    if (!geminiSettings || !isApiKeyConfigured) {
      setIsApiSettingsOpen(true);
      return;
    }

    abortInFlightRequest();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const promptSnapshot = resolvePromptText();
    setIsEstimatingApi(true);
    setApiError(null);
    setSaveError(null);
    setFallbackNotice(null);
    setGroundingMetadata(null);
    setApiResponseMeta(null);

    try {
      const res = await generateReferencePriceEstimateWithGemini({
        apiKey: geminiSettings.apiKey,
        prompt: promptSnapshot,
        signal: controller.signal,
      });

      if (abortControllerRef.current !== controller) {
        return;
      }

      if (!res.ok) {
        if (res.error.code !== 'aborted') {
          setApiError(res.error);
        }
        return;
      }

      setGroundingMetadata(res.groundingMetadata);
      setApiResponseMeta({ modelId: res.modelId, truncated: res.truncated });

      // 既存経路（extractJsonFromText → parseAndValidateReferencePriceEstimateJson）へそのまま通す
      setFlowState((prev) => {
        const withRawResponse = updateReferencePriceJsonText(
          {
            ...prev,
            generatedPrompt: promptSnapshot,
          },
          res.text
        );
        const validated = applyJsonParseResultToFlowState(withRawResponse, {
          todayDate: getTodayDateString(),
        });

        // 成功時は自動適用せず比較画面（Step 3）へ、失敗・null 時は生応答を保持したまま Step 2 へ
        return validated.step === 'compare'
          ? validated
          : {
              ...validated,
              step: 'paste_json',
            };
      });
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsEstimatingApi(false);
      }
    }
  };

  const handleCancelApiRequest = () => {
    abortInFlightRequest();
    setIsEstimatingApi(false);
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
  const activeSteps = consultMode === 'api' ? API_STEPS : COPY_STEPS;

  const modeTabHeader = (
    <div
      role="tablist"
      aria-label="推定方式の切り替え"
      className="grid grid-cols-2 gap-1 p-1 bg-stone-200/80 rounded-xl"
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
        アプリ内で推定（API）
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
  );

  const groundingSection =
    groundingMetadata !== null ? (
      <div
        aria-label="Web 検索の参照状況"
        className={`p-3.5 rounded-2xl border text-xs space-y-2.5 ${
          groundingMetadata.hasSearchQueries
            ? 'bg-stone-50 border-stone-200 text-stone-800'
            : 'bg-amber-50 border-amber-200 text-amber-950'
        }`}
      >
        {groundingMetadata.hasSearchQueries ? (
          <>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-bold text-stone-900">
                API が参照した Web 検索（一時表示・保存されません）
              </span>
              {apiResponseMeta && (
                <span className="text-[11px] text-stone-500 font-mono">
                  {apiResponseMeta.modelId}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {groundingMetadata.webSearchQueries.map((query, idx) => (
                <span
                  key={`${query}-${idx}`}
                  className="px-2 py-0.5 rounded-full bg-white border border-stone-200 text-[11px] text-stone-700"
                >
                  {query}
                </span>
              ))}
            </div>

            {groundingMetadata.sources.length > 0 && (
              <ul className="space-y-1 pt-1 border-t border-stone-200/80 text-[11px]">
                {groundingMetadata.sources.map((src, idx) => (
                  <li key={`${src.uri}-${idx}`}>
                    <a
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-stone-700 underline hover:text-stone-900 break-all"
                    >
                      {src.title}
                    </a>
                  </li>
                ))}
              </ul>
            )}

            {groundingMetadata.hasSearchEntryPoint &&
              groundingMetadata.searchEntryPointRenderedContent && (
                <iframe
                  title="Google 検索の候補"
                  sandbox="allow-popups allow-popups-to-escape-sandbox"
                  referrerPolicy="no-referrer"
                  srcDoc={groundingMetadata.searchEntryPointRenderedContent}
                  className="w-full h-14 border border-stone-200 rounded-xl bg-white"
                />
              )}
          </>
        ) : (
          <p className="font-medium leading-relaxed">
            ※今回は Web 検索が実行されませんでした。金額・根拠を目視確認するか、プロンプトコピー方式で再確認してください。
          </p>
        )}
      </div>
    ) : null;

  return (
    <GeminiWizardModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="相場目安を再推定"
      panelClassName="bg-white w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden"
      category={target.category}
      badgeLabel="相場目安を調べる・再推定"
      bottleTitle={target.name}
      steps={activeSteps}
      currentStepIndex={currentStepIndex}
      isSubmitting={isSubmitting}
      headerSlot={ENABLE_GROUNDED_GEMINI_API_UI ? modeTabHeader : undefined}
      step1PrimaryLabel={
        consultMode === 'api' ? 'APIで再推定' : 'プロンプトをコピーして次へ'
      }
      step1PrimaryDisabled={consultMode === 'api' && !isApiKeyConfigured}
      step1PrimaryIcon={consultMode === 'api' ? 'sparkles' : 'copy'}
      step1IsBusy={consultMode === 'api' && isEstimatingApi}
      step1BusyLabel="Web 検索付きで推定中..."
      onStep1Cancel={handleCancelApiRequest}
      onStep1PrimaryAction={
        consultMode === 'api' ? handleEstimateViaApi : undefined
      }
      onStep1GeneratePrompt={handleGeneratePromptAndNext}
      renderStep1Body={() => (
        <div className="space-y-4">
          <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1 leading-relaxed">
            {consultMode === 'api' ? (
              <>
                <p className="font-bold">
                  写真なしで、Gemini API（<code className="font-mono text-[11px]">{GEMINI_MODEL_ID}</code>・Web 検索付き）から相場目安の候補を取得します
                </p>
                <p className="text-[11px] text-amber-900">
                  結果は自動保存されず、次の比較画面で確認してから確定できます。無料枠超過・検索グラウンディング不可時はプロンプトコピー方式へ切り替えられます。
                </p>
              </>
            ) : (
              <>
                <p className="font-bold">
                  写真なしで、登録済みの銘柄情報から相場目安だけを調べます
                </p>
                <p className="text-[11px] text-amber-900">
                  国内の販売情報を優先し、見つからない場合は定価・別容量換算・同格類似銘柄など筋の通る根拠がある場合のみ推測します。解説や購入価格・感想メモには一切触れず、軽量な調査のため高速モデルでも十分利用できます。
                </p>
              </>
            )}
          </div>

          {/* API 方式時のインライン設定・未設定誘導 */}
          {consultMode === 'api' && (
            <section className="space-y-2">
              {!isApiKeyConfigured && (
                <div className="p-3 bg-stone-50 border border-stone-200 rounded-2xl text-xs text-stone-700 leading-relaxed flex flex-wrap items-center justify-between gap-2">
                  <span>
                    「APIで再推定」を使うには Gemini API キーの設定が必要です。未設定時はプロンプトコピー方式を利用してください。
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
                      idPrefix="reference-price-gemini-api"
                      compact
                      onSettingsChange={handleSettingsChange}
                    />
                  </div>
                )}
              </div>
            </section>
          )}

          {/* API 通信中表示 */}
          {consultMode === 'api' && isEstimatingApi && (
            <div
              role="status"
              className="p-4 bg-amber-50/70 border border-amber-200 rounded-2xl flex items-center gap-3 text-xs font-bold text-amber-950"
            >
              <ArrowPathIcon className="w-5 h-5 animate-spin text-amber-700 shrink-0" />
              <span>{GEMINI_MODEL_LABEL}（Web 検索付き）で相場目安を調べています…</span>
            </div>
          )}

          {/* API エラー表示＋1 タップフォールバック */}
          {consultMode === 'api' && apiError && !isEstimatingApi && (
            <div
              role="alert"
              className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl space-y-3"
            >
              <p className="text-xs font-bold text-rose-900 leading-relaxed">
                {apiError.message}
              </p>
              <div className="flex flex-wrap gap-2">
                {apiError.shouldSuggestFallback && (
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
                {apiError.retryable && isApiKeyConfigured && (
                  <button
                    type="button"
                    onClick={handleEstimateViaApi}
                    className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition"
                  >
                    もう一度試す
                  </button>
                )}
              </div>
              <p className="text-[11px] font-bold text-rose-950">
                ※現在の相場目安は一切変更されていません。
              </p>
            </div>
          )}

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
      step2PromptHeaderTitle={
        consultMode === 'api'
          ? 'API の応答を確認・補正できます（プロンプトコピーへの切替も可）'
          : 'コピーしたプロンプトを Gemini で実行してください'
      }
      step2ContextSlot={
        <>
          {fallbackNotice && (
            <div
              role="status"
              className={`p-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
                fallbackNotice.tone === 'emerald'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-950'
              }`}
            >
              {fallbackNotice.tone === 'emerald' && (
                <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
              )}
              <span>{fallbackNotice.message}</span>
            </div>
          )}
          {apiResponseMeta?.truncated && (
            <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-1.5">
              ※API の応答が途中で切れた可能性があります。下の JSON を確認するか、プロンプトコピー方式をお試しください。
            </p>
          )}
          {consultMode === 'api' && (
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={handleFallbackToPromptCopy}
                className="min-h-touch px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 transition"
              >
                <CopyIcon className="w-3.5 h-3.5" />
                <span>プロンプトをコピーして切替</span>
              </button>
            </div>
          )}
        </>
      }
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
      step2BackLabel={consultMode === 'api' ? 'API再推定に戻る' : 'プロンプト確認に戻る'}
      onBackToStep1={() => {
        setSaveError(null);
        setFallbackNotice(null);
        setGroundingMetadata(null);
        setApiResponseMeta(null);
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

            {apiResponseMeta?.truncated && (
              <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl font-medium">
                ※API 応答が途中で切れた可能性があります。金額・根拠を必ず目視確認してください。
              </div>
            )}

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
      step3ExtraSlot={groundingSection}
    />
  );
};

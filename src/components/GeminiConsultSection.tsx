import React, { useState, useEffect, useRef, useMemo } from 'react';
import { PhotoRecord, SakeCategory } from '../types/sake';
import {
  MAX_GEMINI_BATCH_SIZE,
  buildGeminiConsultationPrompt,
  parseAndValidateGeminiInput,
  GeminiImportPayload,
  GeminiBatchValidationResult,
} from '../domain/geminiPrompt';
import { getTodayDateString } from '../domain/bottleUtils';
import { resolveEffectivePrimaryPhotoId } from '../domain/photoUtils';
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
  GEMINI_MAX_BATCH_REGISTRATION_IMAGES,
  GEMINI_MAX_SINGLE_REGISTRATION_IMAGES,
  GeminiApiError,
  GeminiGroundingMetadata,
  GeminiInlineImage,
  generateBottleRegistrationWithGemini,
  photoRecordToGeminiInlineImage,
} from '../services/geminiApiService';
import { copyTextToClipboard } from '../utils/clipboard';
import { formatBottleFieldLabel } from '../utils/format';
import { GeminiApiSettingsPanel } from './GeminiApiSettingsPanel';
import { ArrowPathIcon, CopyIcon, CheckIcon, SparklesIcon } from './Icons';

export interface GeminiConsultSectionProps {
  onImportPayload: (payload: GeminiImportPayload) => { skippedFields: string[] };
  onImportBatch?: (
    batchResult: GeminiBatchValidationResult,
    sourcePhotoId?: string | null
  ) => void;
  draftPhotos?: PhotoRecord[];
  primaryPhotoId?: string | null;
  photosBusy?: boolean;
  currentCategory?: SakeCategory;
  isEditing?: boolean;
  disabled?: boolean;
  onApiBusyChange?: (isBusy: boolean) => void;
}

const EMPTY_DRAFT_PHOTOS: PhotoRecord[] = [];

interface ApiResponseMeta {
  modelId: string;
  truncated: boolean;
}

export const GeminiConsultSection: React.FC<GeminiConsultSectionProps> = ({
  onImportPayload,
  onImportBatch,
  draftPhotos = EMPTY_DRAFT_PHOTOS,
  primaryPhotoId = null,
  photosBusy = false,
  currentCategory,
  isEditing = false,
  disabled = false,
  onApiBusyChange,
}) => {
  const [geminiSettings, setGeminiSettings] = useState<GeminiApiSettings | null>(() =>
    loadGeminiApiSettings()
  );
  const [consultMode, setConsultMode] = useState<GeminiConsultMode>(() =>
    ENABLE_GROUNDED_GEMINI_API_UI
      ? resolveInitialGeminiConsultMode(loadGeminiApiSettings())
      : 'prompt_copy'
  );
  const [isApiSettingsOpen, setIsApiSettingsOpen] = useState<boolean>(
    () =>
      ENABLE_GROUNDED_GEMINI_API_UI &&
      !hasConfiguredGeminiApiKey(loadGeminiApiSettings())
  );
  const [isOpen, setIsOpen] = useState<boolean>(!isEditing);
  const [allowBatch, setAllowBatch] = useState<boolean>(false);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const [copied, setCopied] = useState<boolean>(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [jsonText, setJsonText] = useState<string>('');
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [skippedFields, setSkippedFields] = useState<string[]>([]);
  const [lastImportedName, setLastImportedName] = useState<string | null>(null);
  const [isConsultingApi, setIsConsultingApi] = useState<boolean>(false);
  const [apiError, setApiError] = useState<GeminiApiError | null>(null);
  const [groundingMetadata, setGroundingMetadata] = useState<GeminiGroundingMetadata | null>(
    null
  );
  const [apiResponseMeta, setApiResponseMeta] = useState<ApiResponseMeta | null>(null);
  const [showRawFixInApiMode, setShowRawFixInApiMode] = useState<boolean>(false);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const onApiBusyChangeRef = useRef(onApiBusyChange);
  onApiBusyChangeRef.current = onApiBusyChange;

  const effectiveAllowBatch = !isEditing && allowBatch;
  const maxSelectablePhotos = effectiveAllowBatch
    ? GEMINI_MAX_BATCH_REGISTRATION_IMAGES
    : GEMINI_MAX_SINGLE_REGISTRATION_IMAGES;
  const isApiKeyConfigured = hasConfiguredGeminiApiKey(geminiSettings);

  const abortInFlightRequest = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      abortInFlightRequest();
      onApiBusyChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    setIsOpen(!isEditing);
    if (isEditing) {
      setAllowBatch(false);
    }
  }, [isEditing]);

  // draftPhotos / primaryPhotoId / 単体・複数本モード変更時に選択写真IDを整合させる
  useEffect(() => {
    const validIdSet = new Set(draftPhotos.map((p) => p.id));
    const draftIds = draftPhotos.map((p) => p.id);
    const defaultPrimary = resolveEffectivePrimaryPhotoId(draftIds, primaryPhotoId);

    setSelectedPhotoIds((prev) => {
      const kept = prev.filter((id) => validIdSet.has(id));
      if (draftPhotos.length === 0) {
        return prev.length === 0 ? prev : [];
      }
      if (effectiveAllowBatch) {
        if (kept.length === 1) {
          return kept;
        }
        return defaultPrimary ? [defaultPrimary] : [draftIds[0]!];
      }
      if (kept.length === 0) {
        return defaultPrimary ? [defaultPrimary] : [draftIds[0]!];
      }
      if (kept.length > maxSelectablePhotos) {
        return kept.slice(0, maxSelectablePhotos);
      }
      return kept;
    });
  }, [draftPhotos, primaryPhotoId, effectiveAllowBatch, maxSelectablePhotos]);

  const selectedPhotos = useMemo(() => {
    const byId = new Map(draftPhotos.map((p) => [p.id, p]));
    return selectedPhotoIds
      .map((id) => byId.get(id))
      .filter((p): p is PhotoRecord => Boolean(p));
  }, [draftPhotos, selectedPhotoIds]);

  const setApiBusy = (busy: boolean) => {
    setIsConsultingApi(busy);
    onApiBusyChangeRef.current?.(busy);
  };

  const handleSelectConsultMode = (nextMode: GeminiConsultMode) => {
    if (!ENABLE_GROUNDED_GEMINI_API_UI && nextMode === 'api') return;
    if (nextMode === consultMode) return;
    if (isConsultingApi) {
      abortInFlightRequest();
      setApiBusy(false);
    }
    setConsultMode(nextMode);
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

  const handleTogglePhotoSelection = (photoId: string) => {
    if (disabled || photosBusy || isConsultingApi) return;
    setApiError(null);
    if (effectiveAllowBatch) {
      setSelectedPhotoIds([photoId]);
      return;
    }
    setSelectedPhotoIds((prev) => {
      if (prev.includes(photoId)) {
        return prev.filter((id) => id !== photoId);
      }
      if (prev.length >= maxSelectablePhotos) {
        return prev;
      }
      return [...prev, photoId];
    });
  };

  const copyPromptWithFeedback = async (): Promise<boolean> => {
    setClipboardError(null);
    const today = getTodayDateString();
    const prompt = buildGeminiConsultationPrompt({
      todayDate: today,
      allowBatch: effectiveAllowBatch,
    });

    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }

    const didCopy = await copyTextToClipboard(prompt);
    if (didCopy) {
      setCopied(true);
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 3000);
    } else {
      setCopied(false);
      setClipboardError(
        'プロンプトの自動コピーに失敗しました。ブラウザのクリップボード権限をご確認のうえ、もう一度お試しください。'
      );
    }
    return didCopy;
  };

  // プロンプトをクリップボードにコピー
  const handleCopyPrompt = async () => {
    await copyPromptWithFeedback();
  };

  /**
   * 1 タップフォールバック: 保存済み preferredMode・写真・入力を保持したままコピー方式へ一時切替
   */
  const handleFallbackToPromptCopy = async () => {
    abortInFlightRequest();
    setApiBusy(false);
    setConsultMode('prompt_copy');
    await copyPromptWithFeedback();
  };

  // 既存取り込み・検証経路（extractJsonFromText → parseAndValidateGeminiInput）
  const runImportAndValidate = (
    rawText: string,
    options: { sourcePhotoId?: string | null; keepRawOnError?: boolean } = {}
  ) => {
    setErrors([]);
    setWarnings([]);
    setSkippedFields([]);
    setLastImportedName(null);

    const trimmed = rawText.trim();
    if (!trimmed) {
      setErrors(['Gemini の回答から出力された JSON を貼り付けてください。']);
      return;
    }

    const todayDate = getTodayDateString();
    const result = parseAndValidateGeminiInput(trimmed, { todayDate });

    // 1. 配列データの場合
    if (result.kind === 'batch') {
      if (isEditing) {
        setErrors([
          '複数銘柄の配列データは新規登録時のみ取り込めます。既存ボトルの編集では単一のお酒データを取り込んでください。',
        ]);
        if (options.keepRawOnError) {
          setJsonText(rawText);
          setShowRawFixInApiMode(true);
        }
        return;
      }

      if (result.result.globalErrors.length > 0) {
        setErrors(result.result.globalErrors);
        if (options.keepRawOnError) {
          setJsonText(rawText);
          setShowRawFixInApiMode(true);
        }
        return;
      }

      if (result.result.validCount === 0) {
        const itemErrors = result.result.items
          .filter((it): it is typeof it & { success: false } => !it.success)
          .flatMap((it) => it.errors.map((e) => `${it.index + 1}本目: ${e}`));
        setErrors([
          '登録可能なデータがありません。各要素の内容を確認してください。',
          ...result.result.globalWarnings,
          ...itemErrors,
        ]);
        if (options.keepRawOnError) {
          setJsonText(rawText);
          setShowRawFixInApiMode(true);
        }
        return;
      }

      onImportBatch?.(result.result, options.sourcePhotoId ?? null);
      setJsonText('');
      setShowRawFixInApiMode(false);
      return;
    }

    // 2. 単一オブジェクトの場合
    if (!result.result.success) {
      setErrors(result.result.errors);
      if (options.keepRawOnError) {
        setJsonText(rawText);
        setShowRawFixInApiMode(true);
      }
      return;
    }

    // 成功時: 親コンポーネントに反映（手編集項目の上書き保護あり）
    const res = onImportPayload(result.result.data);
    setLastImportedName(result.result.data.name);
    setWarnings(result.result.warnings);
    setSkippedFields(res.skippedFields);
    setJsonText('');
    setShowRawFixInApiMode(false);
  };

  // JSONを取り込み検証
  const handleImport = () => {
    runImportAndValidate(jsonText, {
      sourcePhotoId: effectiveAllowBatch ? (selectedPhotos[0]?.id ?? null) : null,
    });
  };

  // API で写真付き＋Web 検索グラウンディング相談を実行
  const handleConsultViaApi = async () => {
    if (disabled || photosBusy || isConsultingApi) return;
    if (!geminiSettings || !isApiKeyConfigured) {
      setIsApiSettingsOpen(true);
      return;
    }
    if (selectedPhotos.length === 0) {
      setApiError({
        code: 'invalid_input',
        message: '送信する写真が選択されていません。先に上の「写真を選ぶ」から写真を追加してください。',
        retryable: false,
        shouldSuggestFallback: false,
      });
      return;
    }

    const inlineImages: GeminiInlineImage[] = [];
    for (const photo of selectedPhotos) {
      const converted = photoRecordToGeminiInlineImage(photo);
      if (!converted.ok) {
        setApiError(converted.error);
        return;
      }
      inlineImages.push(converted.image);
    }

    abortInFlightRequest();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setApiBusy(true);
    setApiError(null);
    setErrors([]);
    setWarnings([]);
    setSkippedFields([]);
    setLastImportedName(null);
    setGroundingMetadata(null);
    setApiResponseMeta(null);
    setShowRawFixInApiMode(false);

    const promptSnapshot = buildGeminiConsultationPrompt({
      todayDate: getTodayDateString(),
      allowBatch: effectiveAllowBatch,
    });
    const sourcePhotoIdSnapshot = effectiveAllowBatch ? (selectedPhotos[0]?.id ?? null) : null;

    try {
      const res = await generateBottleRegistrationWithGemini({
        apiKey: geminiSettings.apiKey,
        prompt: promptSnapshot,
        images: inlineImages,
        allowBatch: effectiveAllowBatch,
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

      runImportAndValidate(res.text, {
        sourcePhotoId: sourcePhotoIdSnapshot,
        keepRawOnError: true,
      });
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setApiBusy(false);
      }
    }
  };

  const handleCancelApiRequest = () => {
    abortInFlightRequest();
    setApiBusy(false);
  };

  return (
    <div className="rounded-2xl border border-stone-200 bg-stone-50 overflow-hidden transition shadow-xs">
      {/* アコーディオンヘッダー */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full px-4 py-3 bg-stone-100 hover:bg-stone-200/80 flex items-center justify-between text-left transition"
      >
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-amber-100 text-amber-900 rounded-lg">
            <SparklesIcon className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-stone-900">
              {consultMode === 'api'
                ? 'Gemini API で自動入力（写真付き・Web検索）'
                : 'Gemini 相談で自動入力（プロンプト・JSON取り込み）'}
            </h3>
            <p className="text-[11px] text-stone-500">
              {isEditing
                ? '写真からの再抽出用（解説・相場のみの再取得は各専用ボタンが軽量です）'
                : '写真から銘柄・スペック・4部構成解説・相場目安を抽出'}
            </p>
          </div>
        </div>
        <span className="text-xs font-bold text-stone-500">
          {isOpen ? '閉じる ▲' : '開く ▼'}
        </span>
      </button>

      {isOpen && (
        <div className="p-4 space-y-4 bg-white border-t border-stone-200">
          {/* 方式切替タブ（検索グラウンディング API UI 有効時のみ表示） */}
          {ENABLE_GROUNDED_GEMINI_API_UI && (
            <div
              role="tablist"
              aria-label="相談方式の切り替え"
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
          )}

          {/* 読み取り本数選択（新規時のみ両方式共通） */}
          {!isEditing && (
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="読み取り対象の本数">
              <button
                type="button"
                disabled={disabled || isConsultingApi}
                aria-pressed={!allowBatch}
                onClick={() => {
                  setAllowBatch(false);
                  setCopied(false);
                  setApiError(null);
                }}
                className={`min-h-touch px-3 py-2 rounded-xl text-xs font-bold border transition ${
                  !allowBatch
                    ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                1本（標準）
              </button>
              <button
                type="button"
                disabled={disabled || isConsultingApi}
                aria-pressed={allowBatch}
                onClick={() => {
                  setAllowBatch(true);
                  setCopied(false);
                  setApiError(null);
                }}
                className={`min-h-touch px-3 py-2 rounded-xl text-xs font-bold border transition ${
                  allowBatch
                    ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                複数本まとめて（最大{MAX_GEMINI_BATCH_SIZE}本）
              </button>
            </div>
          )}

          {consultMode === 'api' ? (
            <div className="space-y-3">
              {/* 写真送信の明示通知 */}
              <div className="p-3 bg-sky-50 border border-sky-200 rounded-xl text-xs text-sky-950 leading-relaxed space-y-1">
                <p className="font-bold">
                  選択した写真を Google の Gemini API（
                  <code className="font-mono text-[11px]">{GEMINI_MODEL_ID}</code>
                  ・Web 検索付き）へ送信します
                </p>
                <p className="text-[11px] text-sky-900">
                  送信されるのはリサイズ・圧縮・EXIF 除去済みの写真と登録用プロンプトのみです。購入価格や感想メモは送信されません。
                </p>
              </div>

              {/* API キー未設定誘導 + 折りたたみ設定パネル */}
              <div className="space-y-2">
                {!isApiKeyConfigured && (
                  <div className="p-3 bg-stone-50 border border-stone-200 rounded-xl text-xs text-stone-700 leading-relaxed flex flex-wrap items-center justify-between gap-2">
                    <span>
                      「APIで相談」を使うには Gemini API キーの設定が必要です。未設定時はプロンプトコピー方式を利用してください。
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

                <div className="border border-stone-200 rounded-xl overflow-hidden bg-stone-50">
                  <button
                    type="button"
                    aria-expanded={isApiSettingsOpen}
                    onClick={() => setIsApiSettingsOpen((prev) => !prev)}
                    className="w-full min-h-touch px-3.5 py-2 flex items-center justify-between text-xs font-bold text-stone-700 hover:bg-stone-100 transition"
                  >
                    <span>
                      API 設定（{GEMINI_MODEL_LABEL}・{isApiKeyConfigured ? '設定済み' : '未設定'}）
                    </span>
                    <span>{isApiSettingsOpen ? '閉じる ▲' : '開く ▼'}</span>
                  </button>
                  {isApiSettingsOpen && (
                    <div className="p-3 border-t border-stone-200 bg-white">
                      <GeminiApiSettingsPanel
                        idPrefix="registration-gemini-api"
                        compact
                        onSettingsChange={handleSettingsChange}
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* 送信写真選択 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-stone-800">
                    送信する写真を選択（{effectiveAllowBatch ? '集合写真 1 枚固定' : `最大 ${maxSelectablePhotos} 枚`}）
                  </span>
                  <span className="text-[11px] text-stone-500 tabular-nums">
                    選択中 {selectedPhotos.length} / {maxSelectablePhotos}枚
                  </span>
                </div>

                {draftPhotos.length === 0 ? (
                  <p className="p-3 bg-stone-50 border border-stone-200 rounded-xl text-xs text-stone-600">
                    先に上の「写真を選ぶ」から写真を追加してください（まずは正面ラベル 1 枚で OK です）。
                  </p>
                ) : (
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {draftPhotos.map((photo, idx) => {
                      const isSelected = selectedPhotoIds.includes(photo.id);
                      const isDisabledChoice =
                        disabled ||
                        photosBusy ||
                        isConsultingApi ||
                        (!effectiveAllowBatch &&
                          !isSelected &&
                          selectedPhotoIds.length >= maxSelectablePhotos);
                      return (
                        <button
                          key={photo.id}
                          type="button"
                          disabled={isDisabledChoice}
                          aria-pressed={isSelected}
                          aria-label={`送信写真 ${idx + 1} を${isSelected ? '選択解除' : '選択'}`}
                          onClick={() => handleTogglePhotoSelection(photo.id)}
                          className={`relative rounded-xl overflow-hidden border-2 transition shrink-0 ${
                            isSelected
                              ? 'border-stone-900 ring-2 ring-amber-400'
                              : 'border-stone-200 opacity-65 hover:opacity-100'
                          } disabled:opacity-40 disabled:cursor-not-allowed`}
                        >
                          <img
                            src={photo.dataUrl}
                            alt={`送信候補写真 ${idx + 1}`}
                            className="w-16 h-16 object-cover"
                          />
                          <div
                            className={`absolute bottom-0 inset-x-0 text-[10px] text-center font-bold py-0.5 ${
                              isSelected ? 'bg-stone-900 text-white' : 'bg-black/50 text-white'
                            }`}
                          >
                            {isSelected ? '送信対象' : `${idx + 1}枚目`}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {effectiveAllowBatch && draftPhotos.length > 0 && (
                  <p className="text-[11px] text-stone-500">
                    ※複数本まとめて解析では、切り抜き座標（cropBox）との一致を保つため送信写真を 1 枚に固定しています。
                  </p>
                )}
              </div>

              {/* 背景写り込みへの注意表示（必須要件: 送信ボタン直上） */}
              <p className="text-xs text-amber-800 bg-amber-50 p-2.5 rounded-xl border border-amber-200 leading-relaxed font-medium">
                ※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください
              </p>

              {/* API 実行・キャンセルボタン */}
              <div className="flex items-center gap-2">
                {isConsultingApi && (
                  <button
                    type="button"
                    onClick={handleCancelApiRequest}
                    className="min-h-touch px-4 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl transition shrink-0"
                  >
                    キャンセル
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    disabled ||
                    photosBusy ||
                    !isApiKeyConfigured ||
                    isConsultingApi ||
                    selectedPhotos.length === 0
                  }
                  onClick={handleConsultViaApi}
                  className="flex-1 min-h-touch py-2.5 px-4 bg-stone-900 hover:bg-stone-800 disabled:bg-stone-200 text-white disabled:text-stone-400 font-bold text-xs rounded-xl transition shadow-xs flex items-center justify-center gap-2"
                >
                  {isConsultingApi ? (
                    <>
                      <ArrowPathIcon className="w-4 h-4 animate-spin shrink-0" />
                      <span>写真と Web 検索で解析中...</span>
                    </>
                  ) : (
                    <>
                      <SparklesIcon className="w-4 h-4 shrink-0" />
                      <span>APIで相談</span>
                    </>
                  )}
                </button>
              </div>

              {/* API 通信中ステータス */}
              {isConsultingApi && (
                <div
                  role="status"
                  className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl text-xs font-medium text-amber-950 flex items-center gap-2"
                >
                  <ArrowPathIcon className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
                  <span>{GEMINI_MODEL_LABEL}（Web 検索付き）でラベルと情報を調べています…</span>
                </div>
              )}

              {/* API エラー表示＋1 タップフォールバック */}
              {apiError && !isConsultingApi && (
                <div
                  role="alert"
                  className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl space-y-2.5"
                >
                  <p className="text-xs font-bold text-rose-900 leading-relaxed">
                    {apiError.message}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {apiError.shouldSuggestFallback && (
                      <button
                        type="button"
                        onClick={handleFallbackToPromptCopy}
                        className="min-h-touch px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-xl transition inline-flex items-center gap-1.5 shadow-xs"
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
                    {apiError.retryable && isApiKeyConfigured && selectedPhotos.length > 0 && (
                      <button
                        type="button"
                        onClick={handleConsultViaApi}
                        className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition"
                      >
                        もう一度試す
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] font-bold text-rose-950">
                    ※追加済みの写真・入力中のフォーム内容はそのまま保持されています。
                  </p>
                </div>
              )}

              {/* API 応答のパースエラー時に生テキストを編集・再取り込みする導線 */}
              {showRawFixInApiMode && jsonText.trim().length > 0 && (
                <div className="space-y-2 p-3 bg-stone-50 border border-stone-200 rounded-xl">
                  <label className="block text-xs font-bold text-stone-800">
                    API の生応答（修正して再取り込みできます）
                  </label>
                  <textarea
                    value={jsonText}
                    onChange={(e) => setJsonText(e.target.value)}
                    disabled={disabled}
                    rows={5}
                    className="w-full px-3 py-2 bg-white border border-stone-300 focus:border-stone-900 rounded-xl text-xs font-mono outline-hidden transition"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={disabled || !jsonText.trim()}
                      onClick={handleImport}
                      className="min-h-touch px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-xl transition inline-flex items-center gap-1.5"
                    >
                      <SparklesIcon className="w-4 h-4" />
                      <span>結果JSONを取り込む</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleFallbackToPromptCopy}
                      className="min-h-touch px-3 py-2 bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition inline-flex items-center gap-1.5"
                    >
                      <CopyIcon className="w-3.5 h-3.5" />
                      <span>プロンプトをコピーして切替</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* 1. プロンプトコピー部（既存フロー完全維持） */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-stone-800">
                    ① プロンプトをコピーして Gemini に写真と送信
                  </span>
                  <span className="text-[11px] text-stone-500 shrink-0">
                    種類は写真から自動判定
                  </span>
                </div>

                {/* 背景写り込みへの注意表示（必須要件: コピーボタン直上） */}
                <p className="text-xs text-amber-800 bg-amber-50 p-2.5 rounded-xl border border-amber-200 leading-relaxed font-medium">
                  ※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください
                </p>

                <button
                  type="button"
                  disabled={disabled}
                  onClick={handleCopyPrompt}
                  className={`min-h-touch w-full py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition shadow-xs ${
                    copied
                      ? 'bg-emerald-600 text-white'
                      : 'bg-stone-900 hover:bg-stone-800 text-white'
                  }`}
                >
                  {copied ? (
                    <>
                      <CheckIcon className="w-4 h-4" />
                      <span>プロンプトをコピーしました！Geminiに写真と貼り付けてください</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="w-4 h-4" />
                      <span>相談プロンプトをコピー</span>
                    </>
                  )}
                </button>

                <p className="text-[11px] text-stone-500 leading-relaxed">
                  {effectiveAllowBatch
                    ? `※集合写真は${MAX_GEMINI_BATCH_SIZE}本以内を目安にしてください（7本以上は先頭${MAX_GEMINI_BATCH_SIZE}本のみ取り込み対象）。`
                    : '※まずは正面ラベル1枚でOKです（読み取れない場合のみ裏ラベルを追加してください）。'}
                </p>

                {clipboardError && (
                  <p className="p-2.5 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl font-medium">
                    {clipboardError}
                  </p>
                )}
              </div>

              <hr className="border-stone-100" />

              {/* 2. JSON取り込み部 */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-stone-800">
                  ② Gemini が返した結果 JSON を貼り付けて取り込む
                </label>
                <textarea
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                  disabled={disabled}
                  placeholder={'```json\n{\n  "name": "銘柄名",\n  "category": "種類（自動判定）",\n  ...\n}\n```'}
                  rows={4}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-xs font-mono outline-hidden transition"
                />

                <button
                  type="button"
                  disabled={disabled || !jsonText.trim()}
                  onClick={handleImport}
                  className="min-h-touch w-full py-2.5 px-4 bg-amber-500 hover:bg-amber-600 disabled:bg-stone-200 text-white disabled:text-stone-400 font-bold text-xs rounded-xl transition shadow-xs flex items-center justify-center gap-1.5"
                >
                  <SparklesIcon className="w-4 h-4" />
                  <span>結果JSONを取り込む</span>
                </button>
              </div>
            </>
          )}

          {/* 3. 取り込み結果フィードバック */}
          {apiResponseMeta?.truncated && (
            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl font-medium">
              ※API の応答が途中で切れた可能性があります。複数本の場合は本数を減らすか、コピー方式をお試しください。
            </div>
          )}

          {/* エラー表示（赤） */}
          {errors.length > 0 && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl space-y-1 font-medium">
              <div className="font-bold">取り込みエラー（内容を確認して修正してください）:</div>
              <ul className="list-disc list-inside space-y-0.5">
                {errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {/* 成功表示（緑） */}
          {lastImportedName && errors.length === 0 && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl space-y-1 font-medium">
              <div className="font-bold flex items-center gap-1.5">
                <CheckIcon className="w-4 h-4 text-emerald-600" />
                <span>「{lastImportedName}」の属性・解説・相場目安を取り込みました！</span>
              </div>
              <p className="text-[11px] text-emerald-700">
                下のフォームで取り込まれた内容を確認・必要に応じて修正してください。
              </p>
            </div>
          )}

          {/* 警告表示（黄/琥珀） */}
          {(warnings.length > 0 || skippedFields.length > 0) && (
            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl space-y-1.5 font-medium">
              {skippedFields.length > 0 && (
                <div>
                  <span className="font-bold block">手編集項目の上書き保護:</span>
                  <p className="text-[11px] text-amber-800">
                    ユーザーが手入力・編集済みの項目（
                    {skippedFields
                      .map((key) => formatBottleFieldLabel(key, currentCategory))
                      .join('、')}
                    ）は上書きせず保持しました。
                  </p>
                </div>
              )}
              {warnings.length > 0 && (
                <div>
                  <span className="font-bold block">取り込み時の注意事項・補正:</span>
                  <ul className="list-disc list-inside space-y-0.5 text-[11px] text-amber-800">
                    {warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* API 検索グラウンディング結果（メモリ上のみ一時表示・非永続化） */}
          {groundingMetadata !== null && (
            <div
              aria-label="Web 検索の参照状況"
              className={`p-3 rounded-xl border text-xs space-y-2 ${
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
                  ※今回は Web 検索が実行されませんでした。内容・相場を目視確認するか、プロンプトコピー方式で再確認してください。
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  BottleRecord,
  PhotoRecord,
  SakeCategory,
  BottleStatus,
  DescriptionSource,
  ReferencePriceBasis,
  SakeDescription,
} from '../types/sake';
import {
  CreateBottleInput,
  findDuplicateBottles,
  createBottlesFromGeminiBatch,
} from '../domain/bottleUtils';
import {
  BottleFormValues,
  applyExplanationCorrectionToFormValues,
  applyGeminiPayloadToFormValues,
  applyReferencePriceToFormValues,
  applyReuseDraftToFormValues,
  buildDuplicateCheckTargetFromForm,
  buildExplanationCorrectionTargetFromForm,
  buildReferencePriceEstimateTargetFromForm,
  changeFormCategory,
  clonePhotosForBottle,
  createInitialBottleFormValues,
  validateAndBuildBottleSubmission,
} from '../domain/bottleForm';
import {
  processImageFileToPhotoRecord,
  addPhotoToDraft,
  removePhotoFromDraft,
  replacePhotoInDraft,
  resolveEffectivePrimaryPhotoId,
} from '../domain/photoUtils';
import { generateUuid } from '../domain/uuid';
import { resolvePhotosWithCache } from '../storage/useBottlePhotos';
import {
  GeminiImportPayload,
  GeminiBatchValidationResult,
} from '../domain/geminiPrompt';
import {
  ExplanationCorrectionTarget,
  ExplanationCorrectionProposal,
} from '../domain/explanationCorrection';
import {
  ReferencePriceEstimateTarget,
  ReferencePriceEstimateProposal,
} from '../domain/referencePriceEstimate';
import { CloseIcon, ArrowPathIcon } from './Icons';
import { ModalShell } from './ModalShell';
import { PhotoManagerSection } from './PhotoManagerSection';
import { GeminiConsultSection } from './GeminiConsultSection';
import { ReuseBottlePickerModal } from './ReuseBottlePickerModal';
import { GeminiBatchImportModal } from './GeminiBatchImportModal';
import { ExplanationCorrectionModal } from './ExplanationCorrectionModal';
import { ReferencePriceEstimateModal } from './ReferencePriceEstimateModal';
import { BasicInfoSection } from './bottle-form/BasicInfoSection';
import { CategoryAttributesSection } from './bottle-form/CategoryAttributesSection';
import { DescriptionSourcesSection } from './bottle-form/DescriptionSourcesSection';
import { PricingAndNoteSection } from './bottle-form/PricingAndNoteSection';

export interface BottleFormModalProps {
  initialBottle?: BottleRecord | null;
  allBottles?: BottleRecord[];
  primaryPhotoMap?: ReadonlyMap<string, PhotoRecord>;
  pendingRemotePhotoCount?: number;
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (
    data: CreateBottleInput | BottleRecord,
    options?: {
      quantity?: number;
      draftPhotos?: PhotoRecord[];
    }
  ) => Promise<void>;
  onBatchSubmit: (
    bottles: BottleRecord[],
    photosToSave: PhotoRecord[]
  ) => Promise<void>;
}

const EMPTY_PHOTO_MAP: ReadonlyMap<string, PhotoRecord> = new Map();

export const BottleFormModal: React.FC<BottleFormModalProps> = ({
  initialBottle,
  allBottles = [],
  primaryPhotoMap = EMPTY_PHOTO_MAP,
  pendingRemotePhotoCount = 0,
  isOpen,
  onClose,
  onSubmit,
  onBatchSubmit,
}) => {
  const isEditing = Boolean(initialBottle);
  // 一時的なボトルID（新規登録時の写真の関連付け用）
  const tempBottleId = useMemo(() => initialBottle?.id ?? generateUuid(), [initialBottle?.id]);

  // モーダル管理（流用ピッカー・Gemini一括取り込み・説明修正・相場再推定）
  const [isReuseModalOpen, setIsReuseModalOpen] = useState<boolean>(false);
  const [batchImportResult, setBatchImportResult] = useState<GeminiBatchValidationResult | null>(null);
  const [batchSourcePhotoId, setBatchSourcePhotoId] = useState<string | null>(null);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [isGeminiApiBusy, setIsGeminiApiBusy] = useState<boolean>(false);
  const [isExplanationCorrectionOpen, setIsExplanationCorrectionOpen] = useState<boolean>(false);
  const [explanationAppliedNotice, setExplanationAppliedNotice] = useState<string | null>(null);
  const [isReferencePriceEstimateOpen, setIsReferencePriceEstimateOpen] = useState<boolean>(false);
  const [referencePriceAppliedNotice, setReferencePriceAppliedNotice] = useState<string | null>(null);

  // フォーム入力状態（24 フィールドを単一状態へ統合）
  const [formValues, setFormValues] = useState<BottleFormValues>(() =>
    createInitialBottleFormValues(initialBottle)
  );
  const [formResetSignal, setFormResetSignal] = useState<number>(0);

  // 写真管理
  const [draftPhotos, setDraftPhotos] = useState<PhotoRecord[]>([]);
  const [photoIds, setPhotoIds] = useState<string[]>(initialBottle?.photoIds ?? []);
  const [primaryPhotoId, setPrimaryPhotoId] = useState<string | null>(
    initialBottle?.primaryPhotoId ?? null
  );
  const [isProcessingPhotos, setIsProcessingPhotos] = useState<boolean>(false);
  const [isLoadingExistingPhotos, setIsLoadingExistingPhotos] = useState<boolean>(false);

  // ユーザーが手動編集した項目名の集合（Gemini JSON 再取り込み時の上書き保護）
  const [userEditedFields, setUserEditedFields] = useState<Set<string>>(
    () => new Set(initialBottle?.userEditedFields ?? [])
  );

  // エラー・送信状態
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const markUserEdited = (fieldKey: string) => {
    setUserEditedFields((prev) => new Set(prev).add(fieldKey));
  };

  // 開いている間に primaryPhotoMap 等の親参照が変わっても編集中フォームがリセットされないよう最新値を ref で保持
  const latestPrimaryPhotoMapRef =
    useRef<ReadonlyMap<string, PhotoRecord>>(primaryPhotoMap);
  latestPrimaryPhotoMapRef.current = primaryPhotoMap;
  const latestInitialBottleRef = useRef<BottleRecord | null | undefined>(initialBottle);
  latestInitialBottleRef.current = initialBottle;
  const activeInitKey = isOpen ? (initialBottle?.id ?? '__create__') : null;
  const reuseSeqRef = useRef<number>(0);
  // 編集開始時に DB へ保存済みだった既存写真 ID 集合（未変更写真の再書込を回避する）
  const unchangedExistingPhotoIdsRef = useRef<Set<string>>(new Set());

  // モーダルが開かれた時（または対象ボトルが切り替わった時）のみ初期データをセット
  useEffect(() => {
    if (activeInitKey === null) return;

    let cancelled = false;
    reuseSeqRef.current++;
    unchangedExistingPhotoIdsRef.current = new Set();

    const targetBottle = latestInitialBottleRef.current;
    const currentPhotoMap = latestPrimaryPhotoMapRef.current;

    setFormValues(createInitialBottleFormValues(targetBottle));
    setFormResetSignal((seq) => seq + 1);
    setIsProcessingPhotos(false);

    if (targetBottle) {
      const cachedPhotos = targetBottle.photoIds
        .map((pid) => currentPhotoMap.get(pid))
        .filter((p): p is PhotoRecord => Boolean(p));
      setDraftPhotos(cachedPhotos);
      setPhotoIds(targetBottle.photoIds);
      setPrimaryPhotoId(
        resolveEffectivePrimaryPhotoId(targetBottle.photoIds, targetBottle.primaryPhotoId)
      );

      if (cachedPhotos.length < targetBottle.photoIds.length) {
        setIsLoadingExistingPhotos(true);
        void resolvePhotosWithCache(targetBottle.photoIds, currentPhotoMap)
          .then((loadedPhotos) => {
            if (!cancelled) {
              setDraftPhotos(loadedPhotos);
              unchangedExistingPhotoIdsRef.current = new Set(loadedPhotos.map((p) => p.id));
              setIsLoadingExistingPhotos(false);
            }
          })
          .catch((err) => {
            if (!cancelled) {
              setIsLoadingExistingPhotos(false);
              setErrorMessage(
                `既存写真の読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}`
              );
            }
          });
      } else {
        unchangedExistingPhotoIdsRef.current = new Set(cachedPhotos.map((p) => p.id));
        setIsLoadingExistingPhotos(false);
      }
    } else {
      setDraftPhotos([]);
      setPhotoIds([]);
      setPrimaryPhotoId(null);
      setIsLoadingExistingPhotos(false);
    }

    setUserEditedFields(new Set(targetBottle?.userEditedFields ?? []));
    setErrorMessage(null);
    setIsSubmitting(false);
    setIsExplanationCorrectionOpen(false);
    setExplanationAppliedNotice(null);
    setIsReferencePriceEstimateOpen(false);
    setReferencePriceAppliedNotice(null);
    setIsGeminiApiBusy(false);
    setBatchSourcePhotoId(null);

    return () => {
      cancelled = true;
    };
  }, [activeInitKey]);

  const explanationCorrectionTarget = useMemo<ExplanationCorrectionTarget>(
    () => buildExplanationCorrectionTargetFromForm(formValues),
    [formValues]
  );

  const referencePriceEstimateTarget = useMemo<ReferencePriceEstimateTarget>(
    () => buildReferencePriceEstimateTargetFromForm(formValues),
    [formValues]
  );

  const duplicateInfo = useMemo(() => {
    if (!formValues.name.trim() || isEditing) {
      return { hasDuplicate: false, breakdown: { inventory: 0, finished: 0, disposed: 0 }, matches: [] };
    }
    const target = buildDuplicateCheckTargetFromForm(formValues);
    const res = findDuplicateBottles(allBottles, target);
    const matches = res.exactMatches.length > 0 ? res.exactMatches : res.nameMatches;
    return {
      hasDuplicate: res.hasDuplicate,
      breakdown: res.breakdown,
      matches,
    };
  }, [formValues, allBottles, isEditing]);

  const handleImportBatch = (
    batchResult: GeminiBatchValidationResult,
    sourcePhotoId?: string | null
  ) => {
    setBatchImportResult(batchResult);
    setBatchSourcePhotoId(sourcePhotoId ?? null);
    setIsBatchModalOpen(true);
  };

  const handleBatchModalSubmit = async (
    selectedPayloads: GeminiImportPayload[],
    selectedPhotos: Array<PhotoRecord | null>
  ) => {
    const { bottles, photosToSave } = createBottlesFromGeminiBatch(
      selectedPayloads,
      selectedPhotos
    );
    await onBatchSubmit(bottles, photosToSave);
    setIsBatchModalOpen(false);
    onClose();
  };

  // 写真操作ハンドラー
  const handleAddPhotos = async (files: File[]) => {
    setIsProcessingPhotos(true);
    setErrorMessage(null);
    try {
      let currentIds = [...photoIds];
      let currentPrim = primaryPhotoId;
      const newRecords: PhotoRecord[] = [];

      for (const file of files) {
        const record = await processImageFileToPhotoRecord(file, tempBottleId);
        const res = addPhotoToDraft(currentIds, record.id, currentPrim);
        currentIds = res.photoIds;
        currentPrim = res.primaryPhotoId;
        newRecords.push(record);
      }

      setDraftPhotos((prev) => [...prev, ...newRecords]);
      setPhotoIds(currentIds);
      setPrimaryPhotoId(currentPrim);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessingPhotos(false);
    }
  };

  const handleRemovePhoto = (photoId: string) => {
    const res = removePhotoFromDraft(photoIds, photoId, primaryPhotoId);
    setPhotoIds(res.photoIds);
    setPrimaryPhotoId(res.primaryPhotoId);
    setDraftPhotos((prev) => prev.filter((p) => p.id !== photoId));
  };

  const handleReplacePhoto = async (photoId: string, file: File) => {
    setIsProcessingPhotos(true);
    setErrorMessage(null);
    try {
      const record = await processImageFileToPhotoRecord(file, tempBottleId);
      const res = replacePhotoInDraft(photoIds, photoId, record.id, primaryPhotoId);
      setPhotoIds(res.photoIds);
      setPrimaryPhotoId(res.primaryPhotoId);
      setDraftPhotos((prev) =>
        prev.map((p) => (p.id === photoId ? record : p))
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessingPhotos(false);
    }
  };

  // Gemini JSON 取り込み（手編集項目の上書き保護つき）
  const handleImportGeminiPayload = (payload: GeminiImportPayload) => {
    const { values: nextValues, skippedFields } = applyGeminiPayloadToFormValues(
      formValues,
      userEditedFields,
      payload
    );
    setFormValues(nextValues);
    return { skippedFields };
  };

  // 既存銘柄からの流用
  const handleSelectReuse = async (sourceBottle: BottleRecord, copyPhotos: boolean) => {
    const seq = ++reuseSeqRef.current;
    unchangedExistingPhotoIdsRef.current = new Set();
    const { values: reusedValues, draft, photosToClone } = applyReuseDraftToFormValues(
      sourceBottle,
      { copyPhotos }
    );
    setFormValues(reusedValues);
    setUserEditedFields(new Set());
    setIsReuseModalOpen(false);
    setErrorMessage(null);

    if (!copyPhotos || photosToClone.length === 0) {
      setDraftPhotos([]);
      setPhotoIds([]);
      setPrimaryPhotoId(null);
      return;
    }

    const sourceIds = photosToClone.map((ptc) => ptc.sourcePhotoId);
    const cachedSourcePhotos = sourceIds
      .map((id) => primaryPhotoMap.get(id))
      .filter((p): p is PhotoRecord => Boolean(p));

    if (cachedSourcePhotos.length === sourceIds.length) {
      setDraftPhotos(clonePhotosForBottle(cachedSourcePhotos, photosToClone, tempBottleId));
      const nextIds = draft.photoIds ?? [];
      setPhotoIds(nextIds);
      setPrimaryPhotoId(resolveEffectivePrimaryPhotoId(nextIds, draft.primaryPhotoId ?? null));
      return;
    }

    setDraftPhotos([]);
    setPhotoIds([]);
    setPrimaryPhotoId(null);
    setIsProcessingPhotos(true);
    try {
      const loadedSourcePhotos = await resolvePhotosWithCache(sourceIds, primaryPhotoMap);
      if (reuseSeqRef.current !== seq) return;

      const cloned = clonePhotosForBottle(loadedSourcePhotos, photosToClone, tempBottleId);
      const clonedIdSet = new Set(cloned.map((p) => p.id));
      const validPhotoIds = (draft.photoIds ?? []).filter((id) => clonedIdSet.has(id));
      const validPrimary = resolveEffectivePrimaryPhotoId(validPhotoIds, draft.primaryPhotoId);

      setDraftPhotos(cloned);
      setPhotoIds(validPhotoIds);
      setPrimaryPhotoId(validPrimary);
    } catch (err) {
      if (reuseSeqRef.current === seq) {
        setErrorMessage(
          `流用元の写真読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } finally {
      if (reuseSeqRef.current === seq) {
        setIsProcessingPhotos(false);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoadingExistingPhotos || isProcessingPhotos || isGeminiApiBusy) return;
    setErrorMessage(null);

    const validation = validateAndBuildBottleSubmission(formValues, {
      initialBottle,
      photoIds,
      primaryPhotoId,
      userEditedFields,
    });

    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }

    setIsSubmitting(true);
    try {
      if (isEditing && initialBottle) {
        const photosToWrite = draftPhotos.filter(
          (p) => !unchangedExistingPhotoIdsRef.current.has(p.id)
        );
        await onSubmit(validation.payload, { draftPhotos: photosToWrite });
      } else {
        await onSubmit(validation.payload, { quantity: formValues.quantity, draftPhotos });
      }
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <ModalShell
        isOpen={isOpen}
        onClose={onClose}
        ariaLabel={isEditing ? 'お酒の編集' : 'お酒の登録'}
        zLayer="base"
        closeDisabled={isSubmitting}
        panelClassName="bg-white w-full max-w-lg md:max-w-2xl lg:max-w-3xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[92vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden"
      >
        {/* ヘッダー */}
        <div className="sticky top-0 z-20 bg-white/95 backdrop-blur-sm border-b border-stone-200 px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base sm:text-lg font-bold text-stone-900">
              {isEditing ? 'お酒を編集' : 'お酒を登録'}
            </h2>
            {!isEditing && (
              <button
                type="button"
                onClick={() => setIsReuseModalOpen(true)}
                className="min-h-touch px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-xl text-xs font-bold flex items-center gap-1 transition shadow-xs"
              >
                <ArrowPathIcon className="w-3.5 h-3.5" />
                <span>既存銘柄から流用</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="min-h-touch min-w-touch p-2 -mr-2 text-stone-400 hover:text-stone-700 hover:bg-stone-100 rounded-full transition flex items-center justify-center"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        {/* フォーム入力部 */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-6 pb-8 sm:pb-6 space-y-5 overflow-y-auto flex-1">
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium">
              {errorMessage}
            </div>
          )}

          {duplicateInfo.hasDuplicate && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 text-amber-950 rounded-2xl space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <span className="font-bold block">
                    同じ銘柄『{duplicateInfo.matches[0]?.name}』が既に登録されています
                  </span>
                  <p className="text-[11px] text-amber-800">
                    家にある酒: <strong>{duplicateInfo.breakdown.inventory}本</strong> /
                    飲んだ記録: <strong>{duplicateInfo.breakdown.finished}本</strong> /
                    手放した酒: <strong>{duplicateInfo.breakdown.disposed}本</strong>
                  </p>
                </div>
                {duplicateInfo.matches[0] && (
                  <button
                    type="button"
                    onClick={() => handleSelectReuse(duplicateInfo.matches[0]!, true)}
                    className="min-h-touch px-3 py-1.5 bg-amber-900 hover:bg-amber-800 text-white font-bold text-xs rounded-xl whitespace-nowrap transition shadow-xs shrink-0"
                  >
                    この銘柄から流用する
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ① 写真を選ぶセクション */}
          <div className="p-4 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
            {isLoadingExistingPhotos && (
              <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                登録済みの写真を読み込み中...（読み込み完了まで写真編集と保存はできません）
              </p>
            )}
            <PhotoManagerSection
              photos={draftPhotos}
              primaryPhotoId={primaryPhotoId}
              pendingRemotePhotoCount={isEditing ? pendingRemotePhotoCount : 0}
              isProcessing={isProcessingPhotos}
              onAddFiles={handleAddPhotos}
              onRemovePhoto={handleRemovePhoto}
              onSetPrimaryPhoto={setPrimaryPhotoId}
              onReplaceFile={handleReplacePhoto}
              disabled={isSubmitting || isLoadingExistingPhotos || isGeminiApiBusy}
            />
          </div>

          {/* ②・③ Gemini 相談・取り込みセクション */}
          <GeminiConsultSection
            onImportPayload={handleImportGeminiPayload}
            onImportBatch={handleImportBatch}
            draftPhotos={draftPhotos}
            primaryPhotoId={primaryPhotoId}
            photosBusy={isProcessingPhotos || isLoadingExistingPhotos}
            currentCategory={formValues.category}
            isEditing={isEditing}
            disabled={isSubmitting}
            onApiBusyChange={setIsGeminiApiBusy}
          />

          {/* ④ 基本情報・状態別日付 */}
          <BasicInfoSection
            name={formValues.name}
            category={formValues.category}
            status={formValues.status}
            volumeMl={formValues.volumeMl}
            abv={formValues.abv}
            openedDate={formValues.openedDate}
            finishedDate={formValues.finishedDate}
            disposedDate={formValues.disposedDate}
            onNameChange={(name) => {
              setFormValues((prev) => ({ ...prev, name }));
              markUserEdited('name');
            }}
            onCategoryChange={(nextCategory: SakeCategory) => {
              const migrated = changeFormCategory(formValues, userEditedFields, nextCategory);
              setFormValues(migrated.values);
              setUserEditedFields(migrated.userEditedFields);
            }}
            onStatusChange={(status: BottleStatus) =>
              setFormValues((prev) => ({ ...prev, status }))
            }
            onVolumeMlChange={(volumeMl) => {
              setFormValues((prev) => ({ ...prev, volumeMl }));
              markUserEdited('volumeMl');
            }}
            onAbvChange={(abv) => {
              setFormValues((prev) => ({ ...prev, abv }));
              markUserEdited('abv');
            }}
            onOpenedDateChange={(openedDate) =>
              setFormValues((prev) => ({ ...prev, openedDate }))
            }
            onFinishedDateChange={(finishedDate) =>
              setFormValues((prev) => ({ ...prev, finishedDate }))
            }
            onDisposedDateChange={(disposedDate) =>
              setFormValues((prev) => ({ ...prev, disposedDate }))
            }
          />

          {/* ⑤ 種類別属性 */}
          <CategoryAttributesSection
            category={formValues.category}
            attributes={formValues.attributes}
            onAttributeChange={(attrKey, value) => {
              setFormValues((prev) => ({
                ...prev,
                attributes: { ...prev.attributes, [attrKey]: value },
              }));
              markUserEdited(`categoryAttributes.${attrKey}`);
            }}
          />

          {/* ⑥ お酒の解説・出典 */}
          <DescriptionSourcesSection
            summary={formValues.summary}
            tasteProfile={formValues.tasteProfile}
            background={formValues.background}
            servingSuggestion={formValues.servingSuggestion}
            sources={formValues.sources}
            isEditing={isEditing}
            disabled={isSubmitting}
            appliedNotice={explanationAppliedNotice}
            resetSignal={formResetSignal}
            onDismissAppliedNotice={() => setExplanationAppliedNotice(null)}
            onOpenExplanationCorrection={() => setIsExplanationCorrectionOpen(true)}
            onDescriptionChange={(field: keyof SakeDescription, value: string) => {
              setFormValues((prev) => ({ ...prev, [field]: value }));
              markUserEdited(`description.${field}`);
            }}
            onAddSource={(source: DescriptionSource) => {
              setFormValues((prev) => ({ ...prev, sources: [...prev.sources, source] }));
              markUserEdited('sources');
            }}
            onRemoveSource={(index: number) => {
              setFormValues((prev) => ({
                ...prev,
                sources: prev.sources.filter((_, i) => i !== index),
              }));
              markUserEdited('sources');
            }}
            onValidationError={setErrorMessage}
          />

          {/* ⑦ 相場目安・購入情報・メモ・また買いたい・登録本数 */}
          <PricingAndNoteSection
            estimatedPriceYen={formValues.estimatedPriceYen}
            fetchedDate={formValues.fetchedDate}
            estimationBasis={formValues.estimationBasis}
            referencePriceNote={formValues.referencePriceNote}
            purchaseDate={formValues.purchaseDate}
            purchasePlace={formValues.purchasePlace}
            purchasePriceYen={formValues.purchasePriceYen}
            tastingNote={formValues.tastingNote}
            wantToBuyAgain={formValues.wantToBuyAgain}
            quantity={formValues.quantity}
            isEditing={isEditing}
            appliedNotice={referencePriceAppliedNotice}
            onDismissAppliedNotice={() => setReferencePriceAppliedNotice(null)}
            onOpenReferencePriceEstimate={() => {
              setReferencePriceAppliedNotice(null);
              setIsReferencePriceEstimateOpen(true);
            }}
            onEstimatedPriceYenChange={(nextVal) => {
              setFormValues((prev) => ({
                ...prev,
                estimatedPriceYen: nextVal,
                ...(nextVal.trim() === '' ? { estimationBasis: '' as const } : {}),
              }));
              markUserEdited('referencePrice');
            }}
            onFetchedDateChange={(fetchedDate) => {
              setFormValues((prev) => ({ ...prev, fetchedDate }));
              markUserEdited('referencePrice');
            }}
            onEstimationBasisChange={(estimationBasis: ReferencePriceBasis | '') => {
              setFormValues((prev) => ({ ...prev, estimationBasis }));
              markUserEdited('referencePrice');
            }}
            onReferencePriceNoteChange={(referencePriceNote) => {
              setFormValues((prev) => ({ ...prev, referencePriceNote }));
              markUserEdited('referencePrice');
            }}
            onPurchaseDateChange={(purchaseDate) =>
              setFormValues((prev) => ({ ...prev, purchaseDate }))
            }
            onPurchasePlaceChange={(purchasePlace) =>
              setFormValues((prev) => ({ ...prev, purchasePlace }))
            }
            onPurchasePriceYenChange={(purchasePriceYen) =>
              setFormValues((prev) => ({ ...prev, purchasePriceYen }))
            }
            onTastingNoteChange={(tastingNote) =>
              setFormValues((prev) => ({ ...prev, tastingNote }))
            }
            onWantToBuyAgainChange={(wantToBuyAgain) =>
              setFormValues((prev) => ({ ...prev, wantToBuyAgain }))
            }
            onQuantityChange={(quantity) =>
              setFormValues((prev) => ({ ...prev, quantity }))
            }
          />

          {/* 送信ボタン */}
          <div className="pt-2 flex gap-3 md:justify-end">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="w-1/3 md:w-auto md:px-6 min-h-touch bg-stone-200 hover:bg-stone-300 text-stone-800 font-semibold text-sm rounded-xl transition"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={isSubmitting || isProcessingPhotos || isLoadingExistingPhotos || isGeminiApiBusy}
              className="w-2/3 md:w-auto md:min-w-[200px] md:px-6 min-h-touch bg-stone-900 hover:bg-stone-800 disabled:bg-stone-400 text-white font-bold text-sm rounded-xl transition shadow-xs flex items-center justify-center gap-2"
            >
              {isSubmitting ? (
                <span>保存中...</span>
              ) : isEditing ? (
                <span>更新を保存</span>
              ) : formValues.quantity > 1 ? (
                <span>{formValues.quantity}本まとめて登録する</span>
              ) : (
                <span>登録する</span>
              )}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* 流用銘柄ピッカーモーダル */}
      {isReuseModalOpen && (
        <ReuseBottlePickerModal
          isOpen={isReuseModalOpen}
          allBottles={allBottles}
          primaryPhotoMap={primaryPhotoMap}
          onClose={() => setIsReuseModalOpen(false)}
          onSelectBottle={handleSelectReuse}
        />
      )}

      {/* Gemini 複数銘柄一括取り込み確認モーダル */}
      {isBatchModalOpen && batchImportResult && (
        <GeminiBatchImportModal
          isOpen={isBatchModalOpen}
          batchResult={batchImportResult}
          draftPhotos={draftPhotos}
          primaryPhotoId={primaryPhotoId}
          initialSourcePhotoId={batchSourcePhotoId}
          allBottles={allBottles}
          onClose={() => {
            setIsBatchModalOpen(false);
            setBatchImportResult(null);
            setBatchSourcePhotoId(null);
          }}
          onSubmitBatch={handleBatchModalSubmit}
        />
      )}

      {/* 説明の修正モーダル（既存ボトル編集時のみ） */}
      {isEditing && isExplanationCorrectionOpen && (
        <ExplanationCorrectionModal
          isOpen={isExplanationCorrectionOpen}
          target={explanationCorrectionTarget}
          mode="applyToForm"
          onClose={() => setIsExplanationCorrectionOpen(false)}
          onConfirm={(proposal: ExplanationCorrectionProposal) => {
            const updated = applyExplanationCorrectionToFormValues(
              formValues,
              userEditedFields,
              proposal
            );
            setFormValues(updated.values);
            setUserEditedFields(updated.userEditedFields);
            setExplanationAppliedNotice(
              '修正案をフォームに反映しました。下の「更新を保存」を押すと確定します。'
            );
            setIsExplanationCorrectionOpen(false);
          }}
        />
      )}

      {/* 相場目安の再推定モーダル（既存ボトル編集時のみ） */}
      {isEditing && isReferencePriceEstimateOpen && (
        <ReferencePriceEstimateModal
          isOpen={isReferencePriceEstimateOpen}
          target={referencePriceEstimateTarget}
          mode="applyToForm"
          onClose={() => setIsReferencePriceEstimateOpen(false)}
          onConfirm={(proposal: ReferencePriceEstimateProposal) => {
            const updated = applyReferencePriceToFormValues(
              formValues,
              userEditedFields,
              proposal
            );
            setFormValues(updated.values);
            setUserEditedFields(updated.userEditedFields);
            setReferencePriceAppliedNotice(
              '新しい相場目安をフォームに反映しました。下の「更新を保存」を押すと確定します。'
            );
            setIsReferencePriceEstimateOpen(false);
          }}
        />
      )}
    </>
  );
};

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  BottleRecord,
  PhotoRecord,
  SakeCategory,
  SAKE_CATEGORIES,
  BottleStatus,
  BOTTLE_STATUSES,
  CategoryAttributes,
  SakeDescription,
  DescriptionSource,
  ReferencePriceBasis,
  ReferencePriceInfo,
} from '../types/sake';
import {
  CreateBottleInput,
  findDuplicateBottles,
  createReuseDraftFromBottle,
  createBottlesFromGeminiBatch,
} from '../domain/bottleUtils';
import {
  CATEGORY_ATTRIBUTE_LABELS,
  hasVintageYearCategory,
  isAllowedCategoryAttributeKey,
  migrateCategoryAttributesOnChange,
} from '../domain/categories';
import { isValidCalendarDate } from '../domain/validation';
import { STATUS_LABELS } from '../domain/status';
import {
  processImageFileToPhotoRecord,
  addPhotoToDraft,
  removePhotoFromDraft,
  replacePhotoInDraft,
} from '../domain/photoUtils';
import { generateUuid } from '../domain/uuid';
import {
  mergeGeminiPayloadIntoBottle,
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
import { CloseIcon, PlusIcon, TrashIcon, ArrowPathIcon, CheckIcon, SparklesIcon } from './Icons';
import { PhotoManagerSection } from './PhotoManagerSection';
import { GeminiConsultSection } from './GeminiConsultSection';
import { ReuseBottlePickerModal } from './ReuseBottlePickerModal';
import { GeminiBatchImportModal } from './GeminiBatchImportModal';
import { ExplanationCorrectionModal } from './ExplanationCorrectionModal';
import { ReferencePriceEstimateModal } from './ReferencePriceEstimateModal';

export interface BottleFormModalProps {
  initialBottle?: BottleRecord | null;
  allBottles?: BottleRecord[];
  photos?: PhotoRecord[];
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (
    data: CreateBottleInput | BottleRecord,
    options?: {
      quantity?: number;
      draftPhotos?: PhotoRecord[];
    }
  ) => Promise<void>;
  onBatchSubmit?: (
    bottles: BottleRecord[],
    photosToSave: PhotoRecord[]
  ) => Promise<void>;
}

export const BottleFormModal: React.FC<BottleFormModalProps> = ({
  initialBottle,
  allBottles = [],
  photos = [],
  isOpen,
  onClose,
  onSubmit,
  onBatchSubmit,
}) => {
  const isEditing = Boolean(initialBottle);
  // 一時的なボトルID（新規登録時の写真の関連付け用）
  const tempBottleId = useMemo(() => initialBottle?.id ?? generateUuid(), [initialBottle?.id]);

  // モーダル管理（流用ピッカー・Gemini一括取り込み・説明修正）
  const [isReuseModalOpen, setIsReuseModalOpen] = useState<boolean>(false);
  const [batchImportResult, setBatchImportResult] = useState<GeminiBatchValidationResult | null>(null);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [isExplanationCorrectionOpen, setIsExplanationCorrectionOpen] = useState<boolean>(false);
  const [explanationAppliedNotice, setExplanationAppliedNotice] = useState<string | null>(null);
  const [isReferencePriceEstimateOpen, setIsReferencePriceEstimateOpen] = useState<boolean>(false);
  const [referencePriceAppliedNotice, setReferencePriceAppliedNotice] = useState<string | null>(null);

  const handleImportBatch = (batchResult: GeminiBatchValidationResult) => {
    setBatchImportResult(batchResult);
    setIsBatchModalOpen(true);
  };

  const handleBatchModalSubmit = async (
    selectedPayloads: GeminiImportPayload[],
    selectedPhotos: Array<PhotoRecord | null>
  ) => {
    if (onBatchSubmit) {
      const { bottles, photosToSave } = createBottlesFromGeminiBatch(
        selectedPayloads,
        selectedPhotos
      );
      await onBatchSubmit(bottles, photosToSave);
    } else {
      for (let i = 0; i < selectedPayloads.length; i++) {
        const item = selectedPayloads[i]!;
        const photo = selectedPhotos[i];
        await onSubmit(
          {
            name: item.name,
            category: item.category,
            abv: item.abv,
            volumeMl: item.volumeMl,
            categoryAttributes: item.categoryAttributes,
            status: 'unopened',
            description: item.description,
            sources: item.sources,
            referencePrice: item.referencePrice,
            photoIds: photo ? [photo.id] : [],
            primaryPhotoId: photo ? photo.id : null,
          },
          {
            quantity: 1,
            draftPhotos: photo ? [photo] : [],
          }
        );
      }
    }
    setIsBatchModalOpen(false);
    onClose();
  };

  // フォーム状態の初期化
  const [name, setName] = useState<string>(initialBottle?.name ?? '');
  const [category, setCategory] = useState<SakeCategory>(initialBottle?.category ?? '日本酒');
  const [status, setStatus] = useState<BottleStatus>(initialBottle?.status ?? 'unopened');
  const [volumeMl, setVolumeMl] = useState<string>(
    initialBottle?.volumeMl !== null && initialBottle?.volumeMl !== undefined
      ? String(initialBottle.volumeMl)
      : ''
  );
  const [abv, setAbv] = useState<string>(
    initialBottle?.abv !== null && initialBottle?.abv !== undefined
      ? String(initialBottle.abv)
      : ''
  );

  // 日付フィールド
  const [openedDate, setOpenedDate] = useState<string>(initialBottle?.openedDate ?? '');
  const [finishedDate, setFinishedDate] = useState<string>(initialBottle?.finishedDate ?? '');
  const [disposedDate, setDisposedDate] = useState<string>(initialBottle?.disposedDate ?? '');

  // 種類別属性
  const [attributes, setAttributes] = useState<Record<string, string | number>>(
    (initialBottle?.categoryAttributes as Record<string, string | number>) ?? {}
  );

  // 写真管理
  const [draftPhotos, setDraftPhotos] = useState<PhotoRecord[]>([]);
  const [photoIds, setPhotoIds] = useState<string[]>(initialBottle?.photoIds ?? []);
  const [primaryPhotoId, setPrimaryPhotoId] = useState<string | null>(initialBottle?.primaryPhotoId ?? null);
  const [isProcessingPhotos, setIsProcessingPhotos] = useState<boolean>(false);

  // 解説（4部構成）
  const [summary, setSummary] = useState<string>(initialBottle?.description?.summary ?? '');
  const [tasteProfile, setTasteProfile] = useState<string>(initialBottle?.description?.tasteProfile ?? '');
  const [background, setBackground] = useState<string>(initialBottle?.description?.background ?? '');
  const [servingSuggestion, setServingSuggestion] = useState<string>(initialBottle?.description?.servingSuggestion ?? '');

  // 出典
  const [sources, setSources] = useState<DescriptionSource[]>(initialBottle?.sources ?? []);
  const [newSourceUrl, setNewSourceUrl] = useState<string>('');
  const [newSourceTitle, setNewSourceTitle] = useState<string>('');

  // 相場目安（購入価格とは分離）
  const [estimatedPriceYen, setEstimatedPriceYen] = useState<string>(
    initialBottle?.referencePrice?.estimatedPriceYen !== null &&
    initialBottle?.referencePrice?.estimatedPriceYen !== undefined
      ? String(initialBottle.referencePrice.estimatedPriceYen)
      : ''
  );
  const [fetchedDate, setFetchedDate] = useState<string>(
    initialBottle?.referencePrice?.fetchedDate ?? ''
  );
  const [estimationBasis, setEstimationBasis] = useState<ReferencePriceBasis | ''>(
    initialBottle?.referencePrice?.estimationBasis ?? ''
  );
  const [referencePriceNote, setReferencePriceNote] = useState<string>(
    initialBottle?.referencePrice?.note ?? ''
  );

  // 購入情報
  const [purchaseDate, setPurchaseDate] = useState<string>(
    initialBottle?.purchaseInfo.purchaseDate ?? ''
  );
  const [purchasePlace, setPurchasePlace] = useState<string>(
    initialBottle?.purchaseInfo.purchasePlace ?? ''
  );
  const [purchasePriceYen, setPurchasePriceYen] = useState<string>(
    initialBottle?.purchaseInfo.purchasePriceYen !== null &&
      initialBottle?.purchaseInfo.purchasePriceYen !== undefined
      ? String(initialBottle.purchaseInfo.purchasePriceYen)
      : ''
  );

  // メモとまた買いたい
  const [tastingNote, setTastingNote] = useState<string>(initialBottle?.tastingNote ?? '');
  const [wantToBuyAgain, setWantToBuyAgain] = useState<boolean>(
    initialBottle?.wantToBuyAgain ?? false
  );

  // 複数本一括登録（新規のみ、1〜10本）
  const [quantity, setQuantity] = useState<number>(1);

  // ユーザーが手動編集した項目名の集合（Gemini JSON 再取り込み時の上書き保護）
  const [userEditedFields, setUserEditedFields] = useState<Set<string>>(
    new Set(initialBottle?.userEditedFields ?? [])
  );

  // エラー・送信状態
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // 手動編集を記録するヘルパー
  const markUserEdited = (fieldKey: string) => {
    setUserEditedFields((prev) => new Set(prev).add(fieldKey));
  };

  // 開いている間に photos 等の親参照が変わっても編集中フォームがリセットされないよう最新値を ref で保持
  const latestPhotosRef = useRef<PhotoRecord[]>(photos);
  latestPhotosRef.current = photos;
  const latestInitialBottleRef = useRef<BottleRecord | null | undefined>(initialBottle);
  latestInitialBottleRef.current = initialBottle;
  const activeInitKey = isOpen ? (initialBottle?.id ?? '__create__') : null;

  // モーダルが開かれた時（または対象ボトルが切り替わった時）のみ初期データをセット
  useEffect(() => {
    if (activeInitKey === null) return;

    const targetBottle = latestInitialBottleRef.current;
    const currentPhotos = latestPhotosRef.current;

    setName(targetBottle?.name ?? '');
    setCategory(targetBottle?.category ?? '日本酒');
    setStatus(targetBottle?.status ?? 'unopened');
    setVolumeMl(
      targetBottle?.volumeMl !== null && targetBottle?.volumeMl !== undefined
        ? String(targetBottle.volumeMl)
        : ''
    );
    setAbv(
      targetBottle?.abv !== null && targetBottle?.abv !== undefined
        ? String(targetBottle.abv)
        : ''
    );
    setOpenedDate(targetBottle?.openedDate ?? '');
    setFinishedDate(targetBottle?.finishedDate ?? '');
    setDisposedDate(targetBottle?.disposedDate ?? '');
    setAttributes(
      (targetBottle?.categoryAttributes as Record<string, string | number>) ?? {}
    );

    // 写真の初期化
    if (targetBottle) {
      const existingPhotos = targetBottle.photoIds
        .map((pid) => currentPhotos.find((p) => p.id === pid))
        .filter((p): p is PhotoRecord => Boolean(p));
      setDraftPhotos(existingPhotos);
      setPhotoIds(targetBottle.photoIds);
      setPrimaryPhotoId(targetBottle.primaryPhotoId ?? targetBottle.photoIds[0] ?? null);
    } else {
      setDraftPhotos([]);
      setPhotoIds([]);
      setPrimaryPhotoId(null);
    }

    // 解説・出典
    setSummary(targetBottle?.description?.summary ?? '');
    setTasteProfile(targetBottle?.description?.tasteProfile ?? '');
    setBackground(targetBottle?.description?.background ?? '');
    setServingSuggestion(targetBottle?.description?.servingSuggestion ?? '');
    setSources(targetBottle?.sources ? [...targetBottle.sources] : []);
    setNewSourceUrl('');
    setNewSourceTitle('');

    // 相場目安
    setEstimatedPriceYen(
      targetBottle?.referencePrice?.estimatedPriceYen !== null &&
      targetBottle?.referencePrice?.estimatedPriceYen !== undefined
        ? String(targetBottle.referencePrice.estimatedPriceYen)
        : ''
    );
    setFetchedDate(targetBottle?.referencePrice?.fetchedDate ?? '');
    setEstimationBasis(targetBottle?.referencePrice?.estimationBasis ?? '');
    setReferencePriceNote(targetBottle?.referencePrice?.note ?? '');

    // 購入情報
    setPurchaseDate(targetBottle?.purchaseInfo.purchaseDate ?? '');
    setPurchasePlace(targetBottle?.purchaseInfo.purchasePlace ?? '');
    setPurchasePriceYen(
      targetBottle?.purchaseInfo.purchasePriceYen !== null &&
        targetBottle?.purchaseInfo.purchasePriceYen !== undefined
        ? String(targetBottle.purchaseInfo.purchasePriceYen)
        : ''
    );

    setTastingNote(targetBottle?.tastingNote ?? '');
    setWantToBuyAgain(targetBottle?.wantToBuyAgain ?? false);
    setQuantity(1);
    setUserEditedFields(new Set(targetBottle?.userEditedFields ?? []));
    setErrorMessage(null);
    setIsSubmitting(false);
    setIsExplanationCorrectionOpen(false);
    setExplanationAppliedNotice(null);
    setIsReferencePriceEstimateOpen(false);
    setReferencePriceAppliedNotice(null);
  }, [activeInitKey]);

  const explanationCorrectionTarget = useMemo<ExplanationCorrectionTarget>(() => {
    const numVol = volumeMl.trim() ? Number(volumeMl) : null;
    const numAbv = abv.trim() ? Number(abv) : null;
    const cleanAttributes: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(attributes)) {
      if (val !== undefined && val !== null && val !== '') {
        cleanAttributes[key] = key === 'vintageYear' && typeof val !== 'number' ? Number(val) : val;
      }
    }
    const hasDesc =
      summary.trim() || tasteProfile.trim() || background.trim() || servingSuggestion.trim();
    return {
      name: name.trim(),
      category,
      abv: numAbv !== null && !isNaN(numAbv) ? numAbv : null,
      volumeMl: numVol !== null && !isNaN(numVol) ? numVol : null,
      categoryAttributes: cleanAttributes as CategoryAttributes,
      description: hasDesc
        ? {
            summary: summary.trim(),
            tasteProfile: tasteProfile.trim(),
            background: background.trim(),
            servingSuggestion: servingSuggestion.trim(),
          }
        : null,
      sources,
    };
  }, [
    name,
    category,
    abv,
    volumeMl,
    attributes,
    summary,
    tasteProfile,
    background,
    servingSuggestion,
    sources,
  ]);

  const referencePriceEstimateTarget = useMemo<ReferencePriceEstimateTarget>(() => {
    const numVol = volumeMl.trim() ? Number(volumeMl) : null;
    const numAbv = abv.trim() ? Number(abv) : null;
    const numRef = estimatedPriceYen.trim() ? Number(estimatedPriceYen) : null;
    const validRef = numRef !== null && !isNaN(numRef) ? numRef : null;
    const cleanAttributes: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(attributes)) {
      if (val !== undefined && val !== null && val !== '') {
        cleanAttributes[key] = key === 'vintageYear' && typeof val !== 'number' ? Number(val) : val;
      }
    }
    const hasCurrentRef =
      validRef !== null || fetchedDate.trim() || referencePriceNote.trim();
    return {
      name: name.trim(),
      category,
      abv: numAbv !== null && !isNaN(numAbv) ? numAbv : null,
      volumeMl: numVol !== null && !isNaN(numVol) ? numVol : null,
      categoryAttributes: cleanAttributes as CategoryAttributes,
      currentReferencePrice: hasCurrentRef
        ? {
            estimatedPriceYen: validRef,
            fetchedDate: fetchedDate.trim() || null,
            ...(validRef !== null && estimationBasis !== '' ? { estimationBasis } : {}),
            ...(referencePriceNote.trim() ? { note: referencePriceNote.trim() } : {}),
          }
        : null,
    };
  }, [
    name,
    category,
    abv,
    volumeMl,
    attributes,
    estimatedPriceYen,
    fetchedDate,
    estimationBasis,
    referencePriceNote,
  ]);

  // 重複チェック
  const duplicateInfo = useMemo(() => {
    const trimmed = name.trim();
    if (!trimmed || isEditing) {
      return { hasDuplicate: false, breakdown: { inventory: 0, finished: 0, disposed: 0 }, matches: [] };
    }
    const numVol = volumeMl.trim() ? Number(volumeMl) : null;
    const rawVintage = hasVintageYearCategory(category) ? attributes['vintageYear'] : undefined;
    const numVintage =
      rawVintage !== undefined && rawVintage !== null && String(rawVintage).trim() !== ''
        ? Number(rawVintage)
        : null;
    const res = findDuplicateBottles(allBottles, {
      name: trimmed,
      category,
      volumeMl: numVol && !isNaN(numVol) ? numVol : null,
      vintageYear: numVintage && !isNaN(numVintage) ? numVintage : null,
    });
    const matches = res.exactMatches.length > 0 ? res.exactMatches : res.nameMatches;
    return {
      hasDuplicate: res.hasDuplicate,
      breakdown: res.breakdown,
      matches,
    };
  }, [name, category, volumeMl, attributes, allBottles, isEditing]);

  if (!isOpen) return null;

  // 写真追加ハンドラー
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

  // 写真削除ハンドラー
  const handleRemovePhoto = (photoId: string) => {
    const res = removePhotoFromDraft(photoIds, photoId, primaryPhotoId);
    setPhotoIds(res.photoIds);
    setPrimaryPhotoId(res.primaryPhotoId);
    setDraftPhotos((prev) => prev.filter((p) => p.id !== photoId));
  };

  // 代表写真の変更
  const handleSetPrimaryPhoto = (photoId: string) => {
    setPrimaryPhotoId(photoId);
  };

  // 写真の差し替え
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

  // Gemini JSON 取り込みハンドラー（手編集項目の上書き保護つき）
  const handleImportGeminiPayload = (payload: GeminiImportPayload) => {
    const numVol = volumeMl.trim() ? Number(volumeMl) : null;
    const numAb = abv.trim() ? Number(abv) : null;
    const numRef = estimatedPriceYen.trim() ? Number(estimatedPriceYen) : null;

    const currentDraft = {
      name,
      category,
      volumeMl: numVol && !isNaN(numVol) ? numVol : null,
      abv: numAb && !isNaN(numAb) ? numAb : null,
      categoryAttributes: attributes as CategoryAttributes,
      description:
        summary || tasteProfile || background || servingSuggestion
          ? ({
              summary,
              tasteProfile,
              background,
              servingSuggestion,
            } as SakeDescription)
          : null,
      sources,
      referencePrice:
        numRef !== null || fetchedDate || referencePriceNote
          ? ({
              estimatedPriceYen: numRef,
              fetchedDate: fetchedDate || null,
              ...(numRef !== null && estimationBasis !== '' ? { estimationBasis } : {}),
              note: referencePriceNote || undefined,
            } as ReferencePriceInfo)
          : null,
    };

    const { merged, skippedFields } = mergeGeminiPayloadIntoBottle(
      currentDraft,
      payload,
      Array.from(userEditedFields)
    );

    // フォームへ反映（取り込み・マージ結果が null の項目は入力欄を空にする）
    setName(merged.name);
    setCategory(merged.category);
    setVolumeMl(merged.volumeMl !== null ? String(merged.volumeMl) : '');
    setAbv(merged.abv !== null ? String(merged.abv) : '');
    setAttributes((merged.categoryAttributes as Record<string, string | number>) ?? {});

    setSummary(merged.description?.summary ?? '');
    setTasteProfile(merged.description?.tasteProfile ?? '');
    setBackground(merged.description?.background ?? '');
    setServingSuggestion(merged.description?.servingSuggestion ?? '');

    setSources(merged.sources ? [...merged.sources] : []);

    setEstimatedPriceYen(
      merged.referencePrice?.estimatedPriceYen !== null &&
      merged.referencePrice?.estimatedPriceYen !== undefined
        ? String(merged.referencePrice.estimatedPriceYen)
        : ''
    );
    setFetchedDate(merged.referencePrice?.fetchedDate ?? '');
    setEstimationBasis(
      merged.referencePrice?.estimatedPriceYen !== null &&
      merged.referencePrice?.estimatedPriceYen !== undefined
        ? (merged.referencePrice.estimationBasis ?? '')
        : ''
    );
    setReferencePriceNote(merged.referencePrice?.note ?? '');

    return { skippedFields };
  };

  // 既存銘柄からの流用ハンドラー
  const handleSelectReuse = (sourceBottle: BottleRecord, copyPhotos: boolean) => {
    const { draft, photosToClone } = createReuseDraftFromBottle(sourceBottle, {
      copyPhotos,
    });

    setName(draft.name);
    setCategory(draft.category);
    setVolumeMl(draft.volumeMl !== null && draft.volumeMl !== undefined ? String(draft.volumeMl) : '');
    setAbv(draft.abv !== null && draft.abv !== undefined ? String(draft.abv) : '');
    setStatus('unopened');
    setOpenedDate('');
    setFinishedDate('');
    setDisposedDate('');
    setAttributes((draft.categoryAttributes as Record<string, string | number>) ?? {});

    // 購入情報はリセット
    setPurchaseDate('');
    setPurchasePlace('');
    setPurchasePriceYen('');
    setTastingNote('');
    setWantToBuyAgain(false);

    // 解説・出典・相場目安
    setSummary(draft.description?.summary ?? '');
    setTasteProfile(draft.description?.tasteProfile ?? '');
    setBackground(draft.description?.background ?? '');
    setServingSuggestion(draft.description?.servingSuggestion ?? '');
    setSources(draft.sources ? [...draft.sources] : []);
    setEstimatedPriceYen(
      draft.referencePrice?.estimatedPriceYen !== null &&
      draft.referencePrice?.estimatedPriceYen !== undefined
        ? String(draft.referencePrice.estimatedPriceYen)
        : ''
    );
    setFetchedDate(draft.referencePrice?.fetchedDate ?? '');
    setEstimationBasis(
      draft.referencePrice?.estimatedPriceYen !== null &&
      draft.referencePrice?.estimatedPriceYen !== undefined
        ? (draft.referencePrice.estimationBasis ?? '')
        : ''
    );
    setReferencePriceNote(draft.referencePrice?.note ?? '');

    // 写真の引き継ぎ
    if (copyPhotos && photosToClone.length > 0) {
      const clonedRecords: PhotoRecord[] = [];
      for (const ptc of photosToClone) {
        const srcPhoto = photos.find((p) => p.id === ptc.sourcePhotoId);
        if (srcPhoto) {
          clonedRecords.push({
            ...srcPhoto,
            id: ptc.newPhotoId,
            bottleId: tempBottleId,
            driveFileId: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            deleted: false,
          });
        }
      }
      setDraftPhotos(clonedRecords);
      setPhotoIds(draft.photoIds ?? []);
      setPrimaryPhotoId(draft.primaryPhotoId ?? null);
    } else {
      setDraftPhotos([]);
      setPhotoIds([]);
      setPrimaryPhotoId(null);
    }

    // 手動編集フラグはリセット
    setUserEditedFields(new Set());
    setIsReuseModalOpen(false);
  };

  // 出典追加
  const handleAddSource = () => {
    const trimmedUrl = newSourceUrl.trim();
    if (!trimmedUrl) return;

    if (!trimmedUrl.startsWith('http://') && !trimmedUrl.startsWith('https://')) {
      setErrorMessage('出典URLは http:// または https:// から始まる必要があります');
      return;
    }

    setSources((prev) => [
      ...prev,
      {
        url: trimmedUrl,
        ...(newSourceTitle.trim() ? { title: newSourceTitle.trim() } : {}),
      },
    ]);
    setNewSourceUrl('');
    setNewSourceTitle('');
    markUserEdited('sources');
    setErrorMessage(null);
  };

  // 出典削除
  const handleRemoveSource = (index: number) => {
    setSources((prev) => prev.filter((_, i) => i !== index));
    markUserEdited('sources');
  };

  const currentAttributeLabels = CATEGORY_ATTRIBUTE_LABELS[category] ?? {};

  // フォーム送信
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    // 1. 名前チェック
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMessage('お酒の名前（銘柄名）を入力してください');
      return;
    }

    // 2. 日付チェック
    const validateDate = (d: string, label: string): string | null => {
      const trimmed = d.trim();
      if (!trimmed) return null;
      if (!isValidCalendarDate(trimmed)) {
        return `${label}に実在する有効な日付（YYYY-MM-DD）を入力してください`;
      }
      return null;
    };

    if (purchaseDate) {
      const err = validateDate(purchaseDate, '購入日');
      if (err) {
        setErrorMessage(err);
        return;
      }
    }
    if (fetchedDate) {
      const err = validateDate(fetchedDate, '相場目安の取得日');
      if (err) {
        setErrorMessage(err);
        return;
      }
    }
    if (status !== 'unopened') {
      if (openedDate) {
        const err = validateDate(openedDate, '開封日');
        if (err) {
          setErrorMessage(err);
          return;
        }
      }
      if (status === 'finished' && finishedDate) {
        const err = validateDate(finishedDate, '飲み切り日');
        if (err) {
          setErrorMessage(err);
          return;
        }
      }
      if (status === 'disposed' && disposedDate) {
        const err = validateDate(disposedDate, '手放した日');
        if (err) {
          setErrorMessage(err);
          return;
        }
      }
    }

    // 3. 数値チェック
    const numVolume = volumeMl.trim() ? Number(volumeMl) : null;
    if (numVolume !== null && (isNaN(numVolume) || numVolume <= 0)) {
      setErrorMessage('容量は正の数値を入力してください');
      return;
    }

    const numAbv = abv.trim() ? Number(abv) : null;
    if (numAbv !== null && (isNaN(numAbv) || numAbv < 0 || numAbv > 100)) {
      setErrorMessage('度数は0から100の間の数値を入力してください');
      return;
    }

    const numPrice = purchasePriceYen.trim() ? Number(purchasePriceYen) : null;
    if (numPrice !== null && (isNaN(numPrice) || numPrice < 0)) {
      setErrorMessage('購入価格は0以上の数値を入力してください');
      return;
    }

    const numRefPrice = estimatedPriceYen.trim() ? Number(estimatedPriceYen) : null;
    if (numRefPrice !== null && (isNaN(numRefPrice) || numRefPrice < 0)) {
      setErrorMessage('相場目安の推定価格は0以上の数値を入力してください');
      return;
    }

    // 4. 日付正規化
    let finalOpenedDate: string | null = null;
    let finalFinishedDate: string | null = null;
    let finalDisposedDate: string | null = null;

    if (status === 'opened') {
      finalOpenedDate = openedDate.trim() || null;
    } else if (status === 'finished') {
      finalOpenedDate = openedDate.trim() || null;
      finalFinishedDate = finishedDate.trim() || null;
    } else if (status === 'disposed') {
      finalOpenedDate = openedDate.trim() || null;
      finalDisposedDate = disposedDate.trim() || null;
    }

    // 5. 属性整理（現在の種類で許可された属性キーのみ保持）
    const cleanAttributes: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(attributes)) {
      if (!isAllowedCategoryAttributeKey(category, key)) continue;
      if (val !== undefined && val !== null && val !== '') {
        if (key === 'vintageYear') {
          cleanAttributes[key] = typeof val === 'number' ? val : Number(val);
        } else {
          cleanAttributes[key] = val;
        }
      }
    }

    // 6. 解説
    const hasDesc = summary.trim() || tasteProfile.trim() || background.trim() || servingSuggestion.trim();
    const finalDescription: SakeDescription | null = hasDesc
      ? {
          summary: summary.trim(),
          tasteProfile: tasteProfile.trim(),
          background: background.trim(),
          servingSuggestion: servingSuggestion.trim(),
        }
      : null;

    // 7. 相場目安
    const hasRef = numRefPrice !== null || fetchedDate.trim() || referencePriceNote.trim();
    const finalReferencePrice: ReferencePriceInfo | null = hasRef
      ? {
          estimatedPriceYen: numRefPrice,
          fetchedDate: fetchedDate.trim() || null,
          ...(numRefPrice !== null && estimationBasis !== '' ? { estimationBasis } : {}),
          ...(referencePriceNote.trim() ? { note: referencePriceNote.trim() } : {}),
        }
      : null;

    setIsSubmitting(true);
    try {
      if (isEditing && initialBottle) {
        // 既存編集
        const updatedBottle: BottleRecord = {
          ...initialBottle,
          name: trimmedName,
          category,
          status,
          volumeMl: numVolume,
          abv: numAbv,
          openedDate: finalOpenedDate,
          finishedDate: finalFinishedDate,
          disposedDate: finalDisposedDate,
          categoryAttributes: cleanAttributes as CategoryAttributes,
          purchaseInfo: {
            purchaseDate: purchaseDate.trim() || null,
            purchasePlace: purchasePlace.trim(),
            purchasePriceYen: numPrice,
          },
          tastingNote: tastingNote.trim(),
          wantToBuyAgain,
          description: finalDescription,
          sources: sources.filter((s) => s.url.trim().length > 0),
          referencePrice: finalReferencePrice,
          photoIds,
          primaryPhotoId,
          userEditedFields: Array.from(userEditedFields),
          updatedAt: new Date().toISOString(),
        } as BottleRecord;
        await onSubmit(updatedBottle, { draftPhotos });
      } else {
        // 新規登録
        const createInput = {
          name: trimmedName,
          category,
          status,
          volumeMl: numVolume,
          abv: numAbv,
          openedDate: finalOpenedDate,
          finishedDate: finalFinishedDate,
          disposedDate: finalDisposedDate,
          categoryAttributes: cleanAttributes as CategoryAttributes,
          purchaseInfo: {
            purchaseDate: purchaseDate.trim() || null,
            purchasePlace: purchasePlace.trim(),
            purchasePriceYen: numPrice,
          },
          tastingNote: tastingNote.trim(),
          wantToBuyAgain,
          description: finalDescription,
          sources: sources.filter((s) => s.url.trim().length > 0),
          referencePrice: finalReferencePrice,
          photoIds,
          primaryPhotoId,
          userEditedFields: Array.from(userEditedFields),
        } as CreateBottleInput;
        await onSubmit(createInput, { quantity, draftPhotos });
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
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 overflow-hidden sm:overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? 'お酒の編集' : 'お酒の登録'}
      >
        <div className="bg-white w-full max-w-lg md:max-w-2xl lg:max-w-3xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[92vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden animate-in fade-in duration-200">
          {/* ヘッダー */}
          <div className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-stone-200 px-4 py-3 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <h2 className="text-base sm:text-lg font-bold text-stone-900">
                {isEditing ? 'お酒を編集' : 'お酒を登録'}
              </h2>
              {!isEditing && (
                <button
                  type="button"
                  onClick={() => setIsReuseModalOpen(true)}
                  className="min-h-touch px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-xl text-xs font-bold flex items-center gap-1 transition shadow-sm"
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
            {/* エラー表示 */}
            {errorMessage && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl font-medium animate-in fade-in duration-200">
                {errorMessage}
              </div>
            )}

            {/* 重複警告バナー */}
            {duplicateInfo.hasDuplicate && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 text-amber-950 rounded-2xl space-y-2 text-xs animate-in fade-in duration-200">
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
                      className="min-h-touch px-3 py-1.5 bg-amber-900 hover:bg-amber-800 text-white font-bold text-xs rounded-xl whitespace-nowrap transition shadow-sm flex-shrink-0"
                    >
                      この銘柄から流用する
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* ① 写真を選ぶセクション */}
            <div className="p-4 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
              <PhotoManagerSection
                photos={draftPhotos}
                primaryPhotoId={primaryPhotoId}
                isProcessing={isProcessingPhotos}
                onAddFiles={handleAddPhotos}
                onRemovePhoto={handleRemovePhoto}
                onSetPrimaryPhoto={handleSetPrimaryPhoto}
                onReplaceFile={handleReplacePhoto}
                disabled={isSubmitting}
              />
            </div>

            {/* ②・③ Gemini 相談・取り込みセクション */}
            <GeminiConsultSection
              onImportPayload={handleImportGeminiPayload}
              onImportBatch={handleImportBatch}
              isEditing={isEditing}
              disabled={isSubmitting}
            />

            {/* ④ 確認・修正：基本情報 */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-stone-700">基本スペック</h3>
              <div>
                <label className="block text-xs font-bold text-stone-700 mb-1">
                  名前・銘柄名 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    markUserEdited('name');
                  }}
                  placeholder="例: 獺祭 純米大吟醸45"
                  required
                  className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-stone-700 mb-1">
                    種類 <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={category}
                    onChange={(e) => {
                      const newCat = e.target.value as SakeCategory;
                      const nextAttrs = migrateCategoryAttributesOnChange(
                        category,
                        newCat,
                        attributes
                      );
                      setCategory(newCat);
                      setAttributes(nextAttrs);
                      setUserEditedFields((prev) => {
                        const next = new Set<string>();
                        for (const field of prev) {
                          if (field.startsWith('categoryAttributes.')) {
                            const attrKey = field.slice('categoryAttributes.'.length);
                            if (isAllowedCategoryAttributeKey(newCat, attrKey)) {
                              next.add(field);
                            }
                          } else {
                            next.add(field);
                          }
                        }
                        if (
                          category === 'ワイン' &&
                          newCat === 'スパークリングワイン' &&
                          prev.has('categoryAttributes.wineType') &&
                          Object.hasOwn(nextAttrs, 'sparklingType')
                        ) {
                          next.add('categoryAttributes.sparklingType');
                        }
                        next.add('category');
                        return next;
                      });
                    }}
                    className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                  >
                    {SAKE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-700 mb-1">
                    状態 <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as BottleStatus)}
                    className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                  >
                    {BOTTLE_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    容量（ml）
                  </label>
                  <input
                    type="number"
                    value={volumeMl}
                    onChange={(e) => {
                      setVolumeMl(e.target.value);
                      markUserEdited('volumeMl');
                    }}
                    placeholder="例: 720"
                    min="1"
                    className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    度数（%）
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={abv}
                    onChange={(e) => {
                      setAbv(e.target.value);
                      markUserEdited('abv');
                    }}
                    placeholder="例: 15.5"
                    min="0"
                    max="100"
                    className="w-full min-h-touch px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                  />
                </div>
              </div>
            </div>

            {/* 状態連動の日付欄 */}
            {status !== 'unopened' && (
              <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
                <h3 className="text-xs font-bold text-stone-700">状態に関する日付</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-stone-600 mb-1">
                      開封日（任意）
                    </label>
                    <input
                      type="date"
                      value={openedDate}
                      onChange={(e) => setOpenedDate(e.target.value)}
                      className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                    />
                  </div>

                  {status === 'finished' && (
                    <div>
                      <label className="block text-xs font-medium text-stone-600 mb-1">
                        飲み切り日（任意）
                      </label>
                      <input
                        type="date"
                        value={finishedDate}
                        onChange={(e) => setFinishedDate(e.target.value)}
                        className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                      />
                    </div>
                  )}

                  {status === 'disposed' && (
                    <div>
                      <label className="block text-xs font-medium text-stone-600 mb-1">
                        手放した日（任意）
                      </label>
                      <input
                        type="date"
                        value={disposedDate}
                        onChange={(e) => setDisposedDate(e.target.value)}
                        className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 種類別属性入力欄 */}
            {Object.keys(currentAttributeLabels).length > 0 && (
              <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
                <h3 className="text-xs font-bold text-stone-700">
                  {category}の追加属性（任意）
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {Object.entries(currentAttributeLabels).map(([attrKey, label]) => {
                    const val = attributes[attrKey] ?? '';
                    const isNumber = attrKey === 'vintageYear';
                    return (
                      <div key={attrKey}>
                        <label className="block text-xs font-medium text-stone-600 mb-1">
                          {label}
                        </label>
                        <input
                          type={isNumber ? 'number' : 'text'}
                          value={val}
                          onChange={(e) => {
                            const v = e.target.value;
                            setAttributes((prev) => ({
                              ...prev,
                              [attrKey]: isNumber ? (v ? Number(v) : '') : v,
                            }));
                            markUserEdited(`categoryAttributes.${attrKey}`);
                          }}
                          placeholder={`例: ${label}`}
                          className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm outline-none"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* お酒の解説（4部構成） */}
            <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="text-xs font-bold text-stone-700">お酒の解説（4部構成・任意）</h3>
                  <p className="text-[11px] text-stone-500">
                    目安300〜500字。Gemini 相談で自動入力、または手入力・修正できます。
                  </p>
                </div>
                {isEditing && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setIsExplanationCorrectionOpen(true)}
                    className="min-h-touch px-3 py-1.5 bg-white hover:bg-stone-100 disabled:opacity-50 border border-stone-300 text-stone-800 text-xs font-bold rounded-xl transition inline-flex items-center gap-1.5 shrink-0"
                  >
                    <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />
                    <span>URLから説明を修正</span>
                  </button>
                )}
              </div>

              {isEditing && explanationAppliedNotice && (
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{explanationAppliedNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExplanationAppliedNotice(null)}
                    aria-label="反映通知を閉じる"
                    className="min-h-touch min-w-touch p-1 text-emerald-700 hover:text-emerald-950 rounded-lg hover:bg-emerald-100 transition flex items-center justify-center shrink-0"
                  >
                    <CloseIcon className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    ① ひとことで
                  </label>
                  <textarea
                    value={summary}
                    onChange={(e) => {
                      setSummary(e.target.value);
                      markUserEdited('description.summary');
                    }}
                    placeholder="例: 洋梨のような華やかな香りと透明感のあるキレが際立つ一本"
                    rows={2}
                    className="w-full px-3 py-2 bg-white border border-stone-300 rounded-xl text-xs outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    ② 味わい
                  </label>
                  <textarea
                    value={tasteProfile}
                    onChange={(e) => {
                      setTasteProfile(e.target.value);
                      markUserEdited('description.tasteProfile');
                    }}
                    placeholder="例: 上品な甘みと爽やかな酸味が調和し、口に含むと心地よい余韻が続きます"
                    rows={2}
                    className="w-full px-3 py-2 bg-white border border-stone-300 rounded-xl text-xs outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    ③ 背景・歴史
                  </label>
                  <textarea
                    value={background}
                    onChange={(e) => {
                      setBackground(e.target.value);
                      markUserEdited('description.background');
                    }}
                    placeholder="例: 山口県岩国市の旭酒造が手掛ける純米大吟醸。山田錦を45%まで磨き上げて仕込んでいます"
                    rows={2}
                    className="w-full px-3 py-2 bg-white border border-stone-300 rounded-xl text-xs outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    ④ おすすめの飲み方
                  </label>
                  <textarea
                    value={servingSuggestion}
                    onChange={(e) => {
                      setServingSuggestion(e.target.value);
                      markUserEdited('description.servingSuggestion');
                    }}
                    placeholder="例: 10〜12℃に冷やしてワイングラスで楽しむのがおすすめ。白身魚の刺身やカルパッチョと好相性"
                    rows={2}
                    className="w-full px-3 py-2 bg-white border border-stone-300 rounded-xl text-xs outline-none"
                  />
                </div>
              </div>

              {/* 出典 URL リスト */}
              <div className="pt-2 border-t border-stone-200 space-y-2">
                <label className="block text-xs font-bold text-stone-700">出典（任意）</label>
                {sources.length > 0 && (
                  <ul className="space-y-1.5">
                    {sources.map((src, i) => (
                      <li
                        key={i}
                        className="p-2 bg-white rounded-xl border border-stone-200 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          {src.title && <span className="font-bold block truncate">{src.title}</span>}
                          <a
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-stone-500 hover:text-stone-900 underline truncate block"
                          >
                            {src.url}
                          </a>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveSource(i)}
                          className="min-h-touch min-w-touch p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg flex items-center justify-center flex-shrink-0"
                          aria-label="出典を削除"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="url"
                      value={newSourceUrl}
                      onChange={(e) => setNewSourceUrl(e.target.value)}
                      placeholder="出典URL (https://...)"
                      className="w-full min-h-touch px-3 py-1.5 bg-white border border-stone-300 rounded-xl text-xs outline-none"
                    />
                    <input
                      type="text"
                      value={newSourceTitle}
                      onChange={(e) => setNewSourceTitle(e.target.value)}
                      placeholder="出典タイトル（任意）"
                      className="w-full min-h-touch px-3 py-1.5 bg-white border border-stone-300 rounded-xl text-xs outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddSource}
                    disabled={!newSourceUrl.trim()}
                    className="min-h-touch px-3 py-1.5 bg-stone-200 hover:bg-stone-300 disabled:opacity-50 text-stone-800 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>出典を追加</span>
                  </button>
                </div>
              </div>
            </div>

            {/* 相場目安（購入価格とは分離） */}
            <div className="p-3.5 bg-amber-50/70 rounded-2xl border border-amber-200 space-y-3">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="text-xs font-bold text-amber-900">相場目安（市場参考値・任意）</h3>
                  <p className="text-[11px] text-amber-800">
                    ※購入価格とは構造上完全に分離されています。Gemini 相談で取得または手入力可能。
                  </p>
                </div>
                {isEditing && (
                  <button
                    type="button"
                    onClick={() => {
                      setReferencePriceAppliedNotice(null);
                      setIsReferencePriceEstimateOpen(true);
                    }}
                    className="min-h-touch px-3 py-1.5 bg-white hover:bg-amber-100/70 border border-amber-300 text-amber-900 text-xs font-bold rounded-xl transition inline-flex items-center gap-1.5 shrink-0"
                  >
                    <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />
                    <span>
                      {estimatedPriceYen.trim() === '' ? '相場目安を調べる' : '相場目安を再推定'}
                    </span>
                  </button>
                )}
              </div>

              {referencePriceAppliedNotice && (
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl font-medium flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CheckIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{referencePriceAppliedNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReferencePriceAppliedNotice(null)}
                    aria-label="相場目安反映の通知を閉じる"
                    className="min-h-touch min-w-touch p-1 text-emerald-700 hover:text-emerald-950 rounded-lg hover:bg-emerald-100 transition flex items-center justify-center shrink-0"
                  >
                    <CloseIcon className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-amber-900 mb-1">
                    推定相場（円・税込目安）
                  </label>
                  <input
                    type="number"
                    value={estimatedPriceYen}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setEstimatedPriceYen(nextVal);
                      if (nextVal.trim() === '') {
                        setEstimationBasis('');
                      }
                      markUserEdited('referencePrice');
                    }}
                    placeholder="例: 1800"
                    min="0"
                    className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-sm outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-amber-900 mb-1">
                    取得日
                  </label>
                  <input
                    type="date"
                    value={fetchedDate}
                    onChange={(e) => {
                      setFetchedDate(e.target.value);
                      markUserEdited('referencePrice');
                    }}
                    className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-amber-900 mb-1">
                  推定の根拠区分
                </label>
                <select
                  value={estimationBasis}
                  disabled={estimatedPriceYen.trim() === ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEstimationBasis(
                      val === 'market' || val === 'inferred' ? val : ''
                    );
                    markUserEdited('referencePrice');
                  }}
                  className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-sm outline-none disabled:bg-amber-50/50 disabled:text-stone-400 disabled:cursor-not-allowed"
                >
                  <option value="">未指定</option>
                  <option value="market">販売情報ベース（国内販売価格より）</option>
                  <option value="inferred">根拠から推測（定価・類似銘柄等）</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-amber-900 mb-1">
                  {estimationBasis === 'inferred' ? '推測の根拠（一言）' : '相場の補足メモ'}
                </label>
                <input
                  type="text"
                  value={referencePriceNote}
                  onChange={(e) => {
                    setReferencePriceNote(e.target.value);
                    markUserEdited('referencePrice');
                  }}
                  placeholder={
                    estimationBasis === 'inferred'
                      ? '例: 720ml メーカー希望小売価格（税込定価）から推測'
                      : '例: 720ml 国内酒販店の税込実売目安、公式通販価格など'
                  }
                  className="w-full min-h-touch px-3 py-2 bg-white border border-amber-300 rounded-xl text-xs outline-none"
                />
              </div>
            </div>

            {/* 購入情報 */}
            <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
              <h3 className="text-xs font-bold text-stone-700">購入情報（任意）</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    購入日
                  </label>
                  <input
                    type="date"
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    購入価格（円）
                  </label>
                  <input
                    type="number"
                    value={purchasePriceYen}
                    onChange={(e) => setPurchasePriceYen(e.target.value)}
                    placeholder="例: 3500"
                    min="0"
                    className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  購入場所・店舗
                </label>
                <input
                  type="text"
                  value={purchasePlace}
                  onChange={(e) => setPurchasePlace(e.target.value)}
                  placeholder="例: 地元の酒販店、やまや"
                  className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm"
                />
              </div>
            </div>

            {/* 感想メモとまた買いたい */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-stone-700 mb-1">
                  感想・メモ（任意）
                </label>
                <textarea
                  value={tastingNote}
                  onChange={(e) => setTastingNote(e.target.value)}
                  placeholder="味わいや飲んだ際の感想、合わせたい料理など"
                  rows={2}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-sm outline-none transition"
                />
              </div>

              <div className="flex items-center gap-2">
                <label className="min-h-touch flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={wantToBuyAgain}
                    onChange={(e) => setWantToBuyAgain(e.target.checked)}
                    className="w-5 h-5 rounded text-stone-900 focus:ring-0 border-stone-300 cursor-pointer"
                  />
                  <span className="text-sm font-semibold text-stone-800">
                    また買いたい（お気に入りに登録）
                  </span>
                </label>
              </div>
            </div>

            {/* 新規登録時のみ: 登録本数（1〜10本） */}
            {!isEditing && (
              <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-bold text-stone-700">登録本数</h3>
                    <p className="text-[11px] text-stone-500">
                      同じ銘柄を複数本同時に登録できます（各ボトル独立管理）
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={quantity <= 1}
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      className="min-h-touch min-w-touch p-2 bg-white border border-stone-300 hover:bg-stone-100 disabled:opacity-40 rounded-xl font-bold text-sm flex items-center justify-center transition"
                      aria-label="本数を1減らす"
                    >
                      −
                    </button>
                    <span className="w-8 text-center text-sm font-bold text-stone-900">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      disabled={quantity >= 10}
                      onClick={() => setQuantity((q) => Math.min(10, q + 1))}
                      className="min-h-touch min-w-touch p-2 bg-white border border-stone-300 hover:bg-stone-100 disabled:opacity-40 rounded-xl font-bold text-sm flex items-center justify-center transition"
                      aria-label="本数を1増やす"
                    >
                      ＋
                    </button>
                  </div>
                </div>
                {quantity > 1 && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 p-2 rounded-lg font-medium">
                    ※同じ内容で {quantity} 本のボトルを一括登録します。写真は各ボトルに個別に複製されます。
                  </p>
                )}
              </div>
            )}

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
                disabled={isSubmitting || isProcessingPhotos}
                className="w-2/3 md:w-auto md:min-w-[200px] md:px-6 min-h-touch bg-stone-900 hover:bg-stone-800 text-white font-bold text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-2"
              >
                {isSubmitting ? (
                  <span>保存中...</span>
                ) : isEditing ? (
                  <span>更新を保存</span>
                ) : quantity > 1 ? (
                  <span>{quantity}本まとめて登録する</span>
                ) : (
                  <span>登録する</span>
                )}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* 流用銘柄ピッカーモーダル */}
      {isReuseModalOpen && (
        <ReuseBottlePickerModal
          isOpen={isReuseModalOpen}
          allBottles={allBottles}
          photos={photos}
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
          allBottles={allBottles}
          onClose={() => {
            setIsBatchModalOpen(false);
            setBatchImportResult(null);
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
            setSummary(proposal.description.summary);
            setTasteProfile(proposal.description.tasteProfile);
            setBackground(proposal.description.background);
            setServingSuggestion(proposal.description.servingSuggestion);
            setSources(proposal.sources);
            setUserEditedFields((prev) => {
              const next = new Set(prev);
              next.add('description.summary');
              next.add('description.tasteProfile');
              next.add('description.background');
              next.add('description.servingSuggestion');
              next.add('sources');
              return next;
            });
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
            const ref = proposal.referencePrice;
            setEstimatedPriceYen(
              ref.estimatedPriceYen !== null ? String(ref.estimatedPriceYen) : ''
            );
            setFetchedDate(ref.fetchedDate ?? '');
            setEstimationBasis(ref.estimationBasis ?? '');
            setReferencePriceNote(ref.note ?? '');
            markUserEdited('referencePrice');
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

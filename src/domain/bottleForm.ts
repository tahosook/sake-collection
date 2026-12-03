import {
  BottleRecord,
  BottleStatus,
  CategoryAttributes,
  DescriptionSource,
  PhotoRecord,
  ReferencePriceBasis,
  ReferencePriceInfo,
  SakeCategory,
  SakeDescription,
} from '../types/sake';
import {
  CreateBottleInput,
  createReuseDraftFromBottle,
} from './bottleUtils';
import {
  getCategoryAttributeDefs,
  hasVintageYearCategory,
  migrateCategoryAttributesOnChange,
  migrateUserEditedFieldsOnCategoryChange,
  sanitizeCategoryAttributes,
} from './categories';
import { ExplanationCorrectionProposal, ExplanationCorrectionTarget } from './explanationCorrection';
import { GeminiImportPayload, mergeGeminiPayloadIntoBottle } from './geminiPrompt';
import { createClonedPhotoRecord } from './photoUtils';
import {
  ReferencePriceEstimateProposal,
  ReferencePriceEstimateTarget,
} from './referencePriceEstimate';
import {
  BOTTLE_TEXT_MAX_LENGTHS,
  isValidCalendarDate,
  isValidHttpUrl,
} from './validation';

/**
 * 登録・編集フォームの全入力フィールド状態
 */
export interface BottleFormValues {
  name: string;
  category: SakeCategory;
  status: BottleStatus;
  volumeMl: string;
  abv: string;
  openedDate: string;
  finishedDate: string;
  disposedDate: string;
  attributes: Record<string, string | number>;
  summary: string;
  tasteProfile: string;
  background: string;
  servingSuggestion: string;
  sources: DescriptionSource[];
  estimatedPriceYen: string;
  fetchedDate: string;
  estimationBasis: ReferencePriceBasis | '';
  referencePriceNote: string;
  purchaseDate: string;
  purchasePlace: string;
  purchasePriceYen: string;
  tastingNote: string;
  wantToBuyAgain: boolean;
  quantity: number;
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function buildDescriptionFromValues(values: BottleFormValues): SakeDescription | null {
  const hasDesc =
    values.summary.trim() ||
    values.tasteProfile.trim() ||
    values.background.trim() ||
    values.servingSuggestion.trim();
  if (!hasDesc) return null;
  return {
    summary: values.summary.trim(),
    tasteProfile: values.tasteProfile.trim(),
    background: values.background.trim(),
    servingSuggestion: values.servingSuggestion.trim(),
  };
}

function buildReferencePriceFromValues(
  values: BottleFormValues,
  numRefPrice: number | null
): ReferencePriceInfo | null {
  const hasRef =
    numRefPrice !== null ||
    values.fetchedDate.trim().length > 0 ||
    values.referencePriceNote.trim().length > 0;
  if (!hasRef) return null;

  return {
    estimatedPriceYen: numRefPrice,
    fetchedDate: values.fetchedDate.trim() || null,
    ...(numRefPrice !== null && values.estimationBasis !== ''
      ? { estimationBasis: values.estimationBasis }
      : {}),
    ...(values.referencePriceNote.trim() ? { note: values.referencePriceNote.trim() } : {}),
  };
}

/**
 * ボトル（または新規作成）からフォーム入力初期値を生成する純粋関数
 */
export function createInitialBottleFormValues(
  bottle?: BottleRecord | null
): BottleFormValues {
  return {
    name: bottle?.name ?? '',
    category: bottle?.category ?? '日本酒',
    status: bottle?.status ?? 'unopened',
    volumeMl:
      bottle?.volumeMl !== null && bottle?.volumeMl !== undefined
        ? String(bottle.volumeMl)
        : '',
    abv:
      bottle?.abv !== null && bottle?.abv !== undefined ? String(bottle.abv) : '',
    openedDate: bottle?.openedDate ?? '',
    finishedDate: bottle?.finishedDate ?? '',
    disposedDate: bottle?.disposedDate ?? '',
    attributes: bottle
      ? { ...(bottle.categoryAttributes as Record<string, string | number>) }
      : {},
    summary: bottle?.description?.summary ?? '',
    tasteProfile: bottle?.description?.tasteProfile ?? '',
    background: bottle?.description?.background ?? '',
    servingSuggestion: bottle?.description?.servingSuggestion ?? '',
    sources: bottle?.sources ? bottle.sources.map((s) => ({ ...s })) : [],
    estimatedPriceYen:
      bottle?.referencePrice?.estimatedPriceYen !== null &&
      bottle?.referencePrice?.estimatedPriceYen !== undefined
        ? String(bottle.referencePrice.estimatedPriceYen)
        : '',
    fetchedDate: bottle?.referencePrice?.fetchedDate ?? '',
    estimationBasis: bottle?.referencePrice?.estimationBasis ?? '',
    referencePriceNote: bottle?.referencePrice?.note ?? '',
    purchaseDate: bottle?.purchaseInfo.purchaseDate ?? '',
    purchasePlace: bottle?.purchaseInfo.purchasePlace ?? '',
    purchasePriceYen:
      bottle?.purchaseInfo.purchasePriceYen !== null &&
      bottle?.purchaseInfo.purchasePriceYen !== undefined
        ? String(bottle.purchaseInfo.purchasePriceYen)
        : '',
    tastingNote: bottle?.tastingNote ?? '',
    wantToBuyAgain: bottle?.wantToBuyAgain ?? false,
    quantity: 1,
  };
}

/**
 * 種類変更時の属性・userEditedFields 移行を適用する純粋関数
 */
export function changeFormCategory(
  values: BottleFormValues,
  userEditedFields: ReadonlySet<string>,
  nextCategory: SakeCategory
): { values: BottleFormValues; userEditedFields: Set<string> } {
  const nextAttributes = migrateCategoryAttributesOnChange(
    values.category,
    nextCategory,
    values.attributes
  );
  const nextEditedFields = migrateUserEditedFieldsOnCategoryChange(
    values.category,
    nextCategory,
    userEditedFields,
    nextAttributes
  );

  return {
    values: {
      ...values,
      category: nextCategory,
      attributes: nextAttributes,
    },
    userEditedFields: nextEditedFields,
  };
}

/**
 * Gemini JSON 取り込み結果を現在のフォーム値へ手編集保護付きでマージする純粋関数
 */
export function applyGeminiPayloadToFormValues(
  values: BottleFormValues,
  userEditedFields: ReadonlySet<string>,
  payload: GeminiImportPayload
): { values: BottleFormValues; skippedFields: string[] } {
  const numVol = parseOptionalNumber(values.volumeMl);
  const numAb = parseOptionalNumber(values.abv);
  const numRef = parseOptionalNumber(values.estimatedPriceYen);

  const hasRawDesc =
    values.summary || values.tasteProfile || values.background || values.servingSuggestion;

  const currentDraft: CreateBottleInput = {
    name: values.name,
    category: values.category,
    volumeMl: numVol,
    abv: numAb,
    categoryAttributes: values.attributes as CategoryAttributes,
    description: hasRawDesc
      ? {
          summary: values.summary,
          tasteProfile: values.tasteProfile,
          background: values.background,
          servingSuggestion: values.servingSuggestion,
        }
      : null,
    sources: values.sources,
    referencePrice:
      numRef !== null || values.fetchedDate || values.referencePriceNote
        ? {
            estimatedPriceYen: numRef,
            fetchedDate: values.fetchedDate || null,
            ...(numRef !== null && values.estimationBasis !== ''
              ? { estimationBasis: values.estimationBasis }
              : {}),
            ...(values.referencePriceNote ? { note: values.referencePriceNote } : {}),
          }
        : null,
  };

  const { merged, skippedFields } = mergeGeminiPayloadIntoBottle(
    currentDraft,
    payload,
    Array.from(userEditedFields)
  );

  const hasMergedRefPrice =
    merged.referencePrice?.estimatedPriceYen !== null &&
    merged.referencePrice?.estimatedPriceYen !== undefined;

  return {
    values: {
      ...values,
      name: merged.name,
      category: merged.category,
      volumeMl: merged.volumeMl !== null && merged.volumeMl !== undefined ? String(merged.volumeMl) : '',
      abv: merged.abv !== null && merged.abv !== undefined ? String(merged.abv) : '',
      attributes: (merged.categoryAttributes as Record<string, string | number>) ?? {},
      summary: merged.description?.summary ?? '',
      tasteProfile: merged.description?.tasteProfile ?? '',
      background: merged.description?.background ?? '',
      servingSuggestion: merged.description?.servingSuggestion ?? '',
      sources: merged.sources ? merged.sources.map((s) => ({ ...s })) : [],
      estimatedPriceYen: hasMergedRefPrice ? String(merged.referencePrice!.estimatedPriceYen) : '',
      fetchedDate: merged.referencePrice?.fetchedDate ?? '',
      estimationBasis: hasMergedRefPrice ? (merged.referencePrice!.estimationBasis ?? '') : '',
      referencePriceNote: merged.referencePrice?.note ?? '',
    },
    skippedFields,
  };
}

/**
 * 既存ボトル流用ドラフトからフォーム値と写真クローン指示を生成する純粋関数
 */
export function applyReuseDraftToFormValues(
  sourceBottle: BottleRecord,
  options: { copyPhotos?: boolean } = {}
): {
  values: BottleFormValues;
  draft: CreateBottleInput;
  photosToClone: Array<{ sourcePhotoId: string; newPhotoId: string }>;
} {
  const { draft, photosToClone } = createReuseDraftFromBottle(sourceBottle, options);
  const hasRefPrice =
    draft.referencePrice?.estimatedPriceYen !== null &&
    draft.referencePrice?.estimatedPriceYen !== undefined;

  const values: BottleFormValues = {
    name: draft.name,
    category: draft.category,
    status: 'unopened',
    volumeMl:
      draft.volumeMl !== null && draft.volumeMl !== undefined ? String(draft.volumeMl) : '',
    abv: draft.abv !== null && draft.abv !== undefined ? String(draft.abv) : '',
    openedDate: '',
    finishedDate: '',
    disposedDate: '',
    attributes: (draft.categoryAttributes as Record<string, string | number>) ?? {},
    summary: draft.description?.summary ?? '',
    tasteProfile: draft.description?.tasteProfile ?? '',
    background: draft.description?.background ?? '',
    servingSuggestion: draft.description?.servingSuggestion ?? '',
    sources: draft.sources ? draft.sources.map((s) => ({ ...s })) : [],
    estimatedPriceYen: hasRefPrice ? String(draft.referencePrice!.estimatedPriceYen) : '',
    fetchedDate: draft.referencePrice?.fetchedDate ?? '',
    estimationBasis: hasRefPrice ? (draft.referencePrice!.estimationBasis ?? '') : '',
    referencePriceNote: draft.referencePrice?.note ?? '',
    purchaseDate: '',
    purchasePlace: '',
    purchasePriceYen: '',
    tastingNote: '',
    wantToBuyAgain: false,
    quantity: 1,
  };

  return {
    values,
    draft,
    photosToClone,
  };
}

/**
 * 流用時に元写真レコードから新しいボトル用の写真ドラフトを複製する純粋関数
 */
export function clonePhotosForBottle(
  sourcePhotos: readonly PhotoRecord[],
  photosToClone: ReadonlyArray<{ sourcePhotoId: string; newPhotoId: string }>,
  targetBottleId: string,
  nowIso: string = new Date().toISOString()
): PhotoRecord[] {
  const clonedRecords: PhotoRecord[] = [];
  for (const ptc of photosToClone) {
    const srcPhoto = sourcePhotos.find((p) => p.id === ptc.sourcePhotoId);
    if (srcPhoto) {
      clonedRecords.push(
        createClonedPhotoRecord({
          sourcePhoto: srcPhoto,
          newPhotoId: ptc.newPhotoId,
          bottleId: targetBottleId,
          nowIso,
        })
      );
    }
  }
  return clonedRecords;
}

/**
 * 説明修正モーダルの提案内容をフォーム値と userEditedFields へ反映する純粋関数
 */
export function applyExplanationCorrectionToFormValues(
  values: BottleFormValues,
  userEditedFields: ReadonlySet<string>,
  proposal: ExplanationCorrectionProposal
): { values: BottleFormValues; userEditedFields: Set<string> } {
  const nextEdited = new Set(userEditedFields);
  nextEdited.add('description.summary');
  nextEdited.add('description.tasteProfile');
  nextEdited.add('description.background');
  nextEdited.add('description.servingSuggestion');
  nextEdited.add('sources');

  return {
    values: {
      ...values,
      summary: proposal.description.summary,
      tasteProfile: proposal.description.tasteProfile,
      background: proposal.description.background,
      servingSuggestion: proposal.description.servingSuggestion,
      sources: proposal.sources.map((s) => ({ ...s })),
    },
    userEditedFields: nextEdited,
  };
}

/**
 * 相場目安再推定モーダルの提案内容をフォーム値と userEditedFields へ反映する純粋関数
 */
export function applyReferencePriceToFormValues(
  values: BottleFormValues,
  userEditedFields: ReadonlySet<string>,
  proposal: ReferencePriceEstimateProposal
): { values: BottleFormValues; userEditedFields: Set<string> } {
  const nextEdited = new Set(userEditedFields);
  nextEdited.add('referencePrice');
  const ref = proposal.referencePrice;
  const hasPrice = ref.estimatedPriceYen !== null;

  return {
    values: {
      ...values,
      estimatedPriceYen: hasPrice ? String(ref.estimatedPriceYen) : '',
      fetchedDate: ref.fetchedDate ?? '',
      estimationBasis: hasPrice ? (ref.estimationBasis ?? '') : '',
      referencePriceNote: ref.note ?? '',
    },
    userEditedFields: nextEdited,
  };
}

/**
 * フォーム値から説明修正モーダル用の対象オブジェクトを構築する純粋関数
 */
export function buildExplanationCorrectionTargetFromForm(
  values: BottleFormValues
): ExplanationCorrectionTarget {
  return {
    name: values.name.trim(),
    category: values.category,
    abv: parseOptionalNumber(values.abv),
    volumeMl: parseOptionalNumber(values.volumeMl),
    categoryAttributes: sanitizeCategoryAttributes(values.category, values.attributes),
    description: buildDescriptionFromValues(values),
    sources: values.sources,
  };
}

/**
 * フォーム値から相場目安再推定モーダル用の対象オブジェクトを構築する純粋関数
 */
export function buildReferencePriceEstimateTargetFromForm(
  values: BottleFormValues
): ReferencePriceEstimateTarget {
  const validRef = parseOptionalNumber(values.estimatedPriceYen);
  return {
    name: values.name.trim(),
    category: values.category,
    abv: parseOptionalNumber(values.abv),
    volumeMl: parseOptionalNumber(values.volumeMl),
    categoryAttributes: sanitizeCategoryAttributes(values.category, values.attributes),
    currentReferencePrice: buildReferencePriceFromValues(values, validRef),
  };
}

/**
 * フォーム値から重複チェック用の対象データを構築する純粋関数
 */
export function buildDuplicateCheckTargetFromForm(values: BottleFormValues): {
  name: string;
  category: SakeCategory;
  volumeMl: number | null;
  vintageYear: number | null;
} {
  const sanitizedAttrs = sanitizeCategoryAttributes(
    values.category,
    values.attributes
  ) as { vintageYear?: number };
  const vintageYear =
    hasVintageYearCategory(values.category) && typeof sanitizedAttrs.vintageYear === 'number'
      ? sanitizedAttrs.vintageYear
      : null;

  return {
    name: values.name.trim(),
    category: values.category,
    volumeMl: parseOptionalNumber(values.volumeMl),
    vintageYear,
  };
}

/**
 * 出典 URL 入力値を検証する純粋関数（validation.ts の isValidHttpUrl と基準統一）
 */
export function validateSourceUrlInput(
  rawUrl: string
): { valid: true; url: string } | { valid: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed) || !isValidHttpUrl(trimmed)) {
    return {
      valid: false,
      error: '出典URLは有効な http:// または https:// の URL を入力してください',
    };
  }
  if (trimmed.length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
    return {
      valid: false,
      error: `出典URLは ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内で入力してください`,
    };
  }
  return { valid: true, url: trimmed };
}

export interface BottleSubmissionContext {
  initialBottle?: BottleRecord | null;
  photoIds: string[];
  primaryPhotoId: string | null;
  userEditedFields: ReadonlySet<string>;
  nowIso?: string;
}

export type BottleSubmissionValidationResult =
  | { ok: true; payload: CreateBottleInput | BottleRecord }
  | { ok: false; error: string };

function validateOptionalDate(raw: string, label: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isValidCalendarDate(trimmed)) {
    return `${label}に実在する有効な日付（YYYY-MM-DD）を入力してください`;
  }
  return null;
}

function validateFormTextLengths(values: BottleFormValues): string | null {
  const checks: Array<{ label: string; value: string; max: number }> = [
    { label: 'お酒の名前（銘柄名）', value: values.name.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.name },
    { label: '感想・メモ', value: values.tastingNote.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.tastingNote },
    { label: '購入場所・店舗', value: values.purchasePlace.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.generalText },
    { label: '相場の補足メモ', value: values.referencePriceNote.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.generalText },
    { label: '解説（ひとことで）', value: values.summary.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.descriptionSection },
    { label: '解説（味わい）', value: values.tasteProfile.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.descriptionSection },
    { label: '解説（背景）', value: values.background.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.descriptionSection },
    { label: '解説（飲み方）', value: values.servingSuggestion.trim(), max: BOTTLE_TEXT_MAX_LENGTHS.descriptionSection },
  ];
  for (const check of checks) {
    if (check.value.length > check.max) {
      return `${check.label}は ${check.max} 文字以内で入力してください`;
    }
  }
  for (const def of getCategoryAttributeDefs(values.category)) {
    if (def.inputType === 'number') continue;
    const rawAttr = values.attributes[def.key];
    if (typeof rawAttr === 'string' && rawAttr.trim().length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
      return `${def.label}は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内で入力してください`;
    }
  }
  for (const src of values.sources) {
    if (src.url.trim().length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
      return `出典URLは ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内で入力してください`;
    }
    if (typeof src.title === 'string' && src.title.trim().length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
      return `出典タイトルは ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内で入力してください`;
    }
  }
  return null;
}

/**
 * フォーム入力値を検証・正規化し、登録／更新用の DTO を構築する純粋関数
 */
export function validateAndBuildBottleSubmission(
  values: BottleFormValues,
  context: BottleSubmissionContext
): BottleSubmissionValidationResult {
  // 1. 名前・文字数チェック
  const trimmedName = values.name.trim();
  if (!trimmedName) {
    return { ok: false, error: 'お酒の名前（銘柄名）を入力してください' };
  }
  const textLenError = validateFormTextLengths(values);
  if (textLenError) {
    return { ok: false, error: textLenError };
  }

  // 2. 日付チェック
  if (values.purchaseDate) {
    const err = validateOptionalDate(values.purchaseDate, '購入日');
    if (err) return { ok: false, error: err };
  }
  if (values.fetchedDate) {
    const err = validateOptionalDate(values.fetchedDate, '相場目安の取得日');
    if (err) return { ok: false, error: err };
  }
  if (values.status !== 'unopened') {
    if (values.openedDate) {
      const err = validateOptionalDate(values.openedDate, '開封日');
      if (err) return { ok: false, error: err };
    }
    if (values.status === 'finished' && values.finishedDate) {
      const err = validateOptionalDate(values.finishedDate, '飲み切り日');
      if (err) return { ok: false, error: err };
    }
    if (values.status === 'disposed' && values.disposedDate) {
      const err = validateOptionalDate(values.disposedDate, '手放した日');
      if (err) return { ok: false, error: err };
    }
  }

  // 3. 数値チェック
  const trimmedVolume = values.volumeMl.trim();
  const numVolume = trimmedVolume ? Number(trimmedVolume) : null;
  if (numVolume !== null && (!Number.isFinite(numVolume) || numVolume <= 0)) {
    return { ok: false, error: '容量は正の数値を入力してください' };
  }

  const trimmedAbv = values.abv.trim();
  const numAbv = trimmedAbv ? Number(trimmedAbv) : null;
  if (numAbv !== null && (!Number.isFinite(numAbv) || numAbv < 0 || numAbv > 100)) {
    return { ok: false, error: '度数は0から100の間の数値を入力してください' };
  }

  const trimmedPrice = values.purchasePriceYen.trim();
  const numPrice = trimmedPrice ? Number(trimmedPrice) : null;
  if (numPrice !== null && (!Number.isFinite(numPrice) || numPrice < 0)) {
    return { ok: false, error: '購入価格は0以上の数値を入力してください' };
  }

  const trimmedRefPrice = values.estimatedPriceYen.trim();
  const numRefPrice = trimmedRefPrice ? Number(trimmedRefPrice) : null;
  if (numRefPrice !== null && (!Number.isFinite(numRefPrice) || numRefPrice < 0)) {
    return { ok: false, error: '相場目安の推定価格は0以上の数値を入力してください' };
  }

  // 4. 状態別の日付正規化
  let finalOpenedDate: string | null = null;
  let finalFinishedDate: string | null = null;
  let finalDisposedDate: string | null = null;

  if (values.status === 'opened') {
    finalOpenedDate = values.openedDate.trim() || null;
  } else if (values.status === 'finished') {
    finalOpenedDate = values.openedDate.trim() || null;
    finalFinishedDate = values.finishedDate.trim() || null;
  } else if (values.status === 'disposed') {
    finalOpenedDate = values.openedDate.trim() || null;
    finalDisposedDate = values.disposedDate.trim() || null;
  }

  // 5. 属性検証・整理（数値属性は整数のみ許可）
  for (const def of getCategoryAttributeDefs(values.category)) {
    if (def.inputType !== 'number') continue;
    const rawAttr = values.attributes[def.key];
    if (rawAttr === undefined || rawAttr === null) continue;
    const rawStr = typeof rawAttr === 'string' ? rawAttr.trim() : String(rawAttr);
    if (rawStr === '') continue;
    const numAttr = typeof rawAttr === 'number' ? rawAttr : Number(rawStr);
    if (!Number.isInteger(numAttr)) {
      return { ok: false, error: `${def.label}は整数で入力してください` };
    }
  }
  const cleanAttributes = sanitizeCategoryAttributes(values.category, values.attributes);

  // 6. 解説・出典・相場目安
  const finalDescription = buildDescriptionFromValues(values);
  const finalReferencePrice = buildReferencePriceFromValues(values, numRefPrice);
  const cleanSources = values.sources.filter((s) => s.url.trim().length > 0);
  const purchaseInfo = {
    purchaseDate: values.purchaseDate.trim() || null,
    purchasePlace: values.purchasePlace.trim(),
    purchasePriceYen: numPrice,
  };
  const editedFieldList = Array.from(context.userEditedFields);

  if (context.initialBottle) {
    const updatedBottle: BottleRecord = {
      ...context.initialBottle,
      name: trimmedName,
      category: values.category,
      status: values.status,
      volumeMl: numVolume,
      abv: numAbv,
      openedDate: finalOpenedDate,
      finishedDate: finalFinishedDate,
      disposedDate: finalDisposedDate,
      categoryAttributes: cleanAttributes,
      purchaseInfo,
      tastingNote: values.tastingNote.trim(),
      wantToBuyAgain: values.wantToBuyAgain,
      description: finalDescription,
      sources: cleanSources,
      referencePrice: finalReferencePrice,
      photoIds: [...context.photoIds],
      primaryPhotoId: context.primaryPhotoId,
      userEditedFields: editedFieldList,
      updatedAt: context.nowIso ?? new Date().toISOString(),
    } as BottleRecord;

    return { ok: true, payload: updatedBottle };
  }

  const createInput = {
    name: trimmedName,
    category: values.category,
    status: values.status,
    volumeMl: numVolume,
    abv: numAbv,
    openedDate: finalOpenedDate,
    finishedDate: finalFinishedDate,
    disposedDate: finalDisposedDate,
    categoryAttributes: cleanAttributes,
    purchaseInfo,
    tastingNote: values.tastingNote.trim(),
    wantToBuyAgain: values.wantToBuyAgain,
    description: finalDescription,
    sources: cleanSources,
    referencePrice: finalReferencePrice,
    photoIds: [...context.photoIds],
    primaryPhotoId: context.primaryPhotoId,
    userEditedFields: editedFieldList,
  } as CreateBottleInput;

  return { ok: true, payload: createInput };
}

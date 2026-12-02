import {
  BottleRecord,
  BottleStatus,
  CategoryAttributesMap,
  DescriptionSource,
  ReferencePriceInfo,
  SakeCategory,
  SakeDescription,
} from '../types/sake';
import {
  createNewBottle,
  getTodayDateString,
  transitionBottleStatus,
} from './bottleUtils';
import { hasVintageYearCategory } from './categories';
import { filterBottles } from './searchAndFilter';
import {
  compareBottles,
  generateGroupKey,
  getEffectivePurchaseDate,
} from './sortAndGroup';
import { generateUuid } from './uuid';
import { isValidCalendarDate } from './validation';

export type CountAdjustmentRemovalMode = 'finished' | 'disposed' | 'delete';

export const DEFAULT_REMOVAL_MODE: CountAdjustmentRemovalMode = 'finished';
export const MIN_TOTAL_COUNT = 0;
export const BASE_MAX_TOTAL_COUNT = 99;
export const MAX_ADD_PER_ADJUSTMENT = 20;

export interface CountAdjustmentDeltas {
  /** 既存・開封済みから削減（飲み切り / 手放した / 削除）する本数 */
  removeOpenedCount: number;
  /** 既存・未開封から削減（飲み切り / 手放した / 削除）する本数 */
  removeUnopenedCount: number;
  /** 既存・開封済みを未開封へ戻す本数 (opened -> unopened) */
  revertToUnopenedCount: number;
  /** 既存・未開封を開封済みへ変更する本数 (unopened -> opened) */
  openExistingCount: number;
  /** 新規ボトルを開封済みとして追加する本数 */
  addOpenedCount: number;
  /** 新規ボトルを未開封として追加する本数 */
  addUnopenedCount: number;
}

export interface CountAdjustmentTargetOverrides {
  removeOpenedIds?: string[];
  removeUnopenedIds?: string[];
  openExistingIds?: string[];
  revertToUnopenedIds?: string[];
}

export interface CountAdjustmentRequest {
  groupKey: string;
  targetTotal: number;
  targetOpened: number;
  removalMode?: CountAdjustmentRemovalMode;
  /** 開封増（既存開封・新規開封追加）時の開封日。undefined は当日、null は未設定 */
  openedDate?: string | null;
  /** removalMode が finished / disposed のときの日付。undefined は当日、null は未設定 */
  removalDate?: string | null;
  /** UI 側でユーザーが差し替えた対象個体 ID（省略時は既定ルールで自動選定） */
  targetOverrides?: CountAdjustmentTargetOverrides;
  /** 楽観的同時実行チェック用の期待現在値（省略時はチェックなし） */
  expectedCurrentTotal?: number;
  expectedCurrentOpened?: number;
}

export interface CountAdjustmentSelectionPreview {
  deltas: CountAdjustmentDeltas;
  removeOpenedIds: string[];
  removeUnopenedIds: string[];
  openExistingIds: string[];
  revertToUnopenedIds: string[];
  /** 各操作について候補内個体差があるか（UI の自動展開判定用） */
  hasDifferences: {
    removeOpened: boolean;
    removeUnopened: boolean;
    openExisting: boolean;
    revertToUnopened: boolean;
  };
  /** 未開封に戻される対象のうち、openedDate !== null の本数（クリア警告表示用） */
  revertedWithOpenedDateCount: number;
  /** 論理削除対象のうち、購入情報・メモ・また買いたい印を持つ本数（削除警告強化用） */
  deletedWithIndividualInfoCount: number;
}

export interface AdditionTemplate<C extends SakeCategory = SakeCategory> {
  name: string;
  category: C;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: CategoryAttributesMap[C];
  description: SakeDescription | null;
  sources: DescriptionSource[];
  referencePrice: ReferencePriceInfo | null;
  sourcePrimaryPhotoId: string | null;
}

export interface BottleCountAdjustmentPlan {
  groupKey: string;
  deltas: CountAdjustmentDeltas;
  removalMode: CountAdjustmentRemovalMode;
  addedBottles: BottleRecord[];
  photosToClone: Array<{
    sourcePhotoId: string;
    newPhotoId: string;
    bottleId: string;
  }>;
  updatedBottles: BottleRecord[];
  deletedBottles: BottleRecord[];
  deletedBottleIds: string[];
  /** 変更後の残存在庫本数 */
  resultingTotal: number;
  /** 変更後の残存開封済み本数 */
  resultingOpened: number;
}

function isInStockBottle(bottle: BottleRecord): boolean {
  return !bottle.deleted && (bottle.status === 'unopened' || bottle.status === 'opened');
}

function isRemovalMode(value: unknown): value is CountAdjustmentRemovalMode {
  return value === 'finished' || value === 'disposed' || value === 'delete';
}

/**
 * 指定グループキーに属する現在の在庫（未削除かつ未開封/開封済み）ボトルを compareBottles 順で抽出する
 */
export function getInStockBottlesForGroup(
  allBottles: readonly BottleRecord[],
  groupKey: string
): BottleRecord[] {
  return allBottles
    .filter((b) => isInStockBottle(b) && generateGroupKey(b) === groupKey)
    .sort(compareBottles);
}

/**
 * 指定グループキーに属する未削除の履歴（飲み切り／手放した）件数を集計する
 */
export function getHistoryCountsForGroup(
  allBottles: readonly BottleRecord[],
  groupKey: string
): { finished: number; disposed: number } {
  let finished = 0;
  let disposed = 0;

  for (const bottle of allBottles) {
    if (bottle.deleted || generateGroupKey(bottle) !== groupKey) {
      continue;
    }
    if (bottle.status === 'finished') {
      finished++;
    } else if (bottle.status === 'disposed') {
      disposed++;
    }
  }

  return { finished, disposed };
}

/**
 * 現在の所持本数に対して調整可能な最大本数を返す
 * 99本を通常上限としつつ、既存データが100本以上の場合でも現在値を壊さず減らせるよう保護する
 */
export function getMaxAllowedTotalCount(currentTotal: number): number {
  const safeCurrent = Number.isInteger(currentTotal) && currentTotal >= 0 ? currentTotal : 0;
  return Math.min(
    Math.max(BASE_MAX_TOTAL_COUNT, safeCurrent),
    safeCurrent + MAX_ADD_PER_ADJUSTMENT
  );
}

/**
 * 現在値 (currentUnopened, currentOpened) から目標値 (targetTotal, targetOpened) への
 * 最小差分（6要素の非負整数デルタ）を閉じた式で算出する
 */
export function computeCountAdjustmentDeltas(
  currentUnopened: number,
  currentOpened: number,
  targetTotal: number,
  targetOpened: number
): CountAdjustmentDeltas {
  if (!Number.isInteger(currentUnopened) || currentUnopened < 0) {
    throw new Error(`現在の未開封本数が不正です: ${String(currentUnopened)}`);
  }
  if (!Number.isInteger(currentOpened) || currentOpened < 0) {
    throw new Error(`現在の開封済み本数が不正です: ${String(currentOpened)}`);
  }
  if (!Number.isInteger(targetTotal) || targetTotal < MIN_TOTAL_COUNT) {
    throw new Error(`目標の所持本数が不正です: ${String(targetTotal)}`);
  }
  if (!Number.isInteger(targetOpened) || targetOpened < 0 || targetOpened > targetTotal) {
    throw new Error(
      `目標の開封済み本数は 0〜所持本数(${targetTotal}) の範囲である必要があります: ${String(targetOpened)}`
    );
  }

  const currentTotal = currentUnopened + currentOpened;
  const maxAllowed = getMaxAllowedTotalCount(currentTotal);
  if (targetTotal > maxAllowed) {
    throw new Error(
      `1回の調整で設定できる所持本数の上限(${maxAllowed}本)を超えています: ${targetTotal}`
    );
  }

  const totalDecrease = Math.max(0, currentTotal - targetTotal);
  const totalIncrease = Math.max(0, targetTotal - currentTotal);
  const openedDecrease = Math.max(0, currentOpened - targetOpened);
  const openedIncrease = Math.max(0, targetOpened - currentOpened);

  const removeOpenedCount = Math.min(totalDecrease, openedDecrease);
  const removeUnopenedCount = Math.max(0, totalDecrease - removeOpenedCount);
  const revertToUnopenedCount = Math.max(0, openedDecrease - removeOpenedCount);
  const openExistingCount = Math.min(currentUnopened - removeUnopenedCount, openedIncrease);
  const addOpenedCount = Math.max(0, openedIncrease - openExistingCount);
  const addUnopenedCount = Math.max(0, totalIncrease - addOpenedCount);

  return {
    removeOpenedCount,
    removeUnopenedCount,
    revertToUnopenedCount,
    openExistingCount,
    addOpenedCount,
    addUnopenedCount,
  };
}

/**
 * 削除時の個別情報保護スコア（値が小さいほど優先的に削除候補となる）
 */
export function calculateIndividualInfoScore(bottle: BottleRecord): number {
  let score = 0;
  if (bottle.tastingNote.trim().length > 0) score += 4;
  if (bottle.purchaseInfo.purchasePriceYen !== null) score += 2;
  if (bottle.purchaseInfo.purchaseDate !== null && bottle.purchaseInfo.purchaseDate.trim().length > 0) {
    score += 2;
  }
  if (bottle.wantToBuyAgain) score += 2;
  if (bottle.purchaseInfo.purchasePlace.trim().length > 0) score += 1;
  if (bottle.openedDate !== null && bottle.openedDate.trim().length > 0) score += 1;
  if (bottle.photoIds.length > 0) score += 1;
  return score;
}

function hasAnyDeletionWarningInfo(bottle: BottleRecord): boolean {
  return (
    bottle.tastingNote.trim().length > 0 ||
    bottle.purchaseInfo.purchasePriceYen !== null ||
    (bottle.purchaseInfo.purchaseDate !== null &&
      bottle.purchaseInfo.purchaseDate.trim().length > 0) ||
    bottle.purchaseInfo.purchasePlace.trim().length > 0 ||
    bottle.wantToBuyAgain
  );
}

/**
 * 候補ボトル群の中に個体差（購入情報・メモ・また買いたい・写真枚数・任意で開封日）があるか判定する
 */
export function hasBottleIndividualDifferences(
  candidates: readonly BottleRecord[],
  includeOpenedDate: boolean = false
): boolean {
  if (candidates.length <= 1) {
    return false;
  }

  const first = candidates[0]!;
  for (let i = 1; i < candidates.length; i++) {
    const cur = candidates[i]!;
    if (
      cur.purchaseInfo.purchaseDate !== first.purchaseInfo.purchaseDate ||
      cur.purchaseInfo.purchasePriceYen !== first.purchaseInfo.purchasePriceYen ||
      cur.purchaseInfo.purchasePlace !== first.purchaseInfo.purchasePlace ||
      cur.tastingNote !== first.tastingNote ||
      cur.wantToBuyAgain !== first.wantToBuyAgain ||
      cur.photoIds.length !== first.photoIds.length ||
      (includeOpenedDate && cur.openedDate !== first.openedDate)
    ) {
      return true;
    }
  }

  return false;
}

function compareForDeleteRemoval(a: BottleRecord, b: BottleRecord): number {
  const scoreDiff = calculateIndividualInfoScore(a) - calculateIndividualInfoScore(b);
  if (scoreDiff !== 0) return scoreDiff;

  // 新しい登録順 (LIFO)
  if (a.createdAt !== b.createdAt) {
    return b.createdAt.localeCompare(a.createdAt);
  }
  const dateA = getEffectivePurchaseDate(a);
  const dateB = getEffectivePurchaseDate(b);
  if (dateA !== dateB) {
    return dateB.localeCompare(dateA);
  }
  return b.id.localeCompare(a.id);
}

function compareOpenedForConsumption(a: BottleRecord, b: BottleRecord): number {
  const dateA = a.openedDate;
  const dateB = b.openedDate;
  if (dateA !== dateB) {
    if (dateA === null) return 1; // null は後ろ
    if (dateB === null) return -1;
    return dateA.localeCompare(dateB); // 古い開封日順 (FIFO)
  }

  const purchaseA = getEffectivePurchaseDate(a);
  const purchaseB = getEffectivePurchaseDate(b);
  if (purchaseA !== purchaseB) {
    return purchaseA.localeCompare(purchaseB);
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt.localeCompare(b.createdAt);
  }
  return a.id.localeCompare(b.id);
}

function compareUnopenedFifo(a: BottleRecord, b: BottleRecord): number {
  const purchaseA = getEffectivePurchaseDate(a);
  const purchaseB = getEffectivePurchaseDate(b);
  if (purchaseA !== purchaseB) {
    return purchaseA.localeCompare(purchaseB);
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt.localeCompare(b.createdAt);
  }
  return a.id.localeCompare(b.id);
}

function compareOpenedForRevert(a: BottleRecord, b: BottleRecord): number {
  const aHasDate = a.openedDate !== null;
  const bHasDate = b.openedDate !== null;
  if (aHasDate !== bHasDate) {
    return aHasDate ? 1 : -1; // openedDate === null を最優先
  }

  if (a.openedDate && b.openedDate && a.openedDate !== b.openedDate) {
    // 開封日が新しい順（直近の誤開封を戻しやすい順）
    return b.openedDate.localeCompare(a.openedDate);
  }
  if (a.createdAt !== b.createdAt) {
    return b.createdAt.localeCompare(a.createdAt);
  }
  return b.id.localeCompare(a.id);
}

function validateOverrideIds(
  ids: readonly string[],
  expectedCount: number,
  poolMap: ReadonlyMap<string, BottleRecord>,
  excludedIds: ReadonlySet<string>,
  label: string
): string[] {
  if (ids.length !== expectedCount) {
    throw new Error(
      `${label}の対象本数が一致しません（必要: ${expectedCount}本, 指定: ${ids.length}本）。`
    );
  }

  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(`${label}に重複したボトルIDが含まれています: ${id}`);
    }
    if (!poolMap.has(id)) {
      throw new Error(`${label}に対象外のボトルIDが含まれています: ${id}`);
    }
    if (excludedIds.has(id)) {
      throw new Error(`${label}と別操作で同じボトルIDが重複指定されています: ${id}`);
    }
    seen.add(id);
    resolved.push(id);
  }
  return resolved;
}

function resolvePoolPair(
  pool: readonly BottleRecord[],
  primaryCount: number,
  secondaryCount: number,
  primaryComparator: (a: BottleRecord, b: BottleRecord) => number,
  secondaryComparator: (a: BottleRecord, b: BottleRecord) => number,
  primaryOverrideIds: readonly string[] | undefined,
  secondaryOverrideIds: readonly string[] | undefined,
  primaryLabel: string,
  secondaryLabel: string
): {
  primaryIds: string[];
  secondaryIds: string[];
  secondaryAvailablePool: BottleRecord[];
} {
  const poolMap = new Map<string, BottleRecord>(pool.map((b) => [b.id, b]));
  const emptyExcluded = new Set<string>();

  if (primaryOverrideIds !== undefined && secondaryOverrideIds !== undefined) {
    const primaryIds = validateOverrideIds(
      primaryOverrideIds,
      primaryCount,
      poolMap,
      emptyExcluded,
      primaryLabel
    );
    const primarySet = new Set(primaryIds);
    const secondaryIds = validateOverrideIds(
      secondaryOverrideIds,
      secondaryCount,
      poolMap,
      primarySet,
      secondaryLabel
    );
    const secondaryAvailablePool = pool.filter((b) => !primarySet.has(b.id));
    return { primaryIds, secondaryIds, secondaryAvailablePool };
  }

  if (primaryOverrideIds !== undefined) {
    const primaryIds = validateOverrideIds(
      primaryOverrideIds,
      primaryCount,
      poolMap,
      emptyExcluded,
      primaryLabel
    );
    const primarySet = new Set(primaryIds);
    const secondaryAvailablePool = pool.filter((b) => !primarySet.has(b.id));
    const secondaryIds = [...secondaryAvailablePool]
      .sort(secondaryComparator)
      .slice(0, secondaryCount)
      .map((b) => b.id);
    return { primaryIds, secondaryIds, secondaryAvailablePool };
  }

  if (secondaryOverrideIds !== undefined) {
    const secondaryIds = validateOverrideIds(
      secondaryOverrideIds,
      secondaryCount,
      poolMap,
      emptyExcluded,
      secondaryLabel
    );
    const secondarySet = new Set(secondaryIds);
    const primaryIds = pool
      .filter((b) => !secondarySet.has(b.id))
      .sort(primaryComparator)
      .slice(0, primaryCount)
      .map((b) => b.id);
    const primarySet = new Set(primaryIds);
    const secondaryAvailablePool = pool.filter((b) => !primarySet.has(b.id));
    return { primaryIds, secondaryIds, secondaryAvailablePool };
  }

  const primaryIds = [...pool]
    .sort(primaryComparator)
    .slice(0, primaryCount)
    .map((b) => b.id);
  const primarySet = new Set(primaryIds);
  const secondaryAvailablePool = pool.filter((b) => !primarySet.has(b.id));
  const secondaryIds = [...secondaryAvailablePool]
    .sort(secondaryComparator)
    .slice(0, secondaryCount)
    .map((b) => b.id);

  return { primaryIds, secondaryIds, secondaryAvailablePool };
}

/**
 * 既存グループボトル群と調整リクエストから対象個体 ID と確認プレビュー情報を解決する
 */
export function resolveCountAdjustmentTargets(
  groupBottles: readonly BottleRecord[],
  request: Pick<
    CountAdjustmentRequest,
    'targetTotal' | 'targetOpened' | 'removalMode' | 'targetOverrides'
  >
): CountAdjustmentSelectionPreview {
  const removalMode = request.removalMode ?? DEFAULT_REMOVAL_MODE;
  if (!isRemovalMode(removalMode)) {
    throw new Error(`不正な減少時処理モードです: ${String(removalMode)}`);
  }

  const unopenedPool = groupBottles.filter((b) => b.status === 'unopened');
  const openedPool = groupBottles.filter((b) => b.status === 'opened');

  const deltas = computeCountAdjustmentDeltas(
    unopenedPool.length,
    openedPool.length,
    request.targetTotal,
    request.targetOpened
  );

  const openedComparator =
    removalMode === 'delete' ? compareForDeleteRemoval : compareOpenedForConsumption;
  const unopenedComparator =
    removalMode === 'delete' ? compareForDeleteRemoval : compareUnopenedFifo;

  const {
    primaryIds: removeOpenedIds,
    secondaryIds: revertToUnopenedIds,
    secondaryAvailablePool: revertAvailablePool,
  } = resolvePoolPair(
    openedPool,
    deltas.removeOpenedCount,
    deltas.revertToUnopenedCount,
    openedComparator,
    compareOpenedForRevert,
    request.targetOverrides?.removeOpenedIds,
    request.targetOverrides?.revertToUnopenedIds,
    '開封済み削減対象',
    '未開封へ戻す対象'
  );

  const {
    primaryIds: removeUnopenedIds,
    secondaryIds: openExistingIds,
    secondaryAvailablePool: openAvailablePool,
  } = resolvePoolPair(
    unopenedPool,
    deltas.removeUnopenedCount,
    deltas.openExistingCount,
    unopenedComparator,
    compareUnopenedFifo,
    request.targetOverrides?.removeUnopenedIds,
    request.targetOverrides?.openExistingIds,
    '未開封削減対象',
    '開封済みへ変更する対象'
  );

  const bottleMap = new Map<string, BottleRecord>(groupBottles.map((b) => [b.id, b]));
  let revertedWithOpenedDateCount = 0;
  for (const id of revertToUnopenedIds) {
    const b = bottleMap.get(id);
    if (b && b.openedDate !== null) {
      revertedWithOpenedDateCount++;
    }
  }

  let deletedWithIndividualInfoCount = 0;
  if (removalMode === 'delete') {
    for (const id of [...removeOpenedIds, ...removeUnopenedIds]) {
      const b = bottleMap.get(id);
      if (b && hasAnyDeletionWarningInfo(b)) {
        deletedWithIndividualInfoCount++;
      }
    }
  }

  return {
    deltas,
    removeOpenedIds,
    removeUnopenedIds,
    openExistingIds,
    revertToUnopenedIds,
    hasDifferences: {
      removeOpened:
        deltas.removeOpenedCount > 0 &&
        deltas.removeOpenedCount < openedPool.length &&
        hasBottleIndividualDifferences(openedPool, true),
      removeUnopened:
        deltas.removeUnopenedCount > 0 &&
        deltas.removeUnopenedCount < unopenedPool.length &&
        hasBottleIndividualDifferences(unopenedPool, false),
      openExisting:
        deltas.openExistingCount > 0 &&
        deltas.openExistingCount < openAvailablePool.length &&
        hasBottleIndividualDifferences(openAvailablePool, false),
      revertToUnopened:
        deltas.revertToUnopenedCount > 0 &&
        deltas.revertToUnopenedCount < revertAvailablePool.length &&
        hasBottleIndividualDifferences(revertAvailablePool, true),
    },
    revertedWithOpenedDateCount,
    deletedWithIndividualInfoCount,
  };
}

/**
 * 既存グループボトル群から新規追加用の銘柄共通テンプレートと代表写真 1枚の ID を抽出する
 */
export function buildAdditionTemplateFromGroup(
  groupBottles: readonly BottleRecord[]
): AdditionTemplate {
  if (groupBottles.length === 0) {
    throw new Error('追加テンプレートを生成する基準ボトルがありません。');
  }

  const sorted = [...groupBottles].sort(compareBottles);
  const primary = sorted[0]!;

  // 種類別追加属性は primary を基準に、欠けている任意項目のみグループ内から補完（vintageYear は primary 固定）
  const mergedAttrs: Record<string, unknown> = {
    ...(primary.categoryAttributes as Record<string, unknown>),
  };
  for (let i = 1; i < sorted.length; i++) {
    const otherAttrs = sorted[i]!.categoryAttributes as Record<string, unknown>;
    for (const [key, val] of Object.entries(otherAttrs)) {
      if (key === 'vintageYear' && hasVintageYearCategory(primary.category)) {
        continue;
      }
      const existingVal = mergedAttrs[key];
      if (
        (existingVal === undefined || existingVal === null || existingVal === '') &&
        val !== undefined &&
        val !== null &&
        val !== ''
      ) {
        mergedAttrs[key] = val;
      }
    }
  }

  const abv = primary.abv ?? sorted.find((b) => b.abv !== null)?.abv ?? null;

  const descSource =
    primary.description ?? sorted.find((b) => b.description !== null)?.description ?? null;
  const description: SakeDescription | null = descSource ? { ...descSource } : null;

  const rawSources =
    primary.sources.length > 0
      ? primary.sources
      : sorted.find((b) => b.sources.length > 0)?.sources ?? [];
  const sources: DescriptionSource[] = rawSources.map((s) => ({ ...s }));

  const refSource =
    primary.referencePrice ??
    sorted.find((b) => b.referencePrice !== null)?.referencePrice ??
    null;
  const referencePrice: ReferencePriceInfo | null = refSource ? { ...refSource } : null;

  let sourcePrimaryPhotoId: string | null =
    primary.primaryPhotoId ?? primary.photoIds[0] ?? null;
  if (!sourcePrimaryPhotoId) {
    for (const b of sorted) {
      const candidate = b.primaryPhotoId ?? b.photoIds[0] ?? null;
      if (candidate) {
        sourcePrimaryPhotoId = candidate;
        break;
      }
    }
  }

  return {
    name: primary.name,
    category: primary.category,
    abv,
    volumeMl: primary.volumeMl,
    categoryAttributes: mergedAttrs as CategoryAttributesMap[typeof primary.category],
    description,
    sources,
    referencePrice,
    sourcePrimaryPhotoId,
  };
}

/**
 * 本数直接調整の確定計画（追加・更新・論理削除・写真クローン指示）を構築する純粋関数
 */
export function buildBottleCountAdjustmentPlan(
  groupBottles: readonly BottleRecord[],
  request: CountAdjustmentRequest,
  options: { nowIso?: string } = {}
): BottleCountAdjustmentPlan {
  if (groupBottles.length === 0) {
    throw new Error('調整対象の在庫ボトルが見つかりません。');
  }

  for (const bottle of groupBottles) {
    if (!isInStockBottle(bottle)) {
      throw new Error(`在庫以外のボトルが含まれています: ${bottle.id}`);
    }
    if (generateGroupKey(bottle) !== request.groupKey) {
      throw new Error(`異なる銘柄のボトルが含まれています: ${bottle.id}`);
    }
  }

  const sortedGroupBottles = [...groupBottles].sort(compareBottles);
  const currentTotal = sortedGroupBottles.length;
  const currentOpened = sortedGroupBottles.filter((b) => b.status === 'opened').length;

  if (
    request.expectedCurrentTotal !== undefined &&
    request.expectedCurrentTotal !== currentTotal
  ) {
    throw new Error(
      `在庫本数が変更されています（表示時: ${request.expectedCurrentTotal}本, 最新: ${currentTotal}本）。もう一度開き直してください。`
    );
  }
  if (
    request.expectedCurrentOpened !== undefined &&
    request.expectedCurrentOpened !== currentOpened
  ) {
    throw new Error(
      `開封済み本数が変更されています（表示時: ${request.expectedCurrentOpened}本, 最新: ${currentOpened}本）。もう一度開き直してください。`
    );
  }

  const removalMode = request.removalMode ?? DEFAULT_REMOVAL_MODE;
  if (!isRemovalMode(removalMode)) {
    throw new Error(`不正な減少時処理モードです: ${String(removalMode)}`);
  }

  if (typeof request.openedDate === 'string' && !isValidCalendarDate(request.openedDate)) {
    throw new Error(`不正な開封日が指定されました: ${request.openedDate}`);
  }
  if (typeof request.removalDate === 'string' && !isValidCalendarDate(request.removalDate)) {
    throw new Error(`不正な日付が指定されました: ${request.removalDate}`);
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const selection = resolveCountAdjustmentTargets(sortedGroupBottles, {
    targetTotal: request.targetTotal,
    targetOpened: request.targetOpened,
    removalMode,
    targetOverrides: request.targetOverrides,
  });

  const bottleMap = new Map<string, BottleRecord>(sortedGroupBottles.map((b) => [b.id, b]));
  const updatedBottles: BottleRecord[] = [];
  const deletedBottles: BottleRecord[] = [];
  const deletedBottleIds: string[] = [];

  for (const id of [...selection.removeOpenedIds, ...selection.removeUnopenedIds]) {
    const target = bottleMap.get(id)!;
    if (removalMode === 'delete') {
      deletedBottles.push({
        ...target,
        deleted: true,
        updatedAt: nowIso,
        photoIds: [],
        primaryPhotoId: null,
      });
      deletedBottleIds.push(target.id);
    } else {
      updatedBottles.push(
        transitionBottleStatus(target, removalMode, {
          dateOverride: request.removalDate,
          nowIso,
        })
      );
    }
  }

  for (const id of selection.openExistingIds) {
    const target = bottleMap.get(id)!;
    updatedBottles.push(
      transitionBottleStatus(target, 'opened', {
        dateOverride: request.openedDate,
        nowIso,
      })
    );
  }

  for (const id of selection.revertToUnopenedIds) {
    const target = bottleMap.get(id)!;
    updatedBottles.push(transitionBottleStatus(target, 'unopened', { nowIso }));
  }

  const addedBottles: BottleRecord[] = [];
  const photosToClone: Array<{
    sourcePhotoId: string;
    newPhotoId: string;
    bottleId: string;
  }> = [];

  const totalToAdd = selection.deltas.addOpenedCount + selection.deltas.addUnopenedCount;
  if (totalToAdd > 0) {
    const template = buildAdditionTemplateFromGroup(sortedGroupBottles);
    const resolvedOpenedDate =
      request.openedDate !== undefined ? request.openedDate : getTodayDateString();

    const createAddedBottle = (status: 'opened' | 'unopened'): void => {
      const bottleId = generateUuid();
      const photoIds: string[] = [];
      let primaryPhotoId: string | null = null;

      if (template.sourcePrimaryPhotoId) {
        const newPhotoId = generateUuid();
        photoIds.push(newPhotoId);
        primaryPhotoId = newPhotoId;
        photosToClone.push({
          sourcePhotoId: template.sourcePrimaryPhotoId,
          newPhotoId,
          bottleId,
        });
      }

      const added = createNewBottle(
        {
          name: template.name,
          category: template.category,
          status,
          abv: template.abv,
          volumeMl: template.volumeMl,
          categoryAttributes: { ...template.categoryAttributes },
          openedDate: status === 'opened' ? resolvedOpenedDate : null,
          finishedDate: null,
          disposedDate: null,
          purchaseInfo: {
            purchaseDate: null,
            purchasePlace: '',
            purchasePriceYen: null,
          },
          tastingNote: '',
          wantToBuyAgain: false,
          description: template.description ? { ...template.description } : null,
          sources: template.sources.map((s) => ({ ...s })),
          referencePrice: template.referencePrice ? { ...template.referencePrice } : null,
          photoIds,
          primaryPhotoId,
          userEditedFields: [],
        },
        { id: bottleId, nowIso }
      );
      addedBottles.push(added);
    };

    for (let i = 0; i < selection.deltas.addOpenedCount; i++) {
      createAddedBottle('opened');
    }
    for (let i = 0; i < selection.deltas.addUnopenedCount; i++) {
      createAddedBottle('unopened');
    }
  }

  return {
    groupKey: request.groupKey,
    deltas: selection.deltas,
    removalMode,
    addedBottles,
    photosToClone,
    updatedBottles,
    deletedBottles,
    deletedBottleIds,
    resultingTotal: request.targetTotal,
    resultingOpened: request.targetOpened,
  };
}

export interface PostCountAdjustmentViewInput {
  groupKey: string;
  inventoryBottles: readonly BottleRecord[];
  filter: {
    query: string;
    category: SakeCategory | 'all';
    status: BottleStatus | 'all';
  };
  result: {
    plan: Pick<BottleCountAdjustmentPlan, 'deletedBottleIds'>;
    remainingInStockCount: number;
    remainingOpenedCount: number;
    updatedBottleMap: Record<string, BottleRecord>;
  };
  selectedGroupKeyForSheet: string | null;
  selectedBottleIdForDetail: string | null;
}

export interface PostCountAdjustmentViewResolution {
  notice: string;
  keepSheetOpen: boolean;
  keepDetailOpen: boolean;
  /** 完了通知の表示先 ('detail' | 'sheet' | 'inventory') */
  noticeTarget: 'detail' | 'sheet' | 'inventory';
}

/**
 * 本数調整確定後のシート／詳細モーダル継続可否と完了通知の表示先を判定する純粋関数
 */
export function resolvePostCountAdjustmentView(
  input: PostCountAdjustmentViewInput
): PostCountAdjustmentViewResolution {
  const {
    groupKey,
    inventoryBottles,
    filter,
    result,
    selectedGroupKeyForSheet,
    selectedBottleIdForDetail,
  } = input;

  const notice = `在庫を調整しました（現在 ${result.remainingInStockCount}本・うち開封済み ${result.remainingOpenedCount}本）`;

  // 調整後の再描画で GroupDetailSheet が実際に表示され続けるか（実在庫2本以上かつ現在フィルタに1本以上残るか）を判定
  const deletedIdSet = new Set(result.plan.deletedBottleIds);
  const nextGroupInStockBottles = [
    ...inventoryBottles.filter(
      (b) =>
        generateGroupKey(b) === groupKey &&
        !deletedIdSet.has(b.id) &&
        result.updatedBottleMap[b.id] === undefined
    ),
    ...Object.values(result.updatedBottleMap).filter(
      (b) => !b.deleted && (b.status === 'unopened' || b.status === 'opened')
    ),
  ];
  const nextFilteredGroupBottles = filterBottles(nextGroupInStockBottles, {
    query: filter.query,
    category: filter.category,
    status: filter.status,
  });
  const willSheetRemainVisible =
    selectedGroupKeyForSheet === groupKey &&
    result.remainingInStockCount >= 2 &&
    nextFilteredGroupBottles.length > 0;

  if (selectedBottleIdForDetail !== null) {
    const isDeleted = deletedIdSet.has(selectedBottleIdForDetail);
    const updatedRecord = result.updatedBottleMap[selectedBottleIdForDetail];
    const movedOutOfStock =
      updatedRecord !== undefined &&
      (updatedRecord.status === 'finished' || updatedRecord.status === 'disposed');

    if (!isDeleted && !movedOutOfStock) {
      return {
        notice,
        keepDetailOpen: true,
        keepSheetOpen: willSheetRemainVisible,
        noticeTarget: 'detail',
      };
    }

    return {
      notice,
      keepDetailOpen: false,
      keepSheetOpen: willSheetRemainVisible,
      noticeTarget: willSheetRemainVisible ? 'sheet' : 'inventory',
    };
  }

  return {
    notice,
    keepDetailOpen: false,
    keepSheetOpen: willSheetRemainVisible,
    noticeTarget: willSheetRemainVisible ? 'sheet' : 'inventory',
  };
}

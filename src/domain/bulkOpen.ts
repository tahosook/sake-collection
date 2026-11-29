import { BottleRecord } from '../types/sake';
import { BottleGroup, compareBottles } from './sortAndGroup';
import { transitionBottleStatus } from './bottleUtils';
import { isValidCalendarDate } from './validation';

/**
 * 一括開封時の日付入力検証結果
 */
export interface BulkOpenDateValidationResult {
  valid: boolean;
  /** 正規化済み日付（YYYY-MM-DD または null）。valid === false のときは null */
  normalizedDate: string | null;
  error?: string;
}

/**
 * 一括開封処理の変換結果
 */
export interface BulkOpenResult {
  /** 実際に unopened -> opened へ遷移したボトルレコード一覧 */
  updatedBottles: BottleRecord[];
  /** 未存在 ID・既開封・飲み切り・手放した・削除済みとしてスキップした ID 一覧 */
  skippedIds: string[];
}

/**
 * グループ単位の選択状況サマリー
 */
export interface GroupSelectionSummary {
  totalCount: number;
  unopenedCount: number;
  selectedCount: number;
  isSelectable: boolean;
  isAllUnopenedSelected: boolean;
}

/**
 * ボトルがまとめて開封（unopened -> opened）の対象にできるか判定する純粋関数
 */
export function isBottleBulkOpenEligible(bottle: BottleRecord): boolean {
  return !bottle.deleted && bottle.status === 'unopened';
}

/**
 * 一括開封の日付入力文字列を検証・正規化する純粋関数
 * 空文字 / null / undefined は「開封日未設定（null）」として有効とみなす
 */
export function validateBulkOpenedDate(
  rawInput: string | null | undefined
): BulkOpenDateValidationResult {
  if (rawInput === null || rawInput === undefined) {
    return { valid: true, normalizedDate: null };
  }

  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return { valid: true, normalizedDate: null };
  }

  if (!isValidCalendarDate(trimmed)) {
    return {
      valid: false,
      normalizedDate: null,
      error: '有効な日付（YYYY-MM-DD）を入力してください。',
    };
  }

  return {
    valid: true,
    normalizedDate: trimmed,
  };
}

/**
 * 選択済み ID 集合から、存在しない・削除済み・未開封以外の ID を除外した新しい Set を返す
 */
export function sanitizeSelectedBottleIds(
  selectedIds: ReadonlySet<string>,
  bottles: readonly BottleRecord[]
): Set<string> {
  const eligibleIdSet = new Set<string>();
  for (const bottle of bottles) {
    if (isBottleBulkOpenEligible(bottle)) {
      eligibleIdSet.add(bottle.id);
    }
  }

  const sanitized = new Set<string>();
  for (const id of selectedIds) {
    if (eligibleIdSet.has(id)) {
      sanitized.add(id);
    }
  }
  return sanitized;
}

/**
 * グループ内の未開封本数・選択本数・選択可否を計算する純粋関数
 */
export function getGroupSelectionSummary(
  group: BottleGroup,
  selectedIds: ReadonlySet<string>
): GroupSelectionSummary {
  let unopenedCount = 0;
  let selectedCount = 0;

  for (const bottle of group.bottles) {
    if (isBottleBulkOpenEligible(bottle)) {
      unopenedCount++;
      if (selectedIds.has(bottle.id)) {
        selectedCount++;
      }
    }
  }

  return {
    totalCount: group.bottles.length,
    unopenedCount,
    selectedCount,
    isSelectable: unopenedCount > 0,
    isAllUnopenedSelected: unopenedCount > 0 && selectedCount === unopenedCount,
  };
}

/**
 * 単一ボトルの選択状態をトグルした新しい Set を返す（対象外ボトルは無視）
 */
export function toggleBottleSelection(
  selectedIds: ReadonlySet<string>,
  bottle: BottleRecord
): Set<string> {
  const next = new Set(selectedIds);
  if (!isBottleBulkOpenEligible(bottle)) {
    return next;
  }

  if (next.has(bottle.id)) {
    next.delete(bottle.id);
  } else {
    next.add(bottle.id);
  }
  return next;
}

/**
 * グループ内の未開封ボトルをすべて選択またはすべて解除した新しい Set を返す
 */
export function toggleGroupUnopenedSelection(
  selectedIds: ReadonlySet<string>,
  group: BottleGroup
): Set<string> {
  const next = new Set(selectedIds);
  const eligibleBottles = group.bottles.filter(isBottleBulkOpenEligible);
  if (eligibleBottles.length === 0) {
    return next;
  }

  const allSelected = eligibleBottles.every((b) => next.has(b.id));
  if (allSelected) {
    for (const b of eligibleBottles) {
      next.delete(b.id);
    }
  } else {
    for (const b of eligibleBottles) {
      next.add(b.id);
    }
  }
  return next;
}

/**
 * 表示中のボトル一覧から対象となる未開封ボトルすべてを選択に追加した新しい Set を返す
 */
export function selectAllEligibleBottles(
  selectedIds: ReadonlySet<string>,
  visibleBottles: readonly BottleRecord[]
): Set<string> {
  const next = new Set(selectedIds);
  for (const bottle of visibleBottles) {
    if (isBottleBulkOpenEligible(bottle)) {
      next.add(bottle.id);
    }
  }
  return next;
}

/**
 * 確認モーダル表示用に、選択中の対象ボトルを既存一覧順（compareBottles）で抽出する
 */
export function resolveSelectedBottlesForPreview(
  bottles: readonly BottleRecord[],
  selectedIds: ReadonlySet<string>
): BottleRecord[] {
  return bottles
    .filter((b) => selectedIds.has(b.id) && isBottleBulkOpenEligible(b))
    .sort(compareBottles);
}

/**
 * 指定 ID 群の対象ボトル（未開封かつ未削除のみ）を開封済み（opened）へ状態遷移する純粋関数
 *
 * - 不正な日付文字列が渡された場合は例外を送出する。
 * - 重複 ID は先着順で 1 回のみ処理する。
 * - 対象外（既開封・飲み切り・手放した・削除済み・未存在 ID）は skippedIds に記録し、元レコードを変更しない。
 */
export function prepareBulkOpenBottles(
  bottles: readonly BottleRecord[],
  targetIds: Iterable<string>,
  options: {
    openedDate?: string | null;
    nowIso?: string;
  } = {}
): BulkOpenResult {
  if (typeof options.openedDate === 'string' && !isValidCalendarDate(options.openedDate)) {
    throw new Error(`不正な開封日が指定されました: ${options.openedDate}`);
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const bottleMap = new Map<string, BottleRecord>(bottles.map((b) => [b.id, b]));
  const seenIds = new Set<string>();

  const updatedBottles: BottleRecord[] = [];
  const skippedIds: string[] = [];

  for (const id of targetIds) {
    if (seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);

    const target = bottleMap.get(id);
    if (!target || !isBottleBulkOpenEligible(target)) {
      skippedIds.push(id);
      continue;
    }

    const transitioned = transitionBottleStatus(target, 'opened', {
      dateOverride: options.openedDate,
      nowIso,
    });
    updatedBottles.push(transitioned);
  }

  return {
    updatedBottles,
    skippedIds,
  };
}

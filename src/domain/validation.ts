import {
  BackupData,
  BottleRecord,
  PhotoRecord,
  PhotoSyncMeta,
  SakeCategory,
  BottleStatus,
  SAKE_CATEGORIES,
  BOTTLE_STATUSES,
  REFERENCE_PRICE_BASES,
} from '../types/sake';
import { isAllowedCategoryAttributeKey, isNumberCategoryAttribute } from './categories';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const HASH_HEX_REGEX = /^[0-9a-f]{64}$/i;

/** ボトルの自由記述フィールド文字数上限（GAS セル上限 49,000 未満に収めるクライアント防御） */
export const BOTTLE_TEXT_MAX_LENGTHS = {
  name: 200,
  descriptionSection: 5000,
  tastingNote: 5000,
  generalText: 1000,
} as const;

/**
 * ISO 8601 UTC 日時文字列（YYYY-MM-DDTHH:mm:ss(.sss)Z）が実在する日時か判定する
 */
export function isValidIsoUtc(val: unknown): val is string {
  if (typeof val !== 'string' || !ISO_DATE_REGEX.test(val)) {
    return false;
  }
  const ms = Date.parse(val);
  if (!Number.isFinite(ms)) {
    return false;
  }
  const d = new Date(ms);
  const year = Number(val.slice(0, 4));
  const month = Number(val.slice(5, 7));
  const day = Number(val.slice(8, 10));
  const hour = Number(val.slice(11, 13));
  const minute = Number(val.slice(14, 16));
  const second = Number(val.slice(17, 19));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() + 1 === month &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second
  );
}

/**
 * 出典 URL が http または https の有効な URL であるか判定する
 */
export function isValidHttpUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  try {
    const parsedUrl = new URL(rawUrl);
    return (
      (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') &&
      parsedUrl.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/**
 * YYYY-MM-DD 形式の日付文字列が暦日として実在するか判定する
 * うるう年や各月の日数（2月29日/30日、4月31日等）の不正を検出
 */
export function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_REGEX.test(dateStr)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  if (!yearStr || !monthStr || !dayStr) {
    return false;
  }
  const y = Number(yearStr);
  const m = Number(monthStr);
  const d = Number(dayStr);

  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) {
    return false;
  }

  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

/**
 * 単一ボトルのオブジェクトを厳密にスキーマ検証する
 */
export function validateBottleRecord(raw: unknown, indexHint?: number | string): ValidationResult<BottleRecord> {
  const prefix = indexHint !== undefined ? `[ボトル #${indexHint}] ` : '';

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { success: false, error: `${prefix}ボトルデータがオブジェクトではありません。` };
  }

  const b = raw as Record<string, unknown>;

  // 必須 ID (UUID)
  if (typeof b['id'] !== 'string' || !UUID_REGEX.test(b['id'])) {
    return { success: false, error: `${prefix}ID が不正です（UUID形式である必要があります: ${String(b['id'])}）。` };
  }

  // 名前 (必須・非空・上限200字)
  if (typeof b['name'] !== 'string' || b['name'].trim().length === 0) {
    return { success: false, error: `${prefix}名前は空にできません (id: ${b['id']})。` };
  }
  if (b['name'].length > BOTTLE_TEXT_MAX_LENGTHS.name) {
    return {
      success: false,
      error: `${prefix}名前は ${BOTTLE_TEXT_MAX_LENGTHS.name} 文字以内で入力してください (id: ${b['id']})。`,
    };
  }

  // 種類 (固定12種)
  if (typeof b['category'] !== 'string' || !SAKE_CATEGORIES.includes(b['category'] as SakeCategory)) {
    return {
      success: false,
      error: `${prefix}未知の種類です: '${String(b['category'])}' (許可: ${SAKE_CATEGORIES.join(', ')})。`,
    };
  }
  const category = b['category'] as SakeCategory;

  // 状態 (固定4種)
  if (typeof b['status'] !== 'string' || !BOTTLE_STATUSES.includes(b['status'] as BottleStatus)) {
    return {
      success: false,
      error: `${prefix}未知の状態です: '${String(b['status'])}' (許可: ${BOTTLE_STATUSES.join(', ')})。`,
    };
  }
  const status = b['status'] as BottleStatus;

  // 日時 (ISO 8601 UTC)
  if (!isValidIsoUtc(b['createdAt'])) {
    return { success: false, error: `${prefix}createdAt が有効な ISO 8601 UTC 日時ではありません: ${String(b['createdAt'])}` };
  }
  if (!isValidIsoUtc(b['updatedAt'])) {
    return { success: false, error: `${prefix}updatedAt が有効な ISO 8601 UTC 日時ではありません: ${String(b['updatedAt'])}` };
  }
  if (typeof b['deleted'] !== 'boolean') {
    return { success: false, error: `${prefix}deleted フラグが真偽値ではありません。` };
  }

  // 状態と日付の整合性制約
  const openedDate = b['openedDate'];
  const finishedDate = b['finishedDate'];
  const disposedDate = b['disposedDate'];

  if (openedDate !== null && (typeof openedDate !== 'string' || !isValidCalendarDate(openedDate))) {
    return { success: false, error: `${prefix}openedDate は実在する有効な日付 (YYYY-MM-DD) または null である必要があります: ${String(openedDate)}` };
  }
  if (finishedDate !== null && (typeof finishedDate !== 'string' || !isValidCalendarDate(finishedDate))) {
    return { success: false, error: `${prefix}finishedDate は実在する有効な日付 (YYYY-MM-DD) または null である必要があります: ${String(finishedDate)}` };
  }
  if (disposedDate !== null && (typeof disposedDate !== 'string' || !isValidCalendarDate(disposedDate))) {
    return { success: false, error: `${prefix}disposedDate は実在する有効な日付 (YYYY-MM-DD) または null である必要があります: ${String(disposedDate)}` };
  }

  if (status === 'unopened') {
    if (openedDate !== null || finishedDate !== null || disposedDate !== null) {
      return { success: false, error: `${prefix}未開封ボトルの開封日・飲み切り日・手放した日はすべて null である必要があります。` };
    }
  } else if (status === 'opened') {
    if (finishedDate !== null || disposedDate !== null) {
      return { success: false, error: `${prefix}開封済みボトルの飲み切り日・手放した日は null である必要があります。` };
    }
  } else if (status === 'finished') {
    if (disposedDate !== null) {
      return { success: false, error: `${prefix}飲み切りボトルの手放した日は null である必要があります。` };
    }
  } else if (status === 'disposed') {
    if (finishedDate !== null) {
      return { success: false, error: `${prefix}手放したボトルの飲み切り日は null である必要があります。` };
    }
  }

  // 度数・容量 (数値または null)
  if (
    b['abv'] !== null &&
    (typeof b['abv'] !== 'number' || !Number.isFinite(b['abv']) || b['abv'] < 0 || b['abv'] > 100)
  ) {
    return { success: false, error: `${prefix}度数 (abv) は 0〜100 の数値または null である必要があります。` };
  }
  if (
    b['volumeMl'] !== null &&
    (typeof b['volumeMl'] !== 'number' || !Number.isFinite(b['volumeMl']) || b['volumeMl'] <= 0)
  ) {
    return { success: false, error: `${prefix}容量 (volumeMl) は正の数値または null である必要があります。` };
  }

  // 種類別属性 (categoryAttributes)
  if (typeof b['categoryAttributes'] !== 'object' || b['categoryAttributes'] === null || Array.isArray(b['categoryAttributes'])) {
    return { success: false, error: `${prefix}categoryAttributes がオブジェクトではありません。` };
  }
  const attrsObj = b['categoryAttributes'] as Record<string, unknown>;
  const actualKeys = Object.keys(attrsObj);
  for (const k of actualKeys) {
    if (!isAllowedCategoryAttributeKey(category, k)) {
      return {
        success: false,
        error: `${prefix}種類 '${category}' に許可されていない属性キー '${k}' が含まれています。`,
      };
    }
    const attrVal = attrsObj[k];
    if (isNumberCategoryAttribute(category, k)) {
      if (
        attrVal !== undefined &&
        attrVal !== null &&
        (typeof attrVal !== 'number' || !Number.isInteger(attrVal))
      ) {
        return {
          success: false,
          error: `${prefix}種類 '${category}' の属性 '${k}' は整数または null である必要があります。`,
        };
      }
    } else if (attrVal !== undefined && attrVal !== null) {
      if (typeof attrVal !== 'string') {
        return {
          success: false,
          error: `${prefix}種類 '${category}' の属性 '${k}' は文字列または null である必要があります。`,
        };
      }
      if (attrVal.length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
        return {
          success: false,
          error: `${prefix}種類 '${category}' の属性 '${k}' は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内である必要があります。`,
        };
      }
    }
  }

  // 購入情報 (purchaseInfo)
  if (typeof b['purchaseInfo'] !== 'object' || b['purchaseInfo'] === null || Array.isArray(b['purchaseInfo'])) {
    return { success: false, error: `${prefix}purchaseInfo がオブジェクトではありません。` };
  }
  const pInfo = b['purchaseInfo'] as Record<string, unknown>;
  if (pInfo['purchaseDate'] !== null && (typeof pInfo['purchaseDate'] !== 'string' || !isValidCalendarDate(pInfo['purchaseDate']))) {
    return { success: false, error: `${prefix}購入日 (purchaseDate) は実在する有効な日付 (YYYY-MM-DD) または null である必要があります: ${String(pInfo['purchaseDate'])}` };
  }
  if (typeof pInfo['purchasePlace'] !== 'string') {
    return { success: false, error: `${prefix}購入場所 (purchasePlace) は文字列である必要があります。` };
  }
  if (pInfo['purchasePlace'].length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
    return {
      success: false,
      error: `${prefix}購入場所 (purchasePlace) は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内である必要があります。`,
    };
  }
  if (
    pInfo['purchasePriceYen'] !== null &&
    (typeof pInfo['purchasePriceYen'] !== 'number' ||
      !Number.isFinite(pInfo['purchasePriceYen']) ||
      pInfo['purchasePriceYen'] < 0)
  ) {
    return { success: false, error: `${prefix}購入価格 (purchasePriceYen) は 0 以上の数値または null である必要があります。` };
  }

  // 相場目安 (referencePrice - 購入価格と構造上完全分離)
  if (b['referencePrice'] !== null) {
    if (typeof b['referencePrice'] !== 'object' || b['referencePrice'] === null || Array.isArray(b['referencePrice'])) {
      return { success: false, error: `${prefix}referencePrice はオブジェクトまたは null である必要があります。` };
    }
    const rPrice = b['referencePrice'] as Record<string, unknown>;
    if (
      rPrice['estimatedPriceYen'] !== null &&
      (typeof rPrice['estimatedPriceYen'] !== 'number' ||
        !Number.isFinite(rPrice['estimatedPriceYen']) ||
        rPrice['estimatedPriceYen'] < 0)
    ) {
      return { success: false, error: `${prefix}相場目安推定値 (estimatedPriceYen) は正の数値または null である必要があります。` };
    }
    if (rPrice['fetchedDate'] !== null && (typeof rPrice['fetchedDate'] !== 'string' || !isValidCalendarDate(rPrice['fetchedDate']))) {
      return { success: false, error: `${prefix}相場目安取得日 (fetchedDate) は実在する有効な日付 (YYYY-MM-DD) または null である必要があります: ${String(rPrice['fetchedDate'])}` };
    }
    if (rPrice['estimationBasis'] !== undefined) {
      if (
        typeof rPrice['estimationBasis'] !== 'string' ||
        !(REFERENCE_PRICE_BASES as readonly string[]).includes(rPrice['estimationBasis'])
      ) {
        return {
          success: false,
          error: `${prefix}相場目安の根拠区分 (estimationBasis) が不正です: ${String(rPrice['estimationBasis'])}`,
        };
      }
      if (rPrice['estimatedPriceYen'] === null) {
        return {
          success: false,
          error: `${prefix}相場目安推定値が null の場合、推定根拠区分 (estimationBasis) は指定できません。`,
        };
      }
    }
    if (rPrice['note'] !== undefined && typeof rPrice['note'] !== 'string') {
      return {
        success: false,
        error: `${prefix}相場目安の補足 (note) は文字列である必要があります。`,
      };
    }
    if (
      typeof rPrice['note'] === 'string' &&
      rPrice['note'].length > BOTTLE_TEXT_MAX_LENGTHS.generalText
    ) {
      return {
        success: false,
        error: `${prefix}相場目安の補足 (note) は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内である必要があります。`,
      };
    }
  }

  // 写真参照 (photoIds, primaryPhotoId)
  if (!Array.isArray(b['photoIds'])) {
    return { success: false, error: `${prefix}photoIds は配列である必要があります。` };
  }
  for (const pid of b['photoIds']) {
    if (typeof pid !== 'string' || !UUID_REGEX.test(pid)) {
      return { success: false, error: `${prefix}photoIds に不正な UUID が含まれています: ${String(pid)}` };
    }
  }
  if (b['primaryPhotoId'] !== null) {
    if (typeof b['primaryPhotoId'] !== 'string' || !UUID_REGEX.test(b['primaryPhotoId'])) {
      return { success: false, error: `${prefix}primaryPhotoId が不正な UUID です: ${String(b['primaryPhotoId'])}` };
    }
    if (!b['photoIds'].includes(b['primaryPhotoId'])) {
      return { success: false, error: `${prefix}primaryPhotoId は photoIds に含まれる必要があります。` };
    }
  }

  // 感想・印・ユーザー編集フィールド
  if (typeof b['tastingNote'] !== 'string') {
    return { success: false, error: `${prefix}tastingNote は文字列である必要があります。` };
  }
  if (b['tastingNote'].length > BOTTLE_TEXT_MAX_LENGTHS.tastingNote) {
    return {
      success: false,
      error: `${prefix}tastingNote は ${BOTTLE_TEXT_MAX_LENGTHS.tastingNote} 文字以内である必要があります。`,
    };
  }
  if (typeof b['wantToBuyAgain'] !== 'boolean') {
    return { success: false, error: `${prefix}wantToBuyAgain は真偽値である必要があります。` };
  }
  if (!Array.isArray(b['userEditedFields'])) {
    return { success: false, error: `${prefix}userEditedFields は配列である必要があります。` };
  }
  for (const field of b['userEditedFields']) {
    if (typeof field !== 'string') {
      return { success: false, error: `${prefix}userEditedFields の各要素は文字列である必要があります。` };
    }
    if (field.length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
      return {
        success: false,
        error: `${prefix}userEditedFields の各要素は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内である必要があります。`,
      };
    }
  }

  // 解説・出典 (description, sources)
  if (b['description'] !== null) {
    if (typeof b['description'] !== 'object' || b['description'] === null || Array.isArray(b['description'])) {
      return { success: false, error: `${prefix}解説 (description) はオブジェクトまたは null である必要があります。` };
    }
    const desc = b['description'] as Record<string, unknown>;
    if (
      typeof desc['summary'] !== 'string' ||
      typeof desc['tasteProfile'] !== 'string' ||
      typeof desc['background'] !== 'string' ||
      typeof desc['servingSuggestion'] !== 'string'
    ) {
      return { success: false, error: `${prefix}解説 (description) の 4部構成フィールド (summary, tasteProfile, background, servingSuggestion) は文字列である必要があります。` };
    }
    for (const descKey of ['summary', 'tasteProfile', 'background', 'servingSuggestion'] as const) {
      if ((desc[descKey] as string).length > BOTTLE_TEXT_MAX_LENGTHS.descriptionSection) {
        return {
          success: false,
          error: `${prefix}解説 (description.${descKey}) は ${BOTTLE_TEXT_MAX_LENGTHS.descriptionSection} 文字以内である必要があります。`,
        };
      }
    }
  }

  if (!Array.isArray(b['sources'])) {
    return { success: false, error: `${prefix}sources は配列である必要があります。` };
  }
  for (let i = 0; i < (b['sources'] as unknown[]).length; i++) {
    const src = (b['sources'] as unknown[])[i];
    if (typeof src !== 'object' || src === null || Array.isArray(src)) {
      return { success: false, error: `${prefix}sources[${i}] はオブジェクトである必要があります。` };
    }
    const s = src as Record<string, unknown>;
    if (!isValidHttpUrl(s['url'])) {
      return { success: false, error: `${prefix}出典URL (sources[${i}].url) は http または https の有効なURL文字列である必要があります: ${String(s['url'])}` };
    }
    if ((s['url'] as string).length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
      return {
        success: false,
        error: `${prefix}出典URL (sources[${i}].url) は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内である必要があります。`,
      };
    }
    if (s['title'] !== undefined && typeof s['title'] !== 'string') {
      return { success: false, error: `${prefix}出典タイトル (sources[${i}].title) は文字列である必要があります。` };
    }
    if (typeof s['title'] === 'string' && s['title'].length > BOTTLE_TEXT_MAX_LENGTHS.generalText) {
      return {
        success: false,
        error: `${prefix}出典タイトル (sources[${i}].title) は ${BOTTLE_TEXT_MAX_LENGTHS.generalText} 文字以内である必要があります。`,
      };
    }
  }

  return { success: true, data: raw as BottleRecord };
}

/**
 * 単一写真同期メタデータ（dataUrl を除く 11 項目）を厳密にスキーマ検証する
 */
export function validatePhotoSyncMeta(
  raw: unknown,
  indexHint?: number | string
): ValidationResult<PhotoSyncMeta> {
  const prefix = indexHint !== undefined ? `[写真 #${indexHint}] ` : '';

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { success: false, error: `${prefix}写真データがオブジェクトではありません。` };
  }

  const p = raw as Record<string, unknown>;

  if (typeof p['id'] !== 'string' || !UUID_REGEX.test(p['id'])) {
    return { success: false, error: `${prefix}写真ID が不正です（UUID形式である必要があります）。` };
  }
  if (typeof p['bottleId'] !== 'string' || !UUID_REGEX.test(p['bottleId'])) {
    return { success: false, error: `${prefix}写真の bottleId が不正です（UUID形式である必要があります）。` };
  }
  const mimeType = p['mimeType'];
  if (mimeType !== 'image/jpeg' && mimeType !== 'image/webp') {
    return { success: false, error: `${prefix}写真の mimeType は 'image/jpeg' または 'image/webp' である必要があります。` };
  }
  if (typeof p['contentHash'] !== 'string' || !HASH_HEX_REGEX.test(p['contentHash'])) {
    return { success: false, error: `${prefix}写真の contentHash は64桁の16進数文字列 (SHA-256) である必要があります。` };
  }
  const width = p['width'];
  if (typeof width !== 'number' || !Number.isInteger(width) || width <= 0) {
    return { success: false, error: `${prefix}写真の width は正の整数である必要があります: ${String(width)}` };
  }
  const height = p['height'];
  if (typeof height !== 'number' || !Number.isInteger(height) || height <= 0) {
    return { success: false, error: `${prefix}写真の height は正の整数である必要があります: ${String(height)}` };
  }
  const byteSize = p['byteSize'];
  if (typeof byteSize !== 'number' || !Number.isInteger(byteSize) || byteSize <= 0) {
    return { success: false, error: `${prefix}写真の byteSize は正の整数である必要があります: ${String(byteSize)}` };
  }
  const driveFileId = p['driveFileId'];
  if (driveFileId !== null && (typeof driveFileId !== 'string' || driveFileId.trim() === '')) {
    return { success: false, error: `${prefix}写真の driveFileId は非空の文字列または null である必要があります: ${String(driveFileId)}` };
  }
  if (!isValidIsoUtc(p['createdAt'])) {
    return { success: false, error: `${prefix}写真の createdAt が有効な ISO 8601 UTC 日時ではありません。` };
  }
  if (!isValidIsoUtc(p['updatedAt'])) {
    return { success: false, error: `${prefix}写真の updatedAt が有効な ISO 8601 UTC 日時ではありません。` };
  }
  if (typeof p['deleted'] !== 'boolean') {
    return { success: false, error: `${prefix}写真の deleted が真偽値ではありません。` };
  }

  return {
    success: true,
    data: {
      id: p['id'],
      bottleId: p['bottleId'],
      mimeType,
      width,
      height,
      byteSize,
      contentHash: p['contentHash'],
      driveFileId,
      createdAt: p['createdAt'],
      updatedAt: p['updatedAt'],
      deleted: p['deleted'],
    },
  };
}

/**
 * 単一写真レコードを厳密にスキーマ検証する
 */
export function validatePhotoRecord(raw: unknown, indexHint?: number | string): ValidationResult<PhotoRecord> {
  const metaResult = validatePhotoSyncMeta(raw, indexHint);
  if (!metaResult.success) {
    return metaResult;
  }

  const prefix = indexHint !== undefined ? `[写真 #${indexHint}] ` : '';
  const p = raw as Record<string, unknown>;
  const mimeType = metaResult.data.mimeType;
  if (typeof p['dataUrl'] !== 'string' || !p['dataUrl'].startsWith(`data:${mimeType};base64,`)) {
    return { success: false, error: `${prefix}写真の dataUrl は 'data:${mimeType};base64,' で始まる必要があります。` };
  }

  return { success: true, data: raw as PhotoRecord };
}

/**
 * Phase 1 同期応答のボトル配列と写真メタデータ配列の相互参照整合・ID一意性を fail-closed で検証する
 */
export function validateSyncMetadataPhotoIntegrity(
  bottles: readonly BottleRecord[],
  photoMetas: readonly PhotoSyncMeta[]
): ValidationResult<void> {
  // 1. ID 重複禁止（bottle.id / bottle.photoIds 内重複 / photoMeta.id）
  const bottleMap = new Map<string, BottleRecord>();
  for (const bottle of bottles) {
    if (bottleMap.has(bottle.id)) {
      return { success: false, error: `重複するボトル ID が含まれています: ${bottle.id}` };
    }
    const seenPhotoIds = new Set<string>();
    for (const pid of bottle.photoIds) {
      if (seenPhotoIds.has(pid)) {
        return {
          success: false,
          error: `ボトル ${bottle.id} の photoIds に重複する写真 ID (${pid}) が含まれています。`,
        };
      }
      seenPhotoIds.add(pid);
    }
    bottleMap.set(bottle.id, bottle);
  }

  const photoMetaMap = new Map<string, PhotoSyncMeta>();
  for (const meta of photoMetas) {
    if (photoMetaMap.has(meta.id)) {
      return { success: false, error: `重複する写真メタ ID が含まれています: ${meta.id}` };
    }
    photoMetaMap.set(meta.id, meta);
  }

  // 2. 方向 1（photoMeta -> bottle）
  for (const meta of photoMetas) {
    const parent = bottleMap.get(meta.bottleId);
    if (!meta.deleted) {
      if (!parent) {
        return {
          success: false,
          error: `有効な写真メタ ${meta.id} の親ボトル ${meta.bottleId} が存在しません。`,
        };
      }
      if (parent.deleted) {
        return {
          success: false,
          error: `削除済みボトル ${parent.id} に有効な写真メタ ${meta.id} が紐付いています。`,
        };
      }
      if (!parent.photoIds.includes(meta.id)) {
        return {
          success: false,
          error: `親ボトル ${parent.id} の photoIds に有効な写真メタ ${meta.id} が含まれていません。`,
        };
      }
    } else if (parent && !parent.deleted && parent.photoIds.includes(meta.id)) {
      return {
        success: false,
        error: `有効なボトル ${parent.id} の photoIds が削除済み写真メタ ${meta.id} を参照しています。`,
      };
    }
  }

  // 3. 方向 2（bottle.photoIds -> photoMeta）
  for (const bottle of bottles) {
    for (const pid of bottle.photoIds) {
      const meta = photoMetaMap.get(pid);
      if (!bottle.deleted) {
        if (!meta) {
          return {
            success: false,
            error: `有効なボトル ${bottle.id} の photoId ${pid} に対応する写真メタデータが存在しません。`,
          };
        }
        if (meta.bottleId !== bottle.id) {
          return {
            success: false,
            error: `有効なボトル ${bottle.id} の photoIds に含まれる写真 ${pid} の bottleId (${meta.bottleId}) が一致しません。`,
          };
        }
        if (meta.deleted) {
          return {
            success: false,
            error: `有効なボトル ${bottle.id} の photoIds に削除済み写真メタ ${pid} が含まれています。`,
          };
        }
      } else if (meta && meta.bottleId !== bottle.id) {
        return {
          success: false,
          error: `削除済みボトル ${bottle.id} の photoIds に含まれる写真 ${pid} の bottleId (${meta.bottleId}) が一致しません。`,
        };
      }
    }
  }

  return { success: true, data: undefined };
}

/**
 * バックアップ JSON を厳密に2段階検証する純粋関数
 *
 * 要件:
 * 1. JSON 構文解析：パース失敗時は「バックアップファイルのJSON形式が正しくありません。」
 * 2. スキーマ・整合性検証：schemaVersion === 1, bottles / photos 配列、全レコードの型と制約、双方向参照整合性
 * 3. 検証失敗時は部分取り込みを一切行わずエラーを返す（アトミックな拒否）
 */
export function validateBackupData(input: unknown): ValidationResult<BackupData> {
  // 1. JSON 構文解析 (文字列で渡された場合)
  let parsed: unknown = input;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { success: false, error: 'バックアップファイルのJSON形式が正しくありません。ファイルを確認してください。' };
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { success: false, error: 'バックアップファイルのデータ構造が不正です（ルートがオブジェクトではありません）。' };
  }

  const root = parsed as Record<string, unknown>;

  // schemaVersion
  if (root['schemaVersion'] !== 1) {
    return { success: false, error: `未対応のスキーマバージョンです: ${String(root['schemaVersion'])}（バージョン 1 のみ対応）。` };
  }

  // exportedAt
  if (!isValidIsoUtc(root['exportedAt'])) {
    return { success: false, error: '出力日時 (exportedAt) が有効な ISO 8601 UTC 形式ではありません。' };
  }

  const exportedAt = root['exportedAt'];

  // 配列の存在確認
  if (!Array.isArray(root['bottles'])) {
    return { success: false, error: 'bottles 配列が存在しません。' };
  }
  if (!Array.isArray(root['photos'])) {
    return { success: false, error: 'photos 配列が存在しません。' };
  }

  // ボトル全件検証
  const validatedBottles: BottleRecord[] = [];
  const bottleIdMap = new Map<string, BottleRecord>();

  for (let i = 0; i < root['bottles'].length; i++) {
    const bRes = validateBottleRecord(root['bottles'][i], i + 1);
    if (!bRes.success) {
      return bRes;
    }
    if (bottleIdMap.has(bRes.data.id)) {
      return { success: false, error: `重複するボトル ID が見つかりました: ${bRes.data.id}` };
    }
    bottleIdMap.set(bRes.data.id, bRes.data);
    validatedBottles.push(bRes.data);
  }

  // 写真全件検証
  const validatedPhotos: PhotoRecord[] = [];
  const photoMap = new Map<string, PhotoRecord>();

  for (let i = 0; i < root['photos'].length; i++) {
    const pRes = validatePhotoRecord(root['photos'][i], i + 1);
    if (!pRes.success) {
      return pRes;
    }
    if (photoMap.has(pRes.data.id)) {
      return { success: false, error: `重複する写真 ID が見つかりました: ${pRes.data.id}` };
    }
    photoMap.set(pRes.data.id, pRes.data);

    // 写真の親ボトル参照整合性 (写真 -> ボトル)
    const parentBottle = bottleIdMap.get(pRes.data.bottleId);
    if (!parentBottle) {
      return {
        success: false,
        error: `写真 ${pRes.data.id} の親ボトル ${pRes.data.bottleId} がバックアップ内に存在しません。`,
      };
    }
    if (!parentBottle.photoIds.includes(pRes.data.id)) {
      return {
        success: false,
        error: `親ボトル ${pRes.data.bottleId} の photoIds に写真 ${pRes.data.id} が含まれていません。`,
      };
    }

    validatedPhotos.push(pRes.data);
  }

  // ボトル側から写真への参照整合性 (ボトル -> 写真)
  for (const bottle of validatedBottles) {
    for (const pid of bottle.photoIds) {
      const photo = photoMap.get(pid);
      if (!photo) {
        return {
          success: false,
          error: `ボトル ${bottle.id} の photoId ${pid} に対応する写真レコードが存在しません。`,
        };
      }
      if (photo.bottleId !== bottle.id) {
        return {
          success: false,
          error: `ボトル ${bottle.id} の photoIds に含まれる写真 ${pid} の持ち主（bottleId: ${photo.bottleId}）が一致しません。`,
        };
      }
    }
  }

  return {
    success: true,
    data: {
      schemaVersion: 1,
      exportedAt,
      bottles: validatedBottles,
      photos: validatedPhotos,
    },
  };
}

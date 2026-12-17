import { BottleRecord, PhotoRecord } from '../types/sake';
import { groupBottlesForDisplay, isInStockBottle } from './sortAndGroup';
import { generateUuid } from './uuid';
import { computeSha256 } from './sha256';

export const MAX_PHOTO_COUNT = 10;
const MAX_IMAGE_DIMENSION = 1600;
const JPEG_QUALITY = 0.82;

/**
 * 0〜1000 の正規化座標系による切り抜き範囲 (左上原点: (0, 0), 右下: (1000, 1000))
 */
export interface NormalizedCropBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

/**
 * 元画像上の実ピクセル切り抜き矩形
 */
export interface CropPixelRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * 元画像の寸法と 0..1000 の正規化 cropBox から実ピクセルの切り抜き矩形を計算する純粋関数
 */
export function calculateCropPixelRect(
  origW: number,
  origH: number,
  cropBox: NormalizedCropBox
): CropPixelRect {
  const safeW = Math.max(1, Math.round(origW));
  const safeH = Math.max(1, Math.round(origH));

  // 0..1000 の範囲に収める
  const clampedXmin = Math.max(0, Math.min(1000, cropBox.xmin));
  const clampedYmin = Math.max(0, Math.min(1000, cropBox.ymin));
  const clampedXmax = Math.max(clampedXmin, Math.min(1000, cropBox.xmax));
  const clampedYmax = Math.max(clampedYmin, Math.min(1000, cropBox.ymax));

  const sx = Math.max(0, Math.min(safeW - 1, Math.round((clampedXmin / 1000) * safeW)));
  const sy = Math.max(0, Math.min(safeH - 1, Math.round((clampedYmin / 1000) * safeH)));

  const rawSw = Math.round(((clampedXmax - clampedXmin) / 1000) * safeW);
  const rawSh = Math.round(((clampedYmax - clampedYmin) / 1000) * safeH);

  // 少なくとも1ピクセル以上、かつ画像幅・高さを超えない
  const sw = Math.max(1, Math.min(safeW - sx, rawSw));
  const sh = Math.max(1, Math.min(safeH - sy, rawSh));

  return { sx, sy, sw, sh };
}

/**
 * 画像のリサイズ寸法を計算する純粋関数
 *
 * 要件:
 * - 長辺が maxDim (1600px) を超える場合のみ、アスペクト比を維持して長辺が maxDim になるよう縮小する
 * - maxDim 以下の場合は拡大せず元の寸法を維持する
 * - 端数は四捨五入する
 */
export function calculateResizedDimensions(
  origW: number,
  origH: number,
  maxDim: number = MAX_IMAGE_DIMENSION
): { width: number; height: number } {
  if (origW <= 0 || origH <= 0 || maxDim <= 0) {
    return { width: Math.max(1, Math.round(origW)), height: Math.max(1, Math.round(origH)) };
  }

  const longerSide = Math.max(origW, origH);
  if (longerSide <= maxDim) {
    return { width: Math.round(origW), height: Math.round(origH) };
  }

  const scale = maxDim / longerSide;
  return {
    width: Math.max(1, Math.round(origW * scale)),
    height: Math.max(1, Math.round(origH * scale)),
  };
}

/**
 * Base64 Data URL から SHA-256 ハッシュ (64桁 hex) とバイトサイズを計算する
 * Node.js (Vitest) およびブラウザ (Web Crypto API) の両環境に対応
 */
export async function computeDataUrlHashAndSize(
  dataUrl: string
): Promise<{ contentHash: string; byteSize: number }> {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('不正な Data URL です (カンマが見つかりません)');
  }

  const base64Str = dataUrl.slice(commaIdx + 1);

  // Base64 デコード
  let bytes: Uint8Array;
  if (typeof atob === 'function') {
    const binaryStr = atob(base64Str);
    bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
  } else if (typeof Buffer !== 'undefined') {
    bytes = new Uint8Array(Buffer.from(base64Str, 'base64'));
  } else {
    throw new Error('Base64 デコード環境がありません');
  }

  const byteSize = bytes.byteLength;
  const contentHash = await computeSha256(bytes);

  return {
    contentHash,
    byteSize,
  };
}

/**
 * 代表写真 ID を解決する純粋関数
 *
 * ルール:
 * - 写真が0枚なら null
 * - currentPrimaryId が photoIds に含まれていればそれを維持
 * - 含まれていなければ photoIds[0] を代表写真とする
 */
export function resolveEffectivePrimaryPhotoId(
  photoIds: string[],
  currentPrimaryId?: string | null
): string | null {
  if (photoIds.length === 0) {
    return null;
  }
  if (currentPrimaryId && photoIds.includes(currentPrimaryId)) {
    return currentPrimaryId;
  }
  return photoIds[0] ?? null;
}

/**
 * 詳細画面などで現在表示すべき写真 ID を決定する純粋関数
 * 1. selectedPhotoId が利用可能写真一覧に存在すればそれを維持（ユーザー選択を保持）
 * 2. そうでなければ effectivePrimaryPhotoId が利用可能写真一覧にあればそれを優先
 * 3. それもなければ利用可能写真の先頭 ID、空配列なら null
 */
export function resolveDisplayedPhotoId(
  availablePhotoIds: readonly string[],
  selectedPhotoId: string | null,
  effectivePrimaryPhotoId: string | null
): string | null {
  if (availablePhotoIds.length === 0) {
    return null;
  }
  if (selectedPhotoId !== null && availablePhotoIds.includes(selectedPhotoId)) {
    return selectedPhotoId;
  }
  if (
    effectivePrimaryPhotoId !== null &&
    availablePhotoIds.includes(effectivePrimaryPhotoId)
  ) {
    return effectivePrimaryPhotoId;
  }
  return availablePhotoIds[0] ?? null;
}

/**
 * 一覧画面（「家にある酒」グループカード＋「飲んだ記録」／「手放した酒」履歴カード）で
 * 必要な代表写真 ID 集合を重複なく算出する純粋関数
 * - 論理削除ボトルは除外する
 * - 在庫ボトルは groupBottlesForDisplay による各グループ代表写真 1 枚のみ収集する
 * - 履歴ボトルは各ボトルの resolveEffectivePrimaryPhotoId を収集する
 */
export function collectListPrimaryPhotoIds(bottles: readonly BottleRecord[]): string[] {
  const inventoryBottles: BottleRecord[] = [];
  const historyBottles: BottleRecord[] = [];

  for (const bottle of bottles) {
    if (bottle.deleted) continue;
    if (isInStockBottle(bottle)) {
      inventoryBottles.push(bottle);
    } else if (bottle.status === 'finished' || bottle.status === 'disposed') {
      historyBottles.push(bottle);
    }
  }

  const collected = new Set<string>();
  for (const group of groupBottlesForDisplay(inventoryBottles)) {
    if (group.primaryPhotoId) {
      collected.add(group.primaryPhotoId);
    }
  }
  for (const bottle of historyBottles) {
    const primaryId = resolveEffectivePrimaryPhotoId(bottle.photoIds, bottle.primaryPhotoId);
    if (primaryId) {
      collected.add(primaryId);
    }
  }

  return Array.from(collected);
}

/**
 * ドラフト写真リストに写真を追加する純粋関数
 * 1本あたり上限10枚のチェックを含む
 */
export function addPhotoToDraft(
  currentPhotoIds: string[],
  newPhotoId: string,
  currentPrimaryId?: string | null
): { photoIds: string[]; primaryPhotoId: string } {
  if (currentPhotoIds.length >= MAX_PHOTO_COUNT) {
    throw new Error(`写真は1本につき最大 ${MAX_PHOTO_COUNT} 枚までです。`);
  }

  const nextPhotoIds = [...currentPhotoIds, newPhotoId];
  const nextPrimaryId = currentPrimaryId && currentPhotoIds.includes(currentPrimaryId)
    ? currentPrimaryId
    : (nextPhotoIds[0] ?? newPhotoId);

  return {
    photoIds: nextPhotoIds,
    primaryPhotoId: nextPrimaryId,
  };
}

/**
 * ドラフト写真リストから写真を削除する純粋関数
 * 代表写真が削除された場合は残る先頭が自動昇格する
 */
export function removePhotoFromDraft(
  currentPhotoIds: string[],
  removePhotoId: string,
  currentPrimaryId?: string | null
): { photoIds: string[]; primaryPhotoId: string | null } {
  const nextPhotoIds = currentPhotoIds.filter((id) => id !== removePhotoId);
  const nextPrimaryId = resolveEffectivePrimaryPhotoId(nextPhotoIds, currentPrimaryId);

  return {
    photoIds: nextPhotoIds,
    primaryPhotoId: nextPrimaryId,
  };
}

/**
 * ドラフト写真リスト内の特定の写真を差し替える純粋関数
 * 差し替え前の写真が代表写真だった場合は新しい写真を代表に引き継ぐ
 */
export function replacePhotoInDraft(
  currentPhotoIds: string[],
  targetPhotoId: string,
  newPhotoId: string,
  currentPrimaryId?: string | null
): { photoIds: string[]; primaryPhotoId: string } {
  const nextPhotoIds = currentPhotoIds.map((id) => (id === targetPhotoId ? newPhotoId : id));
  const isTargetPrimary = currentPrimaryId === targetPhotoId || (!currentPrimaryId && currentPhotoIds[0] === targetPhotoId);

  const nextPrimaryId = isTargetPrimary
    ? newPhotoId
    : (resolveEffectivePrimaryPhotoId(nextPhotoIds, currentPrimaryId) ?? newPhotoId);

  return {
    photoIds: nextPhotoIds,
    primaryPhotoId: nextPrimaryId,
  };
}

/**
 * ブラウザ環境で画像ファイル（Blob / File）をデコードし、
 * EXIF 向き適用・リサイズ・JPEG 0.82 再エンコード（EXIF 除去）を行って PhotoRecord を生成する
 */
export async function processImageFileToPhotoRecord(
  file: Blob | File,
  bottleId: string,
  options: { nowIso?: string; photoId?: string } = {}
): Promise<PhotoRecord> {
  const photoId = options.photoId ?? generateUuid();
  const nowIso = options.nowIso ?? new Date().toISOString();

  let origWidth: number;
  let origHeight: number;
  let sourceImage: ImageBitmap | HTMLImageElement;

  // 1. 画像デコード（createImageBitmap を優先使用して EXIF Orientation を自動補正）
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    origWidth = bitmap.width;
    origHeight = bitmap.height;
    sourceImage = bitmap;
  } else if (typeof document !== 'undefined') {
    // HTMLImageElement フォールバック
    const img = document.createElement('img');
    const objectUrl = URL.createObjectURL(file);
    try {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
        img.src = objectUrl;
      });
      origWidth = img.naturalWidth;
      origHeight = img.naturalHeight;
      sourceImage = img;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } else {
    throw new Error('Canvas / DOM 環境が利用できないため、画像処理を実行できません。');
  }

  // 2. リサイズ寸法の計算（長辺最大 1600px、拡大なし）
  const { width, height } = calculateResizedDimensions(origWidth, origHeight, MAX_IMAGE_DIMENSION);

  // 3. Canvas への描画と JPEG 0.82 への再エンコード（EXIF 完全除去）
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D コンテキストの取得に失敗しました');
  }

  ctx.drawImage(sourceImage, 0, 0, width, height);

  // ImageBitmap のリソース解放
  if ('close' in sourceImage && typeof sourceImage.close === 'function') {
    sourceImage.close();
  }

  const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);

  // 4. SHA-256 ハッシュとバイトサイズの算出
  const { contentHash, byteSize } = await computeDataUrlHashAndSize(dataUrl);

  const record: PhotoRecord = {
    id: photoId,
    bottleId,
    mimeType: 'image/jpeg',
    dataUrl,
    width,
    height,
    byteSize,
    contentHash,
    driveFileId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deleted: false,
  };

  return record;
}

/**
 * 元写真の Data URL から指定矩形（cropBox）を切り抜き、
 * リサイズ・JPEG 0.82 再エンコード・SHA-256 算出を行って新しい PhotoRecord を生成する
 */
export async function cropPhotoRecordToNewPhotoRecord(
  sourcePhoto: PhotoRecord,
  cropBox: NormalizedCropBox,
  targetBottleId: string,
  options: { nowIso?: string; photoId?: string } = {}
): Promise<PhotoRecord> {
  const photoId = options.photoId ?? generateUuid();
  const nowIso = options.nowIso ?? new Date().toISOString();

  let sourceImage: ImageBitmap | HTMLImageElement;
  let sourceW: number;
  let sourceH: number;

  // 1. 画像デコード (Data URL から)
  if (typeof document !== 'undefined') {
    const img = document.createElement('img');
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('切り抜き元画像の読み込みに失敗しました'));
      img.src = sourcePhoto.dataUrl;
    });
    sourceW = img.naturalWidth || sourcePhoto.width;
    sourceH = img.naturalHeight || sourcePhoto.height;
    sourceImage = img;
  } else if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
    const res = await fetch(sourcePhoto.dataUrl);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    sourceW = bitmap.width;
    sourceH = bitmap.height;
    sourceImage = bitmap;
  } else {
    throw new Error('Canvas / DOM 環境が利用できないため、画像切り抜き処理を実行できません。');
  }

  // 2. 実ピクセルの切り抜き矩形を算出
  const { sx, sy, sw, sh } = calculateCropPixelRect(sourceW, sourceH, cropBox);

  // 3. リサイズ寸法の計算（長辺最大 1600px、拡大なし）
  const { width, height } = calculateResizedDimensions(sw, sh, MAX_IMAGE_DIMENSION);

  // 4. Canvas 切り抜き描画と JPEG 0.82 への再エンコード
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D コンテキストの取得に失敗しました');
  }

  ctx.drawImage(sourceImage, sx, sy, sw, sh, 0, 0, width, height);

  if ('close' in sourceImage && typeof sourceImage.close === 'function') {
    sourceImage.close();
  }

  const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);

  // 5. SHA-256 ハッシュとバイトサイズの算出
  const { contentHash, byteSize } = await computeDataUrlHashAndSize(dataUrl);

  const record: PhotoRecord = {
    id: photoId,
    bottleId: targetBottleId,
    mimeType: 'image/jpeg',
    dataUrl,
    width,
    height,
    byteSize,
    contentHash,
    driveFileId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deleted: false,
  };

  return record;
}

/**
 * 複製元の PhotoRecord から新規 ID・新規 bottleId・driveFileId: null を持つ複製 PhotoRecord を生成するパラメータ
 */
export interface CreateClonedPhotoRecordParams {
  sourcePhoto: PhotoRecord;
  newPhotoId: string;
  bottleId: string;
  nowIso: string;
}

/**
 * 複製元の PhotoRecord から新しい PhotoRecord（新規 UUID・driveFileId: null・deleted: false）を生成する
 */
export function createClonedPhotoRecord(params: CreateClonedPhotoRecordParams): PhotoRecord {
  const { sourcePhoto, newPhotoId, bottleId, nowIso } = params;
  return {
    id: newPhotoId,
    bottleId,
    mimeType: sourcePhoto.mimeType,
    dataUrl: sourcePhoto.dataUrl,
    width: sourcePhoto.width,
    height: sourcePhoto.height,
    byteSize: sourcePhoto.byteSize,
    contentHash: sourcePhoto.contentHash,
    driveFileId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    deleted: false,
  };
}

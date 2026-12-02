import { BottleRecord, PhotoRecord } from '../types/sake';
import { isValidCalendarDate } from '../domain/validation';
import { prepareBulkOpenBottles, BulkOpenResult } from '../domain/bulkOpen';
import {
  BottleCountAdjustmentPlan,
  CountAdjustmentRequest,
  buildBottleCountAdjustmentPlan,
  getInStockBottlesForGroup,
} from '../domain/bottleCountAdjustment';
import { getDb, abortTransactionSafely } from './dbConnection';
import {
  buildClonedPhotoRecord,
  deletePhotosAndQueueSyncInTx,
  purgeBottlePhotosInTx,
} from './photoStore';
import { markSyncDirtyInTx } from './syncStorage';

// ==========================================
// ボトル操作 (Bottles CRUD)
// ==========================================

/**
 * 全ボトルを取得する（既定では論理削除済みを除外）
 */
export async function getAllBottles(includeDeleted: boolean = false): Promise<BottleRecord[]> {
  const db = await getDb();
  const all = await db.getAll('bottles');
  if (includeDeleted) {
    return all;
  }
  return all.filter((b) => !b.deleted);
}

/**
 * ID で単一ボトルを取得する
 */
export async function getBottle(id: string): Promise<BottleRecord | undefined> {
  const db = await getDb();
  return db.get('bottles', id);
}

/**
 * ボトルを保存（新規登録または更新）する
 */
export async function saveBottle(bottle: BottleRecord): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['bottles', 'meta'], 'readwrite');
  await tx.objectStore('bottles').put(bottle);
  await markSyncDirtyInTx(tx.objectStore('meta'), bottle.updatedAt);
  await tx.done;
}

/**
 * 複数ボトルを一括保存する
 */
export async function saveBottles(bottles: BottleRecord[]): Promise<void> {
  if (bottles.length === 0) {
    return;
  }
  const db = await getDb();
  const tx = db.transaction(['bottles', 'meta'], 'readwrite');
  const bottleStore = tx.objectStore('bottles');
  for (const bottle of bottles) {
    await bottleStore.put(bottle);
  }
  await markSyncDirtyInTx(tx.objectStore('meta'));
  await tx.done;
}

/**
 * 複数の未開封ボトルを単一トランザクションで原子的に開封済みへ遷移・保存する
 *
 * - トランザクション内で対象 ID の最新レコードを読み直してから prepareBulkOpenBottles を適用する
 * - 未開封かつ未削除のボトルのみを更新し、対象外レコードや updatedAt には一切触れない
 */
export async function bulkOpenBottlesInDb(
  bottleIds: string[],
  options: {
    openedDate?: string | null;
    nowIso?: string;
  } = {}
): Promise<BulkOpenResult> {
  if (typeof options.openedDate === 'string' && !isValidCalendarDate(options.openedDate)) {
    throw new Error(`不正な開封日が指定されました: ${options.openedDate}`);
  }

  const uniqueIds = Array.from(new Set(bottleIds));
  if (uniqueIds.length === 0) {
    return { updatedBottles: [], skippedIds: [] };
  }

  const db = await getDb();
  const tx = db.transaction(['bottles', 'meta'], 'readwrite');
  const bottleStore = tx.objectStore('bottles');
  const metaStore = tx.objectStore('meta');

  try {
    const fetchedBottles: BottleRecord[] = [];
    for (const id of uniqueIds) {
      const record = await bottleStore.get(id);
      if (record) {
        fetchedBottles.push(record);
      }
    }

    const result = prepareBulkOpenBottles(fetchedBottles, uniqueIds, options);
    for (const bottle of result.updatedBottles) {
      await bottleStore.put(bottle);
    }
    if (result.updatedBottles.length > 0) {
      await markSyncDirtyInTx(metaStore, options.nowIso ?? new Date().toISOString());
    }

    await tx.done;
    return result;
  } catch (err) {
    await abortTransactionSafely(tx);
    throw err;
  }
}

export interface ApplyBottleCountAdjustmentResult {
  plan: BottleCountAdjustmentPlan;
  remainingInStockCount: number;
  remainingOpenedCount: number;
  /** 変更後に DB へ書き込まれた更新済み・追加ボトル（詳細モーダル同期用） */
  updatedBottleMap: Record<string, BottleRecord>;
}

/**
 * 同一銘柄（groupKey）の本数・開封数直接調整を単一トランザクションで原子的に反映する
 *
 * - トランザクション内で最新の在庫ボトルを再読込し、楽観的同時実行チェックを実施
 * - 追加ボトルの代表写真クローン・状態変更・論理削除＋写真物理削除＋pendingDeletedPhotos 退避を原子的に実行
 */
export async function applyBottleCountAdjustmentInDb(
  request: CountAdjustmentRequest,
  options: { nowIso?: string } = {}
): Promise<ApplyBottleCountAdjustmentResult> {
  if (
    request.removalMode !== undefined &&
    request.removalMode !== 'finished' &&
    request.removalMode !== 'disposed' &&
    request.removalMode !== 'delete'
  ) {
    throw new Error(`不正な減少時処理モードです: ${String(request.removalMode)}`);
  }
  if (typeof request.openedDate === 'string' && !isValidCalendarDate(request.openedDate)) {
    throw new Error(`不正な開封日が指定されました: ${request.openedDate}`);
  }
  if (typeof request.removalDate === 'string' && !isValidCalendarDate(request.removalDate)) {
    throw new Error(`不正な日付が指定されました: ${request.removalDate}`);
  }
  if (!Number.isInteger(request.targetTotal) || request.targetTotal < 0) {
    throw new Error(`目標の所持本数が不正です: ${String(request.targetTotal)}`);
  }
  if (
    !Number.isInteger(request.targetOpened) ||
    request.targetOpened < 0 ||
    request.targetOpened > request.targetTotal
  ) {
    throw new Error(`目標の開封済み本数が不正です: ${String(request.targetOpened)}`);
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const db = await getDb();
  const tx = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
  const bottleStore = tx.objectStore('bottles');
  const photoStore = tx.objectStore('photos');
  const metaStore = tx.objectStore('meta');

  try {
    const allLiveBottles = await bottleStore.getAll();
    const liveGroupBottles = getInStockBottlesForGroup(allLiveBottles, request.groupKey);
    const plan = buildBottleCountAdjustmentPlan(liveGroupBottles, request, { nowIso });

    // クローン写真の読み込みと生成（元写真がローカル欠落時は参照をクリアして整合維持）
    const clonedPhotos: PhotoRecord[] = [];
    if (plan.photosToClone.length > 0) {
      const sourcePhotoCache = new Map<string, PhotoRecord | undefined>();
      const missingBottleIds = new Set<string>();

      for (const ptc of plan.photosToClone) {
        let src = sourcePhotoCache.get(ptc.sourcePhotoId);
        if (src === undefined && !sourcePhotoCache.has(ptc.sourcePhotoId)) {
          src = await photoStore.get(ptc.sourcePhotoId);
          sourcePhotoCache.set(ptc.sourcePhotoId, src);
        }

        if (!src || src.deleted) {
          missingBottleIds.add(ptc.bottleId);
          continue;
        }

        clonedPhotos.push(
          buildClonedPhotoRecord({
            sourcePhoto: src,
            newPhotoId: ptc.newPhotoId,
            bottleId: ptc.bottleId,
            nowIso,
          })
        );
      }

      if (missingBottleIds.size > 0) {
        for (let i = 0; i < plan.addedBottles.length; i++) {
          const added = plan.addedBottles[i]!;
          if (missingBottleIds.has(added.id)) {
            plan.addedBottles[i] = {
              ...added,
              photoIds: [],
              primaryPhotoId: null,
            };
          }
        }
      }
    }

    for (const photo of clonedPhotos) {
      await photoStore.put(photo);
    }
    for (const bottle of plan.addedBottles) {
      await bottleStore.put(bottle);
    }
    for (const bottle of plan.updatedBottles) {
      await bottleStore.put(bottle);
    }

    if (plan.deletedBottles.length > 0) {
      for (const tombstone of plan.deletedBottles) {
        await bottleStore.put(tombstone);
      }
      await purgeBottlePhotosInTx(photoStore, metaStore, plan.deletedBottleIds, nowIso);
    }

    if (
      plan.addedBottles.length > 0 ||
      plan.updatedBottles.length > 0 ||
      plan.deletedBottles.length > 0
    ) {
      await markSyncDirtyInTx(metaStore, nowIso);
    }

    await tx.done;

    const updatedBottleMap: Record<string, BottleRecord> = {};
    for (const b of plan.addedBottles) {
      updatedBottleMap[b.id] = b;
    }
    for (const b of plan.updatedBottles) {
      updatedBottleMap[b.id] = b;
    }

    return {
      plan,
      remainingInStockCount: plan.resultingTotal,
      remainingOpenedCount: plan.resultingOpened,
      updatedBottleMap,
    };
  } catch (err) {
    await abortTransactionSafely(tx);
    throw err;
  }
}

/**
 * ボトルを論理削除する（deleted = true, updatedAt = now, photoIds = [], primaryPhotoId = null）
 * 紐づく写真は photos ストアから物理削除し、Drive 同期済み（driveFileId !== null）だった写真は
 * 次回同期での Drive ゴミ箱移動のために meta ストアの 'pendingDeletedPhotos' に退避する。
 * （saveBottleWithPhotos と方式を揃え、直後のバックアップ書き出しにおける参照整合性を保証する）
 */
export async function deleteBottle(
  id: string,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
  const bottleStore = tx.objectStore('bottles');
  const photoStore = tx.objectStore('photos');
  const metaStore = tx.objectStore('meta');

  const bottle = await bottleStore.get(id);
  if (bottle) {
    bottle.deleted = true;
    bottle.updatedAt = nowIso;
    bottle.photoIds = [];
    bottle.primaryPhotoId = null;
    await bottleStore.put(bottle);

    await purgeBottlePhotosInTx(photoStore, metaStore, [id], nowIso);
    await markSyncDirtyInTx(metaStore, nowIso);
  }

  await tx.done;
}

/**
 * ボトルと関連写真を単一トランザクションで保存する
 *
 * 要件（設計 docs/step3-4-design.md §3(2) 確定仕様）:
 * - ボトルレコードを保存
 * - newPhotos に渡された新規・更新写真を保存
 * - ボトルの photoIds から外された写真について:
 *   - driveFileId !== null（Drive 同期済み）だった場合は、同一トランザクション内で
 *     meta ストアの 'pendingDeletedPhotos' に削除予定メタデータ（deleted = true）を記録
 *   - driveFileId の有無にかかわらず、ローカルの photos ストアからは即座に物理削除する
 *   - これにより、直後にバックアップ JSON を書き出しても parentBottle.photoIds に含まれない
 *     孤立写真が photos ストアに残る不整合（validateBackupData 失敗）を完全に防止する
 */
export async function saveBottleWithPhotos(
  bottle: BottleRecord,
  newPhotos: PhotoRecord[] = []
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
  const bottleStore = tx.objectStore('bottles');
  const photoStore = tx.objectStore('photos');
  const metaStore = tx.objectStore('meta');

  // 1. ボトル保存
  await bottleStore.put(bottle);

  // 2. 新規写真保存
  for (const photo of newPhotos) {
    await photoStore.put(photo);
  }

  // 3. このボトルに現在紐づく写真のうち、photoIds から外れた写真を処理
  const existingPhotos = await photoStore.index('by_bottleId').getAll(bottle.id);
  const activePhotoIdSet = new Set(bottle.photoIds);
  const removedPhotos = existingPhotos.filter((p) => !activePhotoIdSet.has(p.id));

  await deletePhotosAndQueueSyncInTx(photoStore, metaStore, removedPhotos, bottle.updatedAt);
  await markSyncDirtyInTx(metaStore, bottle.updatedAt);

  await tx.done;
}

/**
 * 写真のクローン指定インターフェース
 */
export interface PhotoCloneInstruction {
  sourcePhotoId: string;
  newPhotoId: string;
  bottleId?: string;
}

/**
 * 複数ボトルと写真を単一トランザクションで一括保存する
 *
 * 要件:
 * - 複数本一括登録（createBottlesBatch）および既存銘柄流用時の写真複製に対応
 * - クローン元の写真レコードから画像データ（dataUrl, contentHash 等）を引き継ぎ、
 *   新しい PhotoRecord（新UUID・各ボトルのbottleId）を生成して保存する
 */
export async function saveBottlesBatchWithPhotos(
  bottles: BottleRecord[],
  newPhotos: PhotoRecord[] = [],
  photosToClone: PhotoCloneInstruction[] = [],
  nowIso: string = new Date().toISOString()
): Promise<void> {
  if (bottles.length === 0 && newPhotos.length === 0 && photosToClone.length === 0) {
    return;
  }
  const db = await getDb();
  const tx = db.transaction(['bottles', 'photos', 'meta'], 'readwrite');
  const bottleStore = tx.objectStore('bottles');
  const photoStore = tx.objectStore('photos');
  const metaStore = tx.objectStore('meta');

  try {
    // 1. クローン対象の写真の検証とオブジェクト生成
    const clonedPhotos: PhotoRecord[] = [];
    if (photosToClone.length > 0) {
      const sourcePhotoCache = new Map<string, PhotoRecord | undefined>();

      for (const ptc of photosToClone) {
        let src = sourcePhotoCache.get(ptc.sourcePhotoId);
        if (src === undefined && !sourcePhotoCache.has(ptc.sourcePhotoId)) {
          src =
            newPhotos.find((p) => p.id === ptc.sourcePhotoId) ??
            (await photoStore.get(ptc.sourcePhotoId));
          sourcePhotoCache.set(ptc.sourcePhotoId, src);
        }

        if (!src) {
          throw new Error(
            `クローン元の写真レコードが見つかりません (sourcePhotoId: ${ptc.sourcePhotoId})`
          );
        }

        // bottleId の決定
        let targetBottleId = ptc.bottleId;
        if (!targetBottleId) {
          const ownerBottle = bottles.find((b) => b.photoIds.includes(ptc.newPhotoId));
          targetBottleId = ownerBottle ? ownerBottle.id : src.bottleId;
        }

        clonedPhotos.push(
          buildClonedPhotoRecord({
            sourcePhoto: src,
            newPhotoId: ptc.newPhotoId,
            bottleId: targetBottleId,
            nowIso,
          })
        );
      }
    }

    // 2. ボトル全件保存
    for (const bottle of bottles) {
      await bottleStore.put(bottle);
    }

    // 3. 新規写真保存（いずれかのボトルから直接参照されている写真のみ保存）
    const allReferencedPhotoIds = new Set(bottles.flatMap((b) => b.photoIds));
    let savedNewPhotoCount = 0;
    for (const photo of newPhotos) {
      if (allReferencedPhotoIds.has(photo.id)) {
        await photoStore.put(photo);
        savedNewPhotoCount++;
      }
    }

    // 4. クローン写真保存
    for (const photo of clonedPhotos) {
      await photoStore.put(photo);
    }

    if (bottles.length > 0 || savedNewPhotoCount > 0 || clonedPhotos.length > 0) {
      await markSyncDirtyInTx(metaStore, nowIso);
    }

    await tx.done;
  } catch (err) {
    await abortTransactionSafely(tx);
    throw err;
  }
}

import { useState, useEffect, useMemo, useRef } from 'react';
import { BottleRecord, PhotoRecord } from '../types/sake';
import { getPhotosByIds } from './db';

export interface UseBottlePhotosResult {
  photos: PhotoRecord[];
  isLoading: boolean;
}

const EMPTY_PHOTO_MAP: ReadonlyMap<string, PhotoRecord> = new Map();

function collectMissingPhotoIds(
  photoIds: readonly string[],
  primaryPhotoMap: ReadonlyMap<string, PhotoRecord>
): string[] {
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const id of photoIds) {
    if (!seen.has(id) && !primaryPhotoMap.has(id)) {
      seen.add(id);
      missing.push(id);
    }
  }
  return missing;
}

/**
 * primaryPhotoMap のキャッシュを優先しつつ、不足分のみ getPhotosByIds で取得して
 * photoIds の順序で PhotoRecord 配列を返す非同期ヘルパー
 */
export async function resolvePhotosWithCache(
  photoIds: readonly string[],
  primaryPhotoMap: ReadonlyMap<string, PhotoRecord>
): Promise<PhotoRecord[]> {
  if (photoIds.length === 0) {
    return [];
  }

  const missingIds = collectMissingPhotoIds(photoIds, primaryPhotoMap);
  if (missingIds.length === 0) {
    return photoIds
      .map((id) => primaryPhotoMap.get(id))
      .filter((photo): photo is PhotoRecord => photo !== undefined);
  }

  const loaded = await getPhotosByIds(missingIds, false);
  const loadedById = new Map(loaded.map((photo) => [photo.id, photo]));
  return photoIds
    .map((id) => primaryPhotoMap.get(id) ?? loadedById.get(id))
    .filter((photo): photo is PhotoRecord => photo !== undefined);
}

/**
 * primaryPhotoMap に未含の写真 ID のみを裏で補完取得するフック（キャンセル制御付き）
 */
export function useSupplementaryPhotos(
  photoIds: readonly string[],
  primaryPhotoMap: ReadonlyMap<string, PhotoRecord>,
  enabled: boolean
): ReadonlyMap<string, PhotoRecord> {
  const missingIds = useMemo(() => {
    if (!enabled) return [];
    return collectMissingPhotoIds(photoIds, primaryPhotoMap);
  }, [enabled, photoIds, primaryPhotoMap]);

  const missingKey = missingIds.join(',');
  const [fetchedState, setFetchedState] = useState<{
    key: string;
    map: ReadonlyMap<string, PhotoRecord>;
  } | null>(null);

  useEffect(() => {
    if (!enabled || missingIds.length === 0) {
      return;
    }

    let cancelled = false;
    const targetKey = missingKey;

    void getPhotosByIds(missingIds, false)
      .then((loaded) => {
        if (!cancelled) {
          setFetchedState({
            key: targetKey,
            map: new Map(loaded.map((photo) => [photo.id, photo])),
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedState({
            key: targetKey,
            map: EMPTY_PHOTO_MAP,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, missingIds, missingKey]);

  if (!enabled || missingIds.length === 0) {
    return EMPTY_PHOTO_MAP;
  }

  if (fetchedState && fetchedState.key === missingKey) {
    return fetchedState.map;
  }

  return EMPTY_PHOTO_MAP;
}

/**
 * 単一ボトルの全写真（1〜10 枚）をオンデマンド取得するフック
 * - photoIds がすべて primaryPhotoMap に揃っている場合（0〜1 枚ボトルの大半）は IndexedDB I/O 0 回で即時返却
 * - 未取得写真がある場合は代表写真を先に見せつつ getPhotosByIds で裏読み込みし、キャンセル制御で競合を防ぐ
 */
export function useBottlePhotos(
  bottle: BottleRecord | null,
  primaryPhotoMap: ReadonlyMap<string, PhotoRecord>
): UseBottlePhotosResult {
  const photoIdsKey = bottle ? bottle.photoIds.join(',') : '';
  const fetchKey = bottle ? `${bottle.id}:${photoIdsKey}:${bottle.updatedAt}` : '';

  const cachedPhotos = useMemo(() => {
    if (!bottle) return [];
    return bottle.photoIds
      .map((id) => primaryPhotoMap.get(id))
      .filter((p): p is PhotoRecord => p !== undefined);
  }, [bottle, primaryPhotoMap]);

  const hasAllCached = bottle === null || cachedPhotos.length === bottle.photoIds.length;

  const latestCachedRef = useRef<PhotoRecord[]>(cachedPhotos);
  latestCachedRef.current = cachedPhotos;

  const [fetchedState, setFetchedState] = useState<{
    key: string;
    photos: PhotoRecord[];
  } | null>(null);

  useEffect(() => {
    if (!bottle || hasAllCached || bottle.photoIds.length === 0) {
      return;
    }

    let cancelled = false;
    const targetKey = fetchKey;

    void getPhotosByIds(bottle.photoIds, false)
      .then((loaded) => {
        if (!cancelled) {
          setFetchedState({ key: targetKey, photos: loaded });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedState({ key: targetKey, photos: latestCachedRef.current });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [bottle, hasAllCached, fetchKey]);

  if (!bottle) {
    return { photos: [], isLoading: false };
  }

  if (hasAllCached) {
    return { photos: cachedPhotos, isLoading: false };
  }

  if (fetchedState && fetchedState.key === fetchKey) {
    return { photos: fetchedState.photos, isLoading: false };
  }

  return { photos: cachedPhotos, isLoading: true };
}

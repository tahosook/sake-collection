import { useState, useEffect, useMemo, useRef } from 'react';
import { BottleRecord, PhotoRecord } from '../types/sake';
import { getPhotosByIds } from './db';

export interface UseBottlePhotosResult {
  photos: PhotoRecord[];
  isLoading: boolean;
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

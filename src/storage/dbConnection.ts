import { openDB, DBSchema, IDBPDatabase, IDBPTransaction, StoreNames } from 'idb';
import {
  BottleRecord,
  PhotoRecord,
  SakeCategory,
  BottleStatus,
} from '../types/sake';

export const DB_NAME = 'sake-collection-db';
export const DB_VERSION = 1;

/**
 * IndexedDB のメタデータストア用レコード型
 */
export interface MetaRecord<T = unknown> {
  key: string;
  value: T;
  updatedAt: string;
}

/**
 * sake-collection IndexedDB スキーマ定義
 */
export interface SakeCollectionDBSchema extends DBSchema {
  bottles: {
    key: string; // id (UUID)
    value: BottleRecord;
    indexes: {
      by_category: SakeCategory;
      by_status: BottleStatus;
      by_updatedAt: string;
    };
  };
  photos: {
    key: string; // id (UUID)
    value: PhotoRecord;
    indexes: {
      by_bottleId: string;
      by_updatedAt: string;
    };
  };
  meta: {
    key: string;
    value: MetaRecord;
  };
}

let dbInstance: IDBPDatabase<SakeCollectionDBSchema> | null = null;
let dbPromise: Promise<IDBPDatabase<SakeCollectionDBSchema>> | null = null;
let connectionGeneration = 0;

/**
 * IndexedDB 接続を開く（シングルトン接続）
 * 同時呼び出し時は接続開始中の Promise を共有する
 */
export async function getDb(): Promise<IDBPDatabase<SakeCollectionDBSchema>> {
  if (dbInstance) {
    return dbInstance;
  }

  if (!dbPromise) {
    const currentGeneration = ++connectionGeneration;
    dbPromise = (async () => {
      try {
        const db = await openDB<SakeCollectionDBSchema>(DB_NAME, DB_VERSION, {
          upgrade(upgradeDb) {
            // 1. bottles ストア
            if (!upgradeDb.objectStoreNames.contains('bottles')) {
              const bottleStore = upgradeDb.createObjectStore('bottles', { keyPath: 'id' });
              bottleStore.createIndex('by_category', 'category');
              bottleStore.createIndex('by_status', 'status');
              bottleStore.createIndex('by_updatedAt', 'updatedAt');
            }

            // 2. photos ストア
            if (!upgradeDb.objectStoreNames.contains('photos')) {
              const photoStore = upgradeDb.createObjectStore('photos', { keyPath: 'id' });
              photoStore.createIndex('by_bottleId', 'bottleId');
              photoStore.createIndex('by_updatedAt', 'updatedAt');
            }

            // 3. meta ストア
            if (!upgradeDb.objectStoreNames.contains('meta')) {
              upgradeDb.createObjectStore('meta', { keyPath: 'key' });
            }
          },
        });

        // 接続完了時点で、この接続の世代が最新であるか確認
        if (connectionGeneration === currentGeneration) {
          dbInstance = db;
        } else {
          // 接続開始中に closeDb() が呼ばれていた場合:
          // dbInstance には格納せず、開かれた接続を即座に閉じる
          db.close();
        }

        return db;
      } catch (err) {
        if (connectionGeneration === currentGeneration) {
          dbPromise = null;
        }
        throw err;
      }
    })();
  }

  return dbPromise;
}

/**
 * テスト用・リセット用：DB接続を閉じてシングルトンおよび保持した Promise を破棄
 */
export function closeDb(): void {
  connectionGeneration++;
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  if (dbPromise) {
    const pending = dbPromise;
    dbPromise = null;
    void pending
      .then((db) => {
        try {
          db.close();
        } catch {
          // すでにクローズ済みの場合は無視
        }
        if (dbInstance === db) {
          dbInstance = null;
        }
      })
      .catch(() => {
        // 接続開始時の例外は無視
      });
  }
}

/**
 * 進行中のトランザクションを安全に中止し、tx.done の AbortError による Unhandled Rejection を防ぐ
 */
export async function abortTransactionSafely(tx: {
  abort: () => void;
  done: Promise<unknown>;
}): Promise<void> {
  try {
    tx.abort();
  } catch {
    // 既に abort 済みの場合は無視
  }
  await tx.done.catch(() => {});
}

/**
 * readwrite トランザクションを実行し、異常系で abortTransactionSafely によるロールバックを統一適用する
 */
export async function runReadWriteTx<
  StoreName extends StoreNames<SakeCollectionDBSchema>,
  TResult,
>(
  storeNames: readonly StoreName[],
  fn: (
    tx: IDBPTransaction<SakeCollectionDBSchema, StoreName[], 'readwrite'>
  ) => Promise<TResult>
): Promise<TResult> {
  const db = await getDb();
  const tx = db.transaction([...storeNames], 'readwrite');
  try {
    const result = await fn(tx);
    await tx.done;
    return result;
  } catch (err) {
    await abortTransactionSafely(tx);
    throw err;
  }
}

// ==========================================
// メタデータ操作 (Meta Store)
// ==========================================

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const db = await getDb();
  const record = await db.get('meta', key);
  return record ? (record.value as T) : undefined;
}

export async function setMeta<T>(
  key: string,
  value: T,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  const db = await getDb();
  await db.put('meta', {
    key,
    value,
    updatedAt: nowIso,
  });
}

/**
 * sake-collection 同期クライアントサービス (Sync Orchestrator)
 *
 * 設計: docs/archive/step3-4-design.md §3, §4 / docs/archive/audit-fixes-design.md (S1, S2, M4)
 * 役割:
 * - /api/sync-config からの接続設定自動取得とローカル meta ストア保存
 * - GAS バックエンドとの通信 (ping / sync_metadata / upload_photo / download_photos)
 * - サンプルデータ混入防止ガードと空端末保護
 * - 二重同期の排他制御・UNAUTHORIZED 時 1回自動設定再取得・同期中編集保護
 * - 4フェーズ同期の順次実行:
 *   Phase 1: メタデータ LWW マージ・写真双方向正規化
 *   Phase 2: 写真分割アップロード (1枚ずつ、driveFileId 即時保存によるレジューム)
 *   Phase 3: 写真分割ダウンロード (最大3枚チャンク、syncDownloadCache によるレジューム)
 *   Phase 4: 単一トランザクションによるアトミック確定コミット
 */

import {
  BottleRecord,
  PhotoRecord,
  PhotoSyncMeta,
  SyncConnectionConfig,
  SyncMetadataRequest,
  SyncMetadataResponse,
  UploadPhotoRequest,
  UploadPhotoResponse,
  DownloadPhotosRequest,
  DownloadPhotosResponse,
} from '../types/sake';
import {
  getAllBottles,
  getAllPhotoSyncEntries,
  getPhoto,
  getPendingDeletedPhotos,
  getPendingRemotePhotos,
  PendingRemotePhotosMap,
  updatePhotoDriveFileId,
  getSyncDownloadCache,
  saveSyncDownloadCache,
  setSyncDownloadCache,
  commitSyncResultToDb,
  getSyncConfig,
  saveSyncConfig,
  getMeta,
  bumpLocalRecordsUpdatedAt,
} from '../storage/db';
import {
  LocalPhotoSyncEntry,
  ReconcilePhotosResult,
  reconcilePhotosWithBottles,
  hasSampleDataRecords,
  sanitizeCorruptedDeletedBottleForSync,
  toPhotoSyncMeta,
} from '../domain/syncMerge';
import { STATUS_LABELS } from '../domain/status';
import { resolveEffectivePrimaryPhotoId } from '../domain/photoUtils';
import {
  validateBottleRecord,
  validatePhotoRecord,
  validatePhotoSyncMeta,
  validateSyncMetadataPhotoIntegrity,
} from '../domain/validation';

export type SyncStep =
  | 'idle'
  | 'resolving_config'
  | 'checking_guards'
  | 'phase1_metadata'
  | 'phase2_upload'
  | 'phase3_download'
  | 'phase4_commit'
  | 'completed'
  | 'error';

export interface SyncProgress {
  step: SyncStep;
  message: string;
  current?: number;
  total?: number;
}

export interface PingResponse {
  ok: boolean;
  appIdentifier?: string;
  serverTime?: string;
  counts?: {
    bottlesTotal: number;
    bottlesActive: number;
    photosTotal: number;
    photosActive: number;
  };
  lastSyncedAt?: string | null;
  error?: string;
  errorCode?: string;
  message?: string;
}

export interface SyncResult {
  success: boolean;
  syncedAt: string;
  uploadedCount: number;
  downloadedCount: number;
  hasPendingLocalChanges?: boolean;
  warnings?: string[];
  error?: string;
}

export interface GasErrorLike {
  message?: string;
  error?: string;
  errorCode?: string;
}

/**
 * GAS バックエンドが返したエラー応答（errorCode 付き）を表す例外クラス
 */
export class SyncError extends Error {
  readonly errorCode?: string;

  constructor(message: string, errorCode?: string) {
    super(message);
    this.name = 'SyncError';
    if (errorCode !== undefined) {
      this.errorCode = errorCode;
    }
    Object.setPrototypeOf(this, SyncError.prototype);
  }
}

export const OFFLINE_SYNC_ERROR_MESSAGE =
  'オフラインまたは通信エラーのため同期できません。通信環境の良い場所で再度お試しください。（手元のデータは端末内に保存されています）';
export const OFFLINE_CONFIG_ERROR_MESSAGE =
  'オフラインまたは通信エラーのため、サーバーから同期設定を取得できませんでした。通信環境を確認してください。';
export const OFFLINE_PING_ERROR_MESSAGE =
  'オフラインまたは通信エラーのため、サーバーに接続できませんでした。通信環境を確認してください。';
export const SYNC_IN_PROGRESS_ERROR_MESSAGE =
  '現在別の同期処理が実行中です。完了までお待ちください。';
export const DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE =
  '現在データの復元・初期化処理が実行中のため同期を開始できません。完了までお待ちください。';

let isSyncInFlight = false;
let destructiveOperationLockCount = 0;

export interface SyncRuntimeState {
  inFlight: boolean;
  lastOutcome?: 'succeeded' | 'failed';
}

type SyncStateListener = (state: SyncRuntimeState) => void;
const syncStateListeners = new Set<SyncStateListener>();

function notifySyncState(state: SyncRuntimeState): void {
  for (const listener of syncStateListeners) {
    try {
      listener(state);
    } catch {
      // リスナー側の例外は同期本体へ波及させない
    }
  }
}

/**
 * 同期処理が現在実行中であるかを返す
 */
export function isSyncInProgress(): boolean {
  return isSyncInFlight;
}

/**
 * 破壊的ローカル操作（全削除・サンプル投入・バックアップ復元）が排他ロック中であるかを返す
 */
export function isDestructiveOperationInProgress(): boolean {
  return destructiveOperationLockCount > 0;
}

/**
 * 同期処理と破壊的ローカル操作で共有するインメモリ排他ロックを同期的に取得する
 * - 同期実行中（isSyncInFlight）または他の破壊的操作実行中は取得失敗（null）を返す
 * - 取得成功時は完了・失敗いずれでも必ず finally で返却された解放関数を呼ぶこと
 */
export function tryAcquireDestructiveSyncLock(): (() => void) | null {
  if (isSyncInFlight || destructiveOperationLockCount > 0) {
    return null;
  }
  destructiveOperationLockCount += 1;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    destructiveOperationLockCount = Math.max(0, destructiveOperationLockCount - 1);
  };
}

/**
 * 同期実行状態の開始・終了イベントを購読する
 */
export function subscribeSyncState(listener: SyncStateListener): () => void {
  syncStateListeners.add(listener);
  return () => {
    syncStateListeners.delete(listener);
  };
}

/**
 * GAS レスポンスのエラーメッセージ抽出 (message 欄優先、error 欄フォールバック)
 */
export function extractGasErrorMessage(
  res: GasErrorLike | null | undefined,
  fallback: string
): string {
  if (!res) {
    return fallback;
  }
  if (typeof res.message === 'string' && res.message.trim().length > 0) {
    return res.message;
  }
  if (typeof res.error === 'string' && res.error.trim().length > 0) {
    return res.error;
  }
  return fallback;
}

/**
 * オフライン状態または fetch のネットワーク通信エラーであるかを判定する
 */
function isOfflineOrNetworkError(error?: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (error instanceof TypeError) {
    return true;
  }
  return false;
}

/**
 * Cloudflare Pages Functions (/api/sync-config) から同期設定を自動取得する
 */
export async function fetchAutoSyncConfig(): Promise<{
  success: boolean;
  config?: SyncConnectionConfig;
  error?: string;
  isNetworkError?: boolean;
}> {
  if (isOfflineOrNetworkError()) {
    return {
      success: false,
      error: OFFLINE_CONFIG_ERROR_MESSAGE,
      isNetworkError: true,
    };
  }

  try {
    const res = await fetch('/api/sync-config', {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        'Cache-Control': 'no-store',
      },
    });

    if (res.status === 403) {
      return {
        success: false,
        error: 'Cloudflare Access の認証が必要です。ログイン画面からアクセスしてください。',
      };
    }

    if (!res.ok) {
      return {
        success: false,
        error: `サーバーから同期設定を取得できませんでした (HTTP ${res.status})`,
      };
    }

    const data = (await res.json()) as { ok?: boolean; gasUrl?: string; passphrase?: string; error?: string };
    if (!data.ok || !data.gasUrl || !data.passphrase) {
      return {
        success: false,
        error: data.error || '同期設定がサーバーに設定されていません',
      };
    }

    const config: SyncConnectionConfig = {
      gasUrl: data.gasUrl,
      passphrase: data.passphrase,
      source: 'auto',
      updatedAt: new Date().toISOString(),
    };

    await saveSyncConfig(config);
    return { success: true, config };
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      return {
        success: false,
        error: OFFLINE_CONFIG_ERROR_MESSAGE,
        isNetworkError: true,
      };
    }
    return {
      success: false,
      error: `同期設定の取得中にエラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * GAS Web App との通信ヘルパー (CORS プリフライト回避のため text/plain で POST)
 */
async function postToGas<TRequest, TResponse>(gasUrl: string, payload: TRequest): Promise<TResponse> {
  if (isOfflineOrNetworkError()) {
    throw new Error(OFFLINE_SYNC_ERROR_MESSAGE);
  }

  let res: Response;
  try {
    res = await fetch(gasUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      throw new Error(OFFLINE_SYNC_ERROR_MESSAGE, { cause: err });
    }
    throw err;
  }

  if (!res.ok) {
    throw new Error(`GAS サーバーとの通信に失敗しました (HTTP ${res.status})`);
  }

  const data = (await res.json()) as TResponse;
  return data;
}

/**
 * GAS との疎通確認 (ping)
 */
export async function testSyncConnection(config: SyncConnectionConfig): Promise<{
  success: boolean;
  response?: PingResponse;
  error?: string;
}> {
  try {
    const res = await postToGas<{ action: string; passphrase: string }, PingResponse>(config.gasUrl, {
      action: 'ping',
      passphrase: config.passphrase,
    });

    if (!res.ok) {
      return {
        success: false,
        error: extractGasErrorMessage(res, '認証に失敗しました（合言葉が違います）'),
      };
    }

    if (res.appIdentifier !== 'sake-collection') {
      return {
        success: false,
        error: `指定されたサーバーは sake-collection 用ではありません (appIdentifier: ${res.appIdentifier})`,
      };
    }

    return { success: true, response: res };
  } catch (err) {
    if (
      isOfflineOrNetworkError(err) ||
      (err instanceof Error && err.message === OFFLINE_SYNC_ERROR_MESSAGE)
    ) {
      return {
        success: false,
        error: OFFLINE_PING_ERROR_MESSAGE,
      };
    }
    return {
      success: false,
      error: `サーバーに接続できませんでした: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export interface ExecuteFullSyncOptions {
  config?: SyncConnectionConfig;
  onProgress?: (progress: SyncProgress) => void;
  /** 明示的な UI 操作から 1 回限り渡される大量削除一時解除トークン（通常・自動同期では渡さない） */
  massDeleteOverrideToken?: string;
}

/**
 * 4フェーズ同期のフル実行オーケストレーター (二重実行排他付き)
 */
export async function executeFullSync(options: ExecuteFullSyncOptions = {}): Promise<SyncResult> {
  if (isSyncInFlight) {
    throw new Error(SYNC_IN_PROGRESS_ERROR_MESSAGE);
  }
  if (destructiveOperationLockCount > 0) {
    throw new Error(DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE);
  }
  isSyncInFlight = true;
  notifySyncState({ inFlight: true });
  let outcome: 'succeeded' | 'failed' = 'failed';
  try {
    const result = await executeFullSyncInternal(options);
    outcome = 'succeeded';
    return result;
  } finally {
    isSyncInFlight = false;
    notifySyncState({ inFlight: false, lastOutcome: outcome });
  }
}

type SyncNotify = (step: SyncStep, message: string, current?: number, total?: number) => void;

type RunGasWithAutoReauth = <
  TRequest extends { passphrase: string },
  TResponse extends { ok: boolean } & GasErrorLike,
>(
  buildPayload: (passphrase: string) => TRequest
) => Promise<TResponse>;

interface LocalSyncContext {
  allBottles: BottleRecord[];
  allPhotoEntries: LocalPhotoSyncEntry[];
  pendingDeletedPhotos: PhotoSyncMeta[];
  consumedBackupRestoreAt: string | undefined;
  isInitialEmptyClient: boolean;
  snapshotBottleUpdatedAt: Record<string, string>;
  sentPendingDeletedPhotos: Array<{ id: string; updatedAt: string }>;
}

interface Phase1SyncMetadataResult {
  validatedBottles: BottleRecord[];
  metaResponse: SyncMetadataResponse;
  reconciled: ReconcilePhotosResult;
}

interface Phase3DownloadPhotosResult {
  validCachedPhotoMap: Map<string, PhotoRecord>;
  downloadedCount: number;
}

/**
 * 同期接続設定を解決する（明示指定 → IndexedDB → 自動取得の順）
 */
async function resolveSyncConnectionConfig(
  options: ExecuteFullSyncOptions,
  notify: SyncNotify
): Promise<SyncConnectionConfig> {
  notify('resolving_config', '同期設定を確認中...');
  let config = options.config;
  if (!config) {
    config = (await getSyncConfig()) ?? undefined;
  }
  if (!config) {
    const autoRes = await fetchAutoSyncConfig();
    if (autoRes.success && autoRes.config) {
      config = autoRes.config;
    } else if (autoRes.isNetworkError) {
      notify('error', OFFLINE_SYNC_ERROR_MESSAGE);
      throw new Error(OFFLINE_SYNC_ERROR_MESSAGE);
    }
  }

  if (!config || !config.gasUrl || !config.passphrase) {
    const errMsg = '同期設定（GAS URL・合言葉）が未設定です。「同期設定」から入力してください。';
    notify('error', errMsg);
    throw new Error(errMsg);
  }

  return config;
}

/**
 * UNAUTHORIZED 時 1 回自動設定再取得付きの GAS 呼び出しラッパーを生成する
 */
function createGasCaller(
  initialConfig: SyncConnectionConfig,
  notify: SyncNotify
): RunGasWithAutoReauth {
  let resolvedConfig = initialConfig;
  let hasRetriedAutoConfig = false;

  const runGasStep = async <TRequest, TResponse>(payload: TRequest): Promise<TResponse> => {
    try {
      return await postToGas<TRequest, TResponse>(resolvedConfig.gasUrl, payload);
    } catch (err) {
      if (err instanceof Error && err.message === OFFLINE_SYNC_ERROR_MESSAGE) {
        notify('error', OFFLINE_SYNC_ERROR_MESSAGE);
      }
      throw err;
    }
  };

  return async <
    TRequest extends { passphrase: string },
    TResponse extends { ok: boolean } & GasErrorLike,
  >(
    buildPayload: (passphrase: string) => TRequest
  ): Promise<TResponse> => {
    const firstRes = await runGasStep<TRequest, TResponse>(buildPayload(resolvedConfig.passphrase));
    if (
      !firstRes.ok &&
      firstRes.errorCode === 'UNAUTHORIZED' &&
      resolvedConfig.source === 'auto' &&
      !hasRetriedAutoConfig
    ) {
      hasRetriedAutoConfig = true;
      const autoRes = await fetchAutoSyncConfig();
      if (autoRes.isNetworkError) {
        notify('error', OFFLINE_SYNC_ERROR_MESSAGE);
        throw new Error(OFFLINE_SYNC_ERROR_MESSAGE);
      }
      if (!autoRes.success) {
        const errMsg = `${extractGasErrorMessage(firstRes, '認証に失敗しました（合言葉が正しくありません）')}（設定自動再取得失敗: ${autoRes.error ?? '不明なエラー'}）`;
        notify('error', errMsg);
        throw new SyncError(errMsg, firstRes.errorCode);
      }
      if (autoRes.config) {
        const changed =
          autoRes.config.passphrase !== resolvedConfig.passphrase ||
          autoRes.config.gasUrl !== resolvedConfig.gasUrl;
        if (changed) {
          resolvedConfig = autoRes.config;
          return runGasStep<TRequest, TResponse>(buildPayload(resolvedConfig.passphrase));
        }
      }
    }
    return firstRes;
  };
}

/**
 * ローカル同期前のガード検証・M1 クロックスキュー補正・S2 スナップショット構築を行う
 */
async function prepareLocalSyncContext(
  runGasWithAutoReauth: RunGasWithAutoReauth,
  notify: SyncNotify
): Promise<LocalSyncContext> {
  notify('checking_guards', 'ローカルデータの状態を確認中...');
  let allBottles = await getAllBottles(true); // 論理削除含む全件
  let allPhotoEntries = await getAllPhotoSyncEntries();
  const isSampleLoaded = Boolean(await getMeta<boolean>('isSampleDataLoaded'));

  if (hasSampleDataRecords(allBottles) || isSampleLoaded) {
    const errMsg = 'サンプルデータが読み込まれています。『全データを削除して初期化』してから同期してください';
    notify('error', errMsg);
    throw new Error(errMsg);
  }

  let pendingDeletedPhotos = await getPendingDeletedPhotos();

  // M1: バックアップ復元直後の同期では ping で serverTime を確認し、端末時計遅れを補正する
  const pendingBackupRestoreAt = await getMeta<string>('pendingBackupRestoreAt');
  let consumedBackupRestoreAt: string | undefined;
  if (typeof pendingBackupRestoreAt === 'string' && pendingBackupRestoreAt.length > 0) {
    const pingRes = await runGasWithAutoReauth<{ action: string; passphrase: string }, PingResponse>(
      (passphrase) => ({
        action: 'ping',
        passphrase,
      })
    );
    if (!pingRes.ok) {
      const errMsg = extractGasErrorMessage(pingRes, 'サーバー時刻の確認に失敗しました');
      notify('error', errMsg);
      throw new SyncError(errMsg, pingRes.errorCode);
    }

    consumedBackupRestoreAt = pendingBackupRestoreAt;
    if (pingRes.serverTime) {
      const serverMs = Date.parse(pingRes.serverTime);
      const restoreMs = Date.parse(pendingBackupRestoreAt);
      if (Number.isFinite(serverMs) && (!Number.isFinite(restoreMs) || serverMs >= restoreMs)) {
        const bumpedIso = new Date(serverMs + 1000).toISOString();
        await bumpLocalRecordsUpdatedAt(bumpedIso);
        consumedBackupRestoreAt = bumpedIso;
        allBottles = await getAllBottles(true);
        allPhotoEntries = await getAllPhotoSyncEntries();
        pendingDeletedPhotos = await getPendingDeletedPhotos();
      }
    }
  }

  const isInitialEmptyClient = allBottles.length === 0 && pendingDeletedPhotos.length === 0;

  const snapshotBottleUpdatedAt: Record<string, string> = {};
  for (const b of allBottles) {
    snapshotBottleUpdatedAt[b.id] = b.updatedAt;
  }
  const sentPendingDeletedPhotos = pendingDeletedPhotos.map((p) => ({
    id: p.id,
    updatedAt: p.updatedAt,
  }));

  return {
    allBottles,
    allPhotoEntries,
    pendingDeletedPhotos,
    consumedBackupRestoreAt,
    isInitialEmptyClient,
    snapshotBottleUpdatedAt,
    sentPendingDeletedPhotos,
  };
}

function mergePendingRemotePhotosForSync(
  bottles: readonly BottleRecord[],
  pendingRemotePhotos: PendingRemotePhotosMap
): BottleRecord[] {
  if (Object.keys(pendingRemotePhotos).length === 0) {
    return [...bottles];
  }

  return bottles.map((b) => {
    if (b.deleted) {
      return b;
    }
    const pending = Object.prototype.hasOwnProperty.call(pendingRemotePhotos, b.id)
      ? pendingRemotePhotos[b.id]
      : undefined;
    if (!pending || pending.photoIds.length === 0) {
      return b;
    }

    const mergedPhotoIds = Array.from(new Set([...b.photoIds, ...pending.photoIds]));
    const hasValidLocalPrimary =
      b.primaryPhotoId !== null && mergedPhotoIds.includes(b.primaryPhotoId);
    const fallbackPrimary =
      pending.primaryPhotoId !== null && mergedPhotoIds.includes(pending.primaryPhotoId)
        ? pending.primaryPhotoId
        : null;
    const mergedPrimaryPhotoId = hasValidLocalPrimary
      ? b.primaryPhotoId
      : resolveEffectivePrimaryPhotoId(mergedPhotoIds, fallbackPrimary);

    return {
      ...b,
      photoIds: mergedPhotoIds,
      primaryPhotoId: mergedPrimaryPhotoId,
    };
  });
}

/**
 * Phase 1 送信前にローカルボトル配列を検証し、必要時のみ削除済みトームストーンの任意項目を限定修復する
 * アクティブボトルや必須骨格が不正な場合は GAS 通信前に SyncError('LOCAL_BOTTLE_INVALID') で停止する
 */
function validateAndPrepareBottlesForSync(
  bottles: readonly BottleRecord[],
  notify: SyncNotify
): BottleRecord[] {
  const prepared: BottleRecord[] = [];
  for (let i = 0; i < bottles.length; i++) {
    const bottle = bottles[i]!;
    const valRes = validateBottleRecord(bottle, i);
    if (valRes.success) {
      prepared.push(valRes.data);
      continue;
    }

    if (bottle.deleted) {
      const repaired = sanitizeCorruptedDeletedBottleForSync(bottle);
      const repairedRes = validateBottleRecord(repaired, i);
      if (repairedRes.success) {
        prepared.push(repairedRes.data);
        continue;
      }

      const errMsg = `削除済みレコードが破損しているため同期を中止しました（${repairedRes.error}）。必要な未同期データを控えたうえで、「データ管理」＞「全データを削除して初期化」を実行し、クラウドから再同期してください。`;
      notify('error', errMsg);
      throw new SyncError(errMsg, 'LOCAL_BOTTLE_INVALID');
    }

    const rawName = typeof bottle.name === 'string' ? bottle.name.trim() : '';
    const bottleLabel = rawName.length > 0 ? rawName : String(bottle.id ?? `#${i + 1}`);
    const statusLabel =
      typeof bottle.status === 'string' && Object.hasOwn(STATUS_LABELS, bottle.status)
        ? STATUS_LABELS[bottle.status]
        : String(bottle.status);
    const errMsg = `端末内のボトル「${bottleLabel}」（状態: ${statusLabel}）のデータに不正な値があるため同期を中止しました（${valRes.error}）。該当ボトルの編集画面を開いて該当項目（日付・ヴィンテージ年等）を修正保存したあと、再度同期してください。`;
    notify('error', errMsg);
    throw new SyncError(errMsg, 'LOCAL_BOTTLE_INVALID');
  }
  return prepared;
}

/**
 * Phase 1: メタデータ同期（sync_metadata）・R-S1 受信ボトル厳密検証・写真双方向整合正規化
 */
async function runPhase1SyncMetadata(
  runGasWithAutoReauth: RunGasWithAutoReauth,
  localCtx: LocalSyncContext,
  notify: SyncNotify,
  massDeleteOverrideToken?: string
): Promise<Phase1SyncMetadataResult> {
  notify('phase1_metadata', 'ボトル情報を同期中...');
  const localPhotoMetas: PhotoSyncMeta[] = localCtx.allPhotoEntries.map(toPhotoSyncMeta);
  const pendingRemotePhotos = await getPendingRemotePhotos();
  const mergedBottlesForSync = mergePendingRemotePhotosForSync(
    localCtx.allBottles,
    pendingRemotePhotos
  );
  const bottlesForSync = validateAndPrepareBottlesForSync(mergedBottlesForSync, notify);
  const overrideToken =
    typeof massDeleteOverrideToken === 'string' && massDeleteOverrideToken.trim().length > 0
      ? massDeleteOverrideToken.trim()
      : undefined;

  const metaResponse = await runGasWithAutoReauth<SyncMetadataRequest, SyncMetadataResponse>(
    (passphrase) => ({
      action: 'sync_metadata',
      passphrase,
      isInitialEmptyClient: localCtx.isInitialEmptyClient,
      bottles: bottlesForSync,
      photoMetas: localPhotoMetas,
      pendingDeletedPhotos: localCtx.pendingDeletedPhotos,
      ...(overrideToken ? { massDeleteOverrideToken: overrideToken } : {}),
    })
  );

  if (!metaResponse.ok) {
    const errMsg = extractGasErrorMessage(metaResponse, 'メタデータの同期に失敗しました');
    notify('error', errMsg);
    throw new SyncError(errMsg, metaResponse.errorCode);
  }

  if (!Array.isArray(metaResponse.bottles) || !Array.isArray(metaResponse.photoMetas)) {
    const errMsg = 'サーバーから受信したメタデータの形式が不正です';
    notify('error', errMsg);
    throw new Error(errMsg);
  }

  // 受信したボトルレコードの厳密スキーマ検証 (fail-closed)
  const validatedBottles: BottleRecord[] = [];
  for (let i = 0; i < metaResponse.bottles.length; i++) {
    const valRes = validateBottleRecord(metaResponse.bottles[i], i);
    if (!valRes.success) {
      const errMsg = `受信したボトルレコードが不正です: ${valRes.error}`;
      notify('error', errMsg);
      throw new Error(errMsg);
    }
    validatedBottles.push(valRes.data);
  }

  // 受信した写真メタデータの厳密スキーマ検証 (fail-closed)
  const validatedPhotoMetas: PhotoSyncMeta[] = [];
  for (let i = 0; i < metaResponse.photoMetas.length; i++) {
    const valRes = validatePhotoSyncMeta(metaResponse.photoMetas[i], i);
    if (!valRes.success) {
      const errMsg = `受信した写真メタデータが不正です: ${valRes.error}`;
      notify('error', errMsg);
      throw new SyncError(errMsg, 'INVALID_REMOTE_METADATA');
    }
    validatedPhotoMetas.push(valRes.data);
  }

  // 受信したボトル・写真メタ間の相互参照整合と ID 一意性の検証 (fail-closed)
  const integrityRes = validateSyncMetadataPhotoIntegrity(validatedBottles, validatedPhotoMetas);
  if (!integrityRes.success) {
    const errMsg = `受信したメタデータの写真整合性が不正です: ${integrityRes.error}`;
    notify('error', errMsg);
    throw new SyncError(errMsg, 'INVALID_REMOTE_METADATA');
  }

  // クライアント側ドメイン計算で双方向整合性を正規化
  const reconciled = reconcilePhotosWithBottles({
    mergedBottles: validatedBottles,
    localPhotos: localCtx.allPhotoEntries,
    remotePhotoMetas: validatedPhotoMetas,
    pendingDeletedPhotos: localCtx.pendingDeletedPhotos,
  });

  // contentHash 重複排除で確定した driveFileId があればローカル IndexedDB に即時保存
  for (const [photoId, deduplicatedId] of Object.entries(reconciled.deduplicatedDriveFileIds)) {
    await updatePhotoDriveFileId(photoId, deduplicatedId, metaResponse.syncedAt);
  }

  return {
    validatedBottles,
    metaResponse,
    reconciled,
  };
}

/**
 * Phase 2: 未送信写真の分割アップロード（1 枚ずつ・即時 driveFileId 保存）
 */
async function runPhase2UploadPhotos(
  runGasWithAutoReauth: RunGasWithAutoReauth,
  phase1Result: Phase1SyncMetadataResult,
  localCtx: LocalSyncContext,
  notify: SyncNotify
): Promise<number> {
  const { metaResponse, reconciled } = phase1Result;
  const serverRequestedUploadIds = new Set<string>(metaResponse.photosToUpload ?? []);
  const localDataUrlPhotoIds = new Set<string>(
    localCtx.allPhotoEntries.filter((p) => p.hasLocalData).map((p) => p.id)
  );
  const photosToUpload = Array.from(
    new Set([
      ...reconciled.photosToUpload,
      ...Array.from(serverRequestedUploadIds).filter((id) => localDataUrlPhotoIds.has(id)),
    ])
  ).sort();
  let uploadedCount = 0;

  if (photosToUpload.length > 0) {
    notify('phase2_upload', `写真を送信中 (0/${photosToUpload.length})...`, 0, photosToUpload.length);

    for (let i = 0; i < photosToUpload.length; i++) {
      const pid = photosToUpload[i];
      if (!pid) continue;

      const photoRecord = await getPhoto(pid);
      if (!photoRecord) {
        continue;
      }

      // 重複排除等で既に driveFileId が確定している場合はアップロード不要 (サーバー要求時は再アップロード)
      if (photoRecord.driveFileId && !serverRequestedUploadIds.has(pid)) {
        continue;
      }

      const uploadRes = await runGasWithAutoReauth<UploadPhotoRequest, UploadPhotoResponse>(
        (passphrase) => ({
          action: 'upload_photo',
          passphrase,
          photo: photoRecord,
        })
      );

      if (!uploadRes.ok || !uploadRes.driveFileId) {
        const errMsg = extractGasErrorMessage(uploadRes, `写真 (${pid}) のアップロードに失敗しました`);
        notify('error', errMsg);
        throw new SyncError(errMsg, uploadRes.errorCode);
      }

      // 1枚成功するごとにローカル IndexedDB に即時保存 (レジューム対応)
      await updatePhotoDriveFileId(pid, uploadRes.driveFileId);
      uploadedCount++;

      notify(
        'phase2_upload',
        `写真を送信中 (${i + 1}/${photosToUpload.length})...`,
        i + 1,
        photosToUpload.length
      );
    }
  }

  return uploadedCount;
}

/**
 * Phase 3: 不足写真の分割ダウンロード（キャッシュ検証・最大 3 枚チャンク・厳密検証）
 */
async function runPhase3DownloadPhotos(
  runGasWithAutoReauth: RunGasWithAutoReauth,
  phase1Result: Phase1SyncMetadataResult,
  notify: SyncNotify
): Promise<Phase3DownloadPhotosResult> {
  const { metaResponse, reconciled } = phase1Result;
  const photosToDownload = reconciled.photosToDownload;
  let downloadedCount = 0;

  // リモートメタデータマップ (contentHash, bottleId, driveFileId 照合用)
  const remoteMetaMap = new Map<string, PhotoSyncMeta>(
    metaResponse.photoMetas.map((m) => [m.id, m])
  );

  // 既存のダウンロードキャッシュ (途中失敗時のレジューム用) の精査
  const cachedPhotos = await getSyncDownloadCache();
  const validCachedPhotoMap = new Map<string, PhotoRecord>();
  let hasDiscardedCache = false;

  const photosToDownloadSet = new Set(photosToDownload);

  for (const cp of cachedPhotos) {
    const meta = remoteMetaMap.get(cp.id);
    const isTarget = photosToDownloadSet.has(cp.id);
    const isMetaMatch =
      meta !== undefined &&
      meta.contentHash === cp.contentHash &&
      meta.bottleId === cp.bottleId &&
      meta.driveFileId === cp.driveFileId;

    if (isTarget && isMetaMatch) {
      validCachedPhotoMap.set(cp.id, cp);
    } else {
      // 今回のダウンロード対象外、または contentHash / bottleId / driveFileId が不一致のキャッシュは破棄
      hasDiscardedCache = true;
    }
  }

  // 不一致・不要なキャッシュが存在した場合はキャッシュストアを健全化
  if (hasDiscardedCache) {
    await setSyncDownloadCache(Array.from(validCachedPhotoMap.values()));
  }

  // まだダウンロードしていない写真 ID (キャッシュ不一致で破棄されたものを含む)
  const pendingDownloadIds = photosToDownload.filter((id) => !validCachedPhotoMap.has(id));

  if (photosToDownload.length > 0) {
    const alreadyCachedCount = photosToDownload.length - pendingDownloadIds.length;
    downloadedCount = alreadyCachedCount;

    notify(
      'phase3_download',
      `写真を受信中 (${downloadedCount}/${photosToDownload.length})...`,
      downloadedCount,
      photosToDownload.length
    );

    const CHUNK_SIZE = 3;
    for (let i = 0; i < pendingDownloadIds.length; i += CHUNK_SIZE) {
      const chunkIds = pendingDownloadIds.slice(i, i + CHUNK_SIZE);

      const downloadRes = await runGasWithAutoReauth<DownloadPhotosRequest, DownloadPhotosResponse>(
        (passphrase) => ({
          action: 'download_photos',
          passphrase,
          photoIds: chunkIds,
        })
      );

      if (!downloadRes.ok || !Array.isArray(downloadRes.photos)) {
        const errMsg = extractGasErrorMessage(downloadRes, '写真のダウンロードに失敗しました');
        notify('error', errMsg);
        throw new SyncError(errMsg, downloadRes.errorCode);
      }

      // 受信した写真の厳密検証
      const validatedPhotos: PhotoRecord[] = [];
      for (const p of downloadRes.photos) {
        const valRes = validatePhotoRecord(p);
        if (!valRes.success) {
          const errMsg = `受信した写真レコードが不正です: ${valRes.error}`;
          notify('error', errMsg);
          throw new Error(errMsg);
        }
        validatedPhotos.push(valRes.data);
        validCachedPhotoMap.set(valRes.data.id, valRes.data);
      }

      // チャンク成功ごとにキャッシュへ保存 (レジューム用)
      await saveSyncDownloadCache(validatedPhotos);
      downloadedCount += validatedPhotos.length;

      notify(
        'phase3_download',
        `写真を受信中 (${downloadedCount}/${photosToDownload.length})...`,
        downloadedCount,
        photosToDownload.length
      );
    }
  }

  return {
    validCachedPhotoMap,
    downloadedCount,
  };
}

/**
 * Phase 4: ダウンロード完結確認と単一トランザクションでのアトミック確定コミット
 */
async function runPhase4CommitSync(
  phase1Result: Phase1SyncMetadataResult,
  validCachedPhotoMap: Map<string, PhotoRecord>,
  localCtx: LocalSyncContext,
  notify: SyncNotify
): Promise<{ hasPendingLocalChanges: boolean; warnings: string[] }> {
  const { validatedBottles, metaResponse, reconciled } = phase1Result;
  const photosToDownload = reconciled.photosToDownload;

  notify('phase4_commit', 'データを確定中...');

  // 確定対象は今回の photosToDownload に含まれる写真だけに絞る
  const finalPhotosToUpsert: PhotoRecord[] = [];
  for (const pid of photosToDownload) {
    const photo = validCachedPhotoMap.get(pid);
    if (!photo) {
      const errMsg = `不足写真のダウンロードが不完全です (photoId: ${pid})`;
      notify('error', errMsg);
      throw new Error(errMsg);
    }
    finalPhotosToUpsert.push(photo);
  }

  const commitOut = await commitSyncResultToDb({
    bottles: validatedBottles,
    photosToPurge: reconciled.photosToPurgeFromLocal,
    photosToUpsert: finalPhotosToUpsert,
    syncedAtIso: metaResponse.syncedAt,
    snapshotBottleUpdatedAt: localCtx.snapshotBottleUpdatedAt,
    sentPendingDeletedPhotos: localCtx.sentPendingDeletedPhotos,
    consumedBackupRestoreAt: localCtx.consumedBackupRestoreAt,
  });

  const warnings: string[] = [];
  if (reconciled.missingRemotePhotoIds.length > 0) {
    warnings.push(
      `他端末で送信未完了の写真が ${reconciled.missingRemotePhotoIds.length}枚あったため、該当写真を除いて同期しました。元の端末で再度同期すると写真が反映されます。`
    );
  }

  return {
    hasPendingLocalChanges: commitOut.hasPendingLocalChanges,
    warnings,
  };
}

async function executeFullSyncInternal(options: ExecuteFullSyncOptions): Promise<SyncResult> {
  const { onProgress, massDeleteOverrideToken } = options;

  const notify: SyncNotify = (step, message, current, total) => {
    if (onProgress) {
      onProgress({ step, message, current, total });
    }
  };

  // 1. 同期接続設定の解決と GAS 呼び出しラッパー初期化
  const initialConfig = await resolveSyncConnectionConfig(options, notify);
  const runGasWithAutoReauth = createGasCaller(initialConfig, notify);

  // 2. ローカルガード検証・M1 補正・S2 スナップショット構築
  const localCtx = await prepareLocalSyncContext(runGasWithAutoReauth, notify);

  // 3. Phase 1〜4 順次実行
  const phase1Result = await runPhase1SyncMetadata(
    runGasWithAutoReauth,
    localCtx,
    notify,
    massDeleteOverrideToken
  );
  const uploadedCount = await runPhase2UploadPhotos(
    runGasWithAutoReauth,
    phase1Result,
    localCtx,
    notify
  );
  const { validCachedPhotoMap, downloadedCount } = await runPhase3DownloadPhotos(
    runGasWithAutoReauth,
    phase1Result,
    notify
  );
  const { hasPendingLocalChanges, warnings } = await runPhase4CommitSync(
    phase1Result,
    validCachedPhotoMap,
    localCtx,
    notify
  );

  notify('completed', '同期が完了しました');

  return {
    success: true,
    syncedAt: phase1Result.metaResponse.syncedAt,
    uploadedCount,
    downloadedCount,
    hasPendingLocalChanges,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

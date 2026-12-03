# sake-collection 自動同期 設計書

作成日: 2026-12-02  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
開発ゲート区分: **重**（`AGENTS.md` §4：同期に関わる新機能。要件確認→設計確定→PR 実装→`npm run verify` exit 0→2 者レビュー→マージ）  
参照正本: [AGENTS.md](../../AGENTS.md) ／ [全体設計書](../architecture.md) ／ [要件定義書](../requirements.md) ／ [ステップ3・4設計書](step3-4-design.md) ／ [公開・運用手順](../step4-operations.md)

> [!NOTE]
> 本設計は PR #66（`9673c23`）・PR #67（`afbd899`）で実装・マージ済みです。以下は導入時の履歴記録であり、現行仕様の正本は [docs/architecture.md](../architecture.md) を参照してください。

---

## 1. 目的・決定済み仕様・不変条件

### 1.1 目的

本機能導入前の `sake-collection` は手動同期（「今すぐ同期」ボタンおよび空端末復元バナー）のみを提供しており、ユーザーが変更のたびに同期操作を覚えている必要があった。  
ローカルファーストの原則と既存の同期基盤を維持したまま、ユーザーが意識せずに端末間で最新状態が保たれる**低頻度の自動同期**を導入する。

### 1.2 決定済みの同期頻度とトリガー（確定・再検討しないこと）

以下は決定済みの仕様であり、設計・実装を通じて変更・再検討しない。

1. **起動時・フォアグラウンド復帰時の自動同期**：
   - 前回同期から **1 時間（3,600,000 ms）以上** 空いているときだけ行う。
   - 未送信の変更があれば **Push**、なければ **Pull** を行う（いずれも既存の 4 フェーズ双方向同期 `executeFullSync()` を再利用して実現する。詳細は §3.1）。
2. **送信側の主トリガー**：
   - 未同期の変更がある状態（`dirty`）で、アプリがバックグラウンドへ移行したとき（`visibilitychange` で `document.visibilityState === 'hidden'`）に **Push** を行う。
   - このトリガーは「前回同期から 1 時間経過」を待たずに実行する（未送信変更がない場合は実行しない）。
3. **明示的に入れないもの**：
   - 30 秒スロットルやデバウンスタイマー
   - 変更直後の即時 Push

### 1.3 変えてはいけないこと（不変条件）

- **同期プロトコル・データ形式・GAS は完全不変**：
  - `gas/Code.gs`、`functions/api/sync-config.ts`、`src/types/sake.ts`、`src/domain/syncMerge.ts`、`src/domain/validation.ts` の同期プロトコルおよび `BottleRecord` / `PhotoRecord` / `BackupData` のデータ構造は変更しない。
  - IndexedDB スキーマバージョン（`DB_VERSION = 1`）および 3 ストア構成（`bottles` / `photos` / `meta`）は変更しない。
- **保存先と保存の意味論は不変**：
  - 正本は端末内 IndexedDB、同期先は本人専用 Google Sheets / Google Drive という位置づけを維持する。
  - 既存の LWW マージ、論理削除、空端末保護、サンプルデータ混入防止ガード、バックアップ復元時のクロックスキュー補正（M1）、同期中ローカル編集の保護（S2）、途中中断レジューム（Phase 2 / Phase 3）の意味論を一切壊さない。
- **新規の同期経路は作らない**：
  - 自動同期は必ず既存の `src/services/syncService.ts` の `executeFullSync()` を再利用する。Pull 専用エンドポイントや軽量 POST 経路などを新設しない。
- **手動同期 UI はすべて残す**：
  - データ管理タブ（`SyncSection`）の「今すぐ同期」ボタン・進捗表示・最終同期日時・同期接続設定・接続テスト（`ping`）、および空端末バナー（`EmptyCollectionBanner`）の復元操作はすべて維持する。
- **UI をブロックしない**：
  - 自動同期の実行中・失敗時にローディング画面へ切り替えたり、モーダルや操作ブロック・割り込みアラートを出したりしない。
- **先行アプリとの完全分離・品質検証規律**：
  - `npm run verify`（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）が exit 0 であること。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 明示的 `any` は禁止。

### 1.4 今回のスコープ外

- 定期ポーリング（`setInterval` 等）や `online` イベント単独での即時 Push
- `pagehide` / `beforeunload` / `navigator.sendBeacon` / `fetch(..., { keepalive: true })` による終了時送信（GAS 向け JSON は 64KB 制限を超え得るため非採用）
- Service Worker の Background Sync API（iOS Safari 非対応かつ認証・プロトコル経路を増やすため非採用）
- Web Locks API 等によるブラウザ複数タブ間の厳密排他（単一タブ内は `isSyncInFlight` で厳密排他し、複数タブ同時実行時は既存同期プロトコルの LWW マージ＋冪等性でデータ整合性を担保する）
- 自動同期の ON/OFF トグルや間隔カスタマイズ UI

---

## 2. トリガーと状態管理の設計

### 2.1 トリガー一覧と発火マトリクス

| トリガー | 発火契機 | 1 時間経過条件 | `dirty === true`（未送信変更あり） | `dirty === false`（未送信変更なし） | 実行する同期 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **`startup`** | アプリ初回読み込み完了時（`useCollection.isLoading` が `false` になった初回 1 回） | **必須**（未同期含む） | 実行（意図: `push`） | 実行（意図: `pull`） | `executeFullSync()` |
| **`foreground`** | `document` の `visibilitychange` で `visibilityState === 'visible'` へ遷移時 | **必須**（未同期含む） | 実行（意図: `push`） | 実行（意図: `pull`） | `executeFullSync()` |
| **`background`** | `document` の `visibilitychange` で `visibilityState === 'hidden'` へ遷移時 | **不要** | 実行（意図: `push`） | **スキップ**（`not_dirty`） | `executeFullSync()` |
| **手動同期（既存）** | 「今すぐ同期」ボタン / 空端末バナー押下 | 不要 | 実行 | 実行 | `executeFullSync()` |

※ `startup` と `foreground` で前回同期から 1 時間未満の場合は、`dirty` の有無にかかわらずスキップ（`interval_not_elapsed`）する。未送信の変更は次の `background` 移行時、または 1 時間経過後の起動・復帰時、あるいは手動同期時に送信される。

### 2.2 `dirty` 判定の方法（永続化方式と根拠）

#### 採用方式：IndexedDB `meta` ストアの `syncDirty` フラグ＋既存メタによるフォールバック

IndexedDB の既存 `meta` ストア（`DB_VERSION = 1` のまま）に、端末ローカルの未送信変更フラグ `key: 'syncDirty'`（`value: boolean`）を永続化する。

#### なぜ `max(updatedAt) > lastSyncAt` の時刻比較を採用しないか

- `lastSyncAt` には GAS サーバー時刻（`metaResponse.syncedAt`）が保存される一方、ローカル編集の `updatedAt` は端末時計（`new Date().toISOString()`）で付与される。
- 端末時計がサーバー時刻より遅れていると、同期直後の編集でも `bottle.updatedAt < lastSyncAt` となり、**未送信変更があるのに `dirty === false` と誤判定される**（クロックスキュー問題）。逆に端末時計が進んでいると、同期直後でも常に `dirty === true` になる。
- そのため、時刻比較ではなく**ローカル書き込みトランザクションに連動した明示的フラグ**で管理する。

#### `syncDirty` を立てる箇所（すべて同一 IndexedDB トランザクション内で原子的に記録）

ストレージ層のすべてのローカル書き込み関数で、実データの更新と同一トランザクション内で `meta` ストアに `{ key: 'syncDirty', value: true, updatedAt: nowIso }` を書き込む。これにより、書き込み成功後にアプリが強制終了しても `dirty` 状態が失われない。

| 対象関数（ファイル） | `syncDirty` の更新条件 |
| :--- | :--- |
| `saveBottle`（`bottleStore.ts`） | 常に `true` |
| `saveBottles`（`bottleStore.ts`） | `bottles.length > 0` のとき `true` |
| `bulkOpenBottlesInDb`（`bottleStore.ts`） | `result.updatedBottles.length > 0` のときのみ `true`（0 件スキップ時は変更しない） |
| `applyBottleCountAdjustmentInDb`（`bottleStore.ts`） | 追加・更新・削除ボトルのいずれかが 1 件以上のときのみ `true` |
| `deleteBottle`（`bottleStore.ts`） | 対象ボトルが存在し論理削除したときのみ `true` |
| `saveBottleWithPhotos`（`bottleStore.ts`） | 常に `true` |
| `saveBottlesBatchWithPhotos`（`bottleStore.ts`） | ボトル・新規写真・クローン写真のいずれかが 1 件以上のとき `true`（実装では参照済み実保存写真枚数 `savedNewPhotoCount > 0` を含め判定） |
| `savePhoto` / `savePhotos`（`photoStore.ts`） | 1 件以上保存したとき `true`（将来の呼び出し漏れ防止） |
| `importBackupData`（`backupStorage.ts`） | 復元データにサンプルデータが含まれない場合 `true`（含む場合は `false`） |
| `loadSampleData`（`backupStorage.ts`） | `false` に明示設定（実装では `pendingBackupRestoreAt` も併せて削除。サンプルデータは同期禁止対象） |
| `clearDatabase`（`backupStorage.ts`） | `meta` ストア全クリアにより未設定（`false` 扱い） |

#### `syncDirty` をクリアする箇所（同期中ローカル編集の保護を含む）

`commitSyncResultToDb`（`src/storage/syncStorage.ts`、Phase 4 単一トランザクション）内で、`syncDirty` の更新を確定する。

- 既存の S2 機構により、`commitSyncResultToDb` は同期開始時のスナップショット（`snapshotBottleUpdatedAt` / `sentPendingDeletedPhotos`）とコミット時点のローカル状態を比較し、同期中に発生したローカル編集・新規登録・写真削除予約を検知して `hasPendingLocalChanges` を算出している。
- これに加え、同期中に別のバックアップ復元が行われたケース（`meta.pendingBackupRestoreAt` が `consumedBackupRestoreAt` と異なる非空文字列のまま残っている場合）も `hasPendingLocalChanges = true` に含める。
- コミット時の `syncDirty` 決定ルール：
  - `hasPendingLocalChanges === false` → `syncDirty = false` にクリアする。
  - `hasPendingLocalChanges === true` → `syncDirty = true` を**保持**する（同期中に追加された変更を次回同期へ確実に引き継ぐ）。
- 手動同期も自動同期も必ず `commitSyncResultToDb` を通るため、手動同期が成功した際も `syncDirty` は一貫してクリアされる。

#### 読み取り時の実効 dirty 判定（後方互換フォールバック）

```ts
// src/storage/syncStorage.ts
export async function hasUnsyncedLocalChanges(): Promise<boolean>
```

以下のいずれかが真のとき `true` を返す：
1. `meta.syncDirty === true`
2. `meta.pendingDeletedPhotos` が 1 件以上存在する
3. `meta.pendingBackupRestoreAt` が非空文字列として存在する

※ 2・3 を含めることで、自動同期導入前に作成された削除予約やバックアップ復元済み状態からのアップグレード直後でも取りこぼしを防ぐ。また、自動同期導入前に行われた通常のボトル編集については、`lastSyncAt` から 1 時間経過していれば起動時・フォアグラウンド復帰時の `executeFullSync()` により自動で同期される。

### 2.3 前回同期時刻の保持場所と 1 時間経過判定

- **保持場所**：既存の IndexedDB `meta` ストアの `key: 'lastSyncAt'`（`getLastSyncAt()`）をそのまま再利用する。`localStorage` 等に別管理しない。
- **更新タイミング**：`commitSyncResultToDb()`（Phase 4 アトミックコミット成功時）のみ。手動同期・自動同期のどちらが成功しても `lastSyncAt` が更新されるため、手動同期直後に自動同期が重複発火することはない。
- **1 時間経過の判定規則**（`AUTO_SYNC_INTERVAL_MS = 60 * 60 * 1000 = 3_600_000`）：
  - `lastSyncAt === null` または `Date.parse(lastSyncAt)` が `NaN` の場合 → **経過済み（`true`）**とみなす（初回未同期端末）。
  - `nowMs - Date.parse(lastSyncAt) >= AUTO_SYNC_INTERVAL_MS` の場合 → **経過済み（`true`）**。
  - `nowMs - Date.parse(lastSyncAt) < AUTO_SYNC_INTERVAL_MS` の場合（端末時計がわずかに遅れて負値になった場合を含む） → **未経過（`false`）**。

### 2.4 自動同期の前提条件ガード

自動同期はユーザーの明示操作なしに裏で実行されるため、無駄な通信やエラー発生を防ぐ目的で以下の前提条件を事前チェックする。満たさない場合は静かにスキップする。

1. **排他**：現在同期が実行中でないこと（`!isSyncInProgress()`）。
2. **オンライン**：`navigator.onLine !== false` であること。
3. **接続設定済み**：端末内 `meta.syncConfig` に有効な `gasUrl` と `passphrase` が保存済みであること。
   - **理由**：ローカル開発環境（`/api/sync-config` が存在しない）や同期未設定端末での不要な 404 リクエスト、および空端末で「サンプルデータを読み込む」操作中に裏で自動復元が競合する事故を防ぐため。一度でも手動同期（空端末復元含む）またはデータ管理タブでの自動取得が完了していれば `syncConfig` が保存され、以降は自動で動作する。
4. **サンプルデータ未読み込み**：`meta.isSampleDataLoaded !== true` であること（サンプルデータ混入防止ガードで毎回失敗するのを事前に回避する）。
5. **失敗後クールダウン外**：直前の自動同期失敗から `AUTO_SYNC_FAILURE_COOLDOWN_MS`（5 分）未満でないこと（詳細は §2.6）。

### 2.5 二重実行の防止と手動同期との共存

排他制御の唯一の真実の源（Single Source of Truth）は、既存の `src/services/syncService.ts` にあるモジュール変数 `isSyncInFlight` とする。

- `syncService.ts` に以下を最小追加する：
  - `isSyncInProgress(): boolean`（現在の `isSyncInFlight` を返す）
  - `subscribeSyncState(listener: (state: SyncRuntimeState) => void): () => void`（`executeFullSync` の開始・終了時に `{ inFlight: boolean, lastOutcome?: 'succeeded' | 'failed' }` を通知）

| 競合パターン | 挙動 | 安全性 |
| :--- | :--- | :--- |
| 自動同期 実行中 ＋ 別の自動同期トリガー発火 | `evaluateAutoSyncDecision` が `in_flight` で即座にスキップ | 二重実行なし。同期中の変更は Phase 4 で `syncDirty = true` が保持され次回送信 |
| 手動同期 実行中 ＋ 自動同期トリガー発火 | `evaluateAutoSyncDecision` が `in_flight` で即座にスキップ | 手動同期を邪魔しない |
| 自動同期 実行中 ＋ ユーザーが手動同期画面を開く | `SyncSection` が `subscribeSyncState` で `inFlight` を検知し、ボタンを一時無効化（同期中表示）。仮に同時実行されても `executeFullSync()` の `isSyncInFlight` が `SYNC_IN_PROGRESS_ERROR_MESSAGE` で確実に弾く | 二重実行なし |
| 自動同期 成功後 ＋ 手動同期画面（`SyncSection`）表示中 | `SyncSection` が完了通知を受けて `getLastSyncAt()` を再読込し、「最終同期」表示を最新化 | 表示の不整合なし |

### 2.6 失敗時の扱いとバックグラウンド中断耐性

- **`dirty` の保持**：
  - `executeFullSync()` がどのフェーズ（設定再取得・ping・Phase 1〜3）で失敗しても、Phase 4（`commitSyncResultToDb`）に到達しないため、**`syncDirty` は `true` のまま保持**され、`lastSyncAt` も更新されない。
  - 次回のトリガー（次のバックグラウンド移行時、1 時間経過後の起動・復帰時、または手動同期時）に再送される。
- **バックグラウンド移行時（`visibilitychange: hidden`）の OS による途中中断への耐性**：
  - モバイルブラウザ / PWA では、バックグラウンド移行直後に OS が通信を中断することがある。
  - 既存の 4 フェーズ同期は Phase 2（1 枚成功ごとに `driveFileId` を即時保存）・Phase 3（チャンクごとに `syncDownloadCache` へ保存）・Phase 4（単一トランザクションで一括確定）により途中中断からのレジュームに対応済みであるため、中断されてもデータ破損は起きず、`syncDirty` が残ったまま次回安全に再開できる。
- **失敗後クールダウン（障害時の連続リトライ嵐防止）**：
  - サーバー一時障害や Access セッション切れの状態でアプリを頻繁に往復した場合、毎回リクエストが失敗し続けるのを防ぐため、`autoSyncService.ts` のメモリ上に `lastFailureAtMs: number | null` を保持し、失敗から **5 分（`AUTO_SYNC_FAILURE_COOLDOWN_MS = 5 * 60 * 1000`）** は自動同期をスキップ（`failure_cooldown`）する。
  - ※ タイマーによる自動リトライは行わない（決定済み仕様どおり）。
  - ページ再読み込み、自動同期成功、または**手動同期成功時**にはクールダウンをリセットする（手動同期自体はクールダウンの影響を受けずいつでも実行可能）。
- **エラー通知方針**：
  - 自動同期の失敗でモーダル・`window.alert`・一覧画面を覆うバナーは出さない（コンソールに控えめな警告ログのみ出力し、`dirty` を保持して次回へ回す）。

### 2.7 UI をブロックしない設計

- 自動同期は完全にバックグラウンドの非同期 Promise として実行し、`useCollection` の `isLoading` を `true` に戻さない。
- 自動同期の完了後に呼ぶ `refresh({ reloadPhotos: true })` は、既存の `useCollection.ts` の仕様どおり初回読み込み後（`hasLoadedOnceRef.current === true`）であれば画面をアンマウントせず、`isRefreshing` のみ更新して差分反映する。
- 自動同期の実行中にユーザーが詳細画面・編集フォーム・本数調整などを操作しても、入力中のドラフトは破棄されず、保存された変更は既存 S2 保護機構で維持された上で `syncDirty = true` が保持される。

---

## 3. 既存の同期処理（`syncService`）の再利用とモジュール構成

### 3.1 新規の同期経路を作らない方針

既存の `executeFullSync()`（`src/services/syncService.ts`）は以下の 4 フェーズを単一オーケストレーターで実行する：

1. Phase 1 (`sync_metadata`)：ローカル全ボトル・写真メタ・`pendingDeletedPhotos` を送信し、GAS 側で LWW マージした結果を受信。
2. Phase 2 (`upload_photo`)：未送信写真がある場合のみ 1 枚ずつアップロード（未送信がなければ **0 リクエストでスキップ**）。
3. Phase 3 (`download_photos`)：不足写真がある場合のみ最大 3 枚チャンクでダウンロード（不足がなければ **0 リクエストでスキップ**）。
4. Phase 4 (`commitSyncResultToDb`)：単一トランザクションで確定し、`lastSyncAt` 更新と `syncDirty` クリアを実行。

したがって、**既存の `executeFullSync()` をそのまま呼び出すだけで**、
- `dirty === true`（Push 意図）のとき：ローカルの変更・写真アップロードがサーバーへ反映され、同時に他端末の変更も取り込まれる。
- `dirty === false`（Pull 意図）のとき：ローカルからの写真アップロードは 0 件でスキップされ、サーバー側の最新変更と不足写真のみが取り込まれる。

新規の同期プロトコル・GAS アクション・通信クライアントを作らないことで、既存の認証・再認証（`UNAUTHORIZED` 時 1 回自動設定再取得）・空端末保護・サンプルデータガード・クロックスキュー補正・レジュームキャッシュを 100% そのまま継承できる。

### 3.2 モジュール責務分担と変更対象ファイル一覧

| レイヤー | ファイル | 変更種別 | 責務 |
| :--- | :--- | :---: | :--- |
| ドメイン（純粋関数） | `src/domain/autoSyncPolicy.ts` | **新規** | 1 時間経過判定・トリガー別実行可否・Push/Pull 分岐・クールダウン判定の純粋関数 |
| ストレージ | `src/storage/syncStorage.ts` | 修正 | `markSyncDirtyInTx`、`getSyncDirtyFlag`、`hasUnsyncedLocalChanges` 追加、`commitSyncResultToDb` での `syncDirty` 更新 |
| ストレージ | `src/storage/bottleStore.ts` | 修正 | 全書き込みトランザクション内で `markSyncDirtyInTx` を呼び出す |
| ストレージ | `src/storage/photoStore.ts` | 修正 | `savePhoto` / `savePhotos` で `markSyncDirtyInTx` を呼び出す |
| ストレージ | `src/storage/backupStorage.ts` | 修正 | `importBackupData` / `loadSampleData` で `syncDirty` を整合更新 |
| ストレージ | `src/storage/db.ts` | 修正 | 新規関数の互換バレル再エクスポート |
| 同期サービス | `src/services/syncService.ts` | 修正（最小） | `isSyncInProgress()` と `subscribeSyncState()` の公開のみ（4 フェーズ本体は不変） |
| 自動同期サービス | `src/services/autoSyncService.ts` | **新規** | 状態収集→`evaluateAutoSyncDecision`→`executeFullSync()` 呼び出し・失敗クールダウン管理 |
| React フック | `src/hooks/useAutoSync.ts` | **新規** | 起動時（初回 1 回）＋`visibilitychange`（`visible` / `hidden`）の登録と完了時 `refresh` 連携 |
| UI 接続 | `src/App.tsx` | 修正（最小） | `useAutoSync` の呼び出しと `refresh` 連携 |
| UI 整合 | `src/components/SyncSection.tsx` | 修正（最小） | `subscribeSyncState` 購読による同期中状態の共有と自動同期完了後の `lastSyncAt` 再読込 |

※ `gas/*`、`functions/*`、`src/types/sake.ts`、`src/domain/syncMerge.ts`、`src/domain/validation.ts`、`src/components/EmptyCollectionBanner.tsx` は変更しない。

### 3.3 主要インターフェース設計

#### 1. 純粋判定ポリシー（`src/domain/autoSyncPolicy.ts`）

```ts
export const AUTO_SYNC_INTERVAL_MS = 60 * 60 * 1000; // 1時間 (3,600,000 ms)
export const AUTO_SYNC_FAILURE_COOLDOWN_MS = 5 * 60 * 1000; // 失敗後クールダウン (5分)

export type AutoSyncTrigger = 'startup' | 'foreground' | 'background';
export type AutoSyncMode = 'push' | 'pull';
export type AutoSyncSkipReason =
  | 'in_flight'
  | 'offline'
  | 'unconfigured'
  | 'sample_data'
  | 'failure_cooldown'
  | 'not_dirty'
  | 'interval_not_elapsed';

export interface AutoSyncEvaluationInput {
  trigger: AutoSyncTrigger;
  nowMs: number;
  isOnline: boolean;
  hasSyncConfig: boolean;
  isSampleDataLoaded: boolean;
  isSyncInFlight: boolean;
  isDirty: boolean;
  lastSyncAtIso: string | null;
  lastFailureAtMs: number | null;
}

export type AutoSyncDecision =
  | { shouldSync: true; trigger: AutoSyncTrigger; mode: AutoSyncMode }
  | { shouldSync: false; trigger: AutoSyncTrigger; reason: AutoSyncSkipReason };

export function isAutoSyncIntervalElapsed(
  lastSyncAtIso: string | null,
  nowMs: number,
  intervalMs: number = AUTO_SYNC_INTERVAL_MS
): boolean;

export function evaluateAutoSyncDecision(
  input: AutoSyncEvaluationInput
): AutoSyncDecision;
```

#### 2. 自動同期オーケストレーター（`src/services/autoSyncService.ts`）

```ts
export type AutoSyncRunResult =
  | { status: 'skipped'; trigger: AutoSyncTrigger; reason: AutoSyncSkipReason }
  | { status: 'synced'; trigger: AutoSyncTrigger; mode: AutoSyncMode; result: SyncResult }
  | { status: 'failed'; trigger: AutoSyncTrigger; mode: AutoSyncMode; error: string };

export interface AutoSyncDependencies {
  now: () => number;
  isOnline: () => boolean;
  isSyncInProgress: () => boolean;
  getSyncConfig: () => Promise<SyncConnectionConfig | null>;
  isSampleDataLoaded: () => Promise<boolean>;
  hasUnsyncedLocalChanges: () => Promise<boolean>;
  getLastSyncAt: () => Promise<string | null>;
  executeFullSync: () => Promise<SyncResult>;
}

export async function triggerAutoSync(
  trigger: AutoSyncTrigger,
  deps?: Partial<AutoSyncDependencies>
): Promise<AutoSyncRunResult>;

export function resetAutoSyncFailureCooldown(): void;
```

※ `syncService.ts` の `executeFullSync` 成功時に `subscribeSyncState` 経由（またはコールバック）で失敗クールダウンをリセットできるようにし、手動同期成功後も即座にクールダウンが解除されるようにする。

#### 3. ライフサイクル接続フック（`src/hooks/useAutoSync.ts`）

```ts
export interface UseAutoSyncOptions {
  /** 初回 DB 読み込み完了後に true とする (!isLoading) */
  enabled: boolean;
  /** 自動同期成功時にコレクション再読込を行うコールバック */
  onSyncComplete: () => Promise<void> | void;
}

export function useAutoSync(options: UseAutoSyncOptions): void;
```

### 3.4 動作シーケンス図

```mermaid
sequenceDiagram
  participant User as ユーザー / ブラウザ
  participant App as App / useAutoSync
  participant Auto as autoSyncService
  participant Policy as autoSyncPolicy
  participant DB as IndexedDB (meta)
  participant Sync as syncService.executeFullSync

  Note over User,Sync: シナリオ A: 起動時・フォアグラウンド復帰時（1時間以上経過）
  User->>App: アプリ起動 または visibilitychange(visible)
  App->>Auto: triggerAutoSync("startup" | "foreground")
  Auto->>DB: getSyncConfig / isSampleDataLoaded / hasUnsyncedLocalChanges / getLastSyncAt
  Auto->>Policy: evaluateAutoSyncDecision(input)
  Policy-->>Auto: shouldSync=true (mode="push" or "pull")
  Auto->>Sync: executeFullSync()
  Sync->>DB: Phase 4: commitSyncResultToDb (lastSyncAt更新 / syncDirty更新)
  Sync-->>Auto: SyncResult (success=true)
  Auto-->>App: status="synced"
  App->>App: refresh({ reloadPhotos: true }) (UI 非ブロック)

  Note over User,Sync: シナリオ B: 編集後にバックグラウンド移行 → 失敗しても dirty 保持
  User->>DB: ボトル登録・編集・状態変更
  DB->>DB: 同一 Tx 内で syncDirty = true を記録（即時 Push しない）
  User->>App: visibilitychange(hidden)
  App->>Auto: triggerAutoSync("background")
  Auto->>Policy: evaluateAutoSyncDecision(trigger="background", isDirty=true)
  Policy-->>Auto: shouldSync=true (mode="push")
  Auto->>Sync: executeFullSync()
  Sync--xAuto: 通信エラー / バックグラウンド中断 (Phase 4 未到達)
  Note right of DB: syncDirty=true と前回 lastSyncAt はそのまま保持
  Auto-->>App: status="failed" (クールダウン記録・UI ブロックなし)
```

---

## 4. 実装の PR 分割案と各 PR の完了条件

レビュー負荷と安全性の観点から、**2 PR に分割**して実装・マージする。  
（PR 1 のみマージされた状態では自動発火は行われず、既存挙動に一切影響しないため安全に段階導入できる。）

### PR 1：自動同期の判定ロジック・`dirty` 永続化・オーケストレーター（基盤＋恒常テスト）

- **含まれる変更**：
  - `src/domain/autoSyncPolicy.ts`（新規）
  - `src/storage/syncStorage.ts`、`bottleStore.ts`、`photoStore.ts`、`backupStorage.ts`、`db.ts`（`syncDirty` 管理と `hasUnsyncedLocalChanges`、`commitSyncResultToDb` 連動クリア）
  - `src/services/syncService.ts`（`isSyncInProgress()`、`subscribeSyncState()` の最小追加）
  - `src/services/autoSyncService.ts`（新規）
  - `tests/autoSyncPolicy.test.ts`（新規）、`tests/autoSyncService.test.ts`（新規）、`tests/storage.test.ts`（`syncDirty` 関連テスト追加）
- **完了条件**：
  1. `npm run verify` が exit 0 であること。
  2. 新規追加および既存の全恒常テスト（`syncService.test.ts`、`syncMerge.test.ts`、`storage.test.ts`、`gasBackend.test.ts` 等）がすべてパスすること。
  3. 同期プロトコル・データ形式・GAS・`DB_VERSION` に一切の変更がないこと。
  4. ゲート区分「重」の 2 者レビューを通過し、ユーザー承認を得てマージされること。

### PR 2：ライフサイクル接続（`useAutoSync`）と手動同期 UI の整合

- **含まれる変更**：
  - `src/hooks/useAutoSync.ts`（新規）
  - `src/App.tsx`（`useAutoSync` 組み込みと同期完了時 `refresh` 連携）
  - `src/components/SyncSection.tsx`（`subscribeSyncState` 購読による実行中排他表示と完了後 `lastSyncAt` 再読込）
  - 必要に応じて `docs/architecture.md` の現行仕様へ自動同期の記載を追記
- **完了条件**：
  1. `npm run verify` が exit 0 であること。
  2. UI ソース文字列テストや日本語文面の完全一致アサーションを増やしていないこと（`AGENTS.md` §3）。
  3. 手動同期（「今すぐ同期」・空端末復元・手動接続設定・接続テスト）がすべて従来どおり動作すること。
  4. §5.2 の実機受入確認チェックリストを通過し、2 者レビュー＋ユーザー承認を得てマージされること。

---

## 5. テスト方針

`AGENTS.md` §3 に従い、**恒常テストはロジック（純粋関数・ストレージ・オーケストレーター）のみを対象**とし、UI のソース文字列テストや日本語文面の完全一致アサーションは増やさない。

### 5.1 恒常テスト（Vitest）

#### (1) `tests/autoSyncPolicy.test.ts`（純粋関数の網羅テスト）
- **時間境界テスト**：
  - `lastSyncAt === null`（未同期）→ `startup` / `foreground` で実行（`dirty: true` → `push`、`dirty: false` → `pull`）
  - 経過 59 分 59.999 秒（`3_599_999 ms`）→ `interval_not_elapsed` でスキップ
  - 経過 60 分 00.000 秒（`3_600_000 ms`）→ 実行（`push` / `pull`）
  - 端末時計が `lastSyncAt` より過去（負の差分）→ `interval_not_elapsed` でスキップ
  - 不正な日時文字列 → 未同期と同等として実行
- **バックグラウンド移行（`background`）テスト**：
  - `dirty === true` かつ前回同期から 1 秒後でも `shouldSync: true, mode: 'push'`
  - `dirty === false` かつ前回同期から 2 時間後でも `shouldSync: false, reason: 'not_dirty'`
- **ガード優先順位テスト**：
  - `isSyncInFlight === true` → `in_flight`
  - `isOnline === false` → `offline`
  - `hasSyncConfig === false` → `unconfigured`
  - `isSampleDataLoaded === true` → `sample_data`
  - `lastFailureAtMs` から 4 分 59 秒経過 → `failure_cooldown`、5 分 00 秒経過 → 解除されて通常判定へ

#### (2) `tests/storage.test.ts`（`syncDirty` 永続化・原子性・同期中編集保護）
- 各ローカル書き込み操作（`saveBottle`、`saveBottleWithPhotos`、`saveBottlesBatchWithPhotos`、`bulkOpenBottlesInDb`、`applyBottleCountAdjustmentInDb`、`deleteBottle`、`importBackupData`）で `hasUnsyncedLocalChanges()` が `true` になること。
- 変更対象 0 件の no-op（空配列での `bulkOpenBottlesInDb` 等）では `syncDirty` が立たないこと。
- `loadSampleData()` で `syncDirty === false`、`clearDatabase()` で `hasUnsyncedLocalChanges() === false` になること。
- `commitSyncResultToDb` で `hasPendingLocalChanges === false` のとき `syncDirty` が `false` にクリアされ、`hasPendingLocalChanges === true`（同期中にローカルボトル変更・新規作成・写真削除予約・別バックアップ復元が発生）のときは `syncDirty` が `true` のまま保持されること。
- 後方互換フォールバック：`syncDirty` キー未設定でも `pendingDeletedPhotos` が 1 件以上、または `pendingBackupRestoreAt` が存在する場合は `hasUnsyncedLocalChanges()` が `true` を返すこと。

#### (3) `tests/autoSyncService.test.ts`（オーケストレーター結合テスト）
- `triggerAutoSync('startup')` / `triggerAutoSync('foreground')` / `triggerAutoSync('background')` が判定に応じて既存の `executeFullSync` をちょうど 1 回呼び出すこと（スキップ時は 0 回）。
- 二重実行防止：`isSyncInProgress() === true` のときは `executeFullSync` を呼ばず `{ status: 'skipped', reason: 'in_flight' }` を返すこと。
- 失敗時の振る舞い：`executeFullSync` が例外を投げても `triggerAutoSync` は reject せず `{ status: 'failed', ... }` を返し、ローカル `syncDirty` が保持され、クールダウン期間中は再呼び出しが `failure_cooldown` でスキップされること。
- クールダウン経過後または `resetAutoSyncFailureCooldown()` 後に再度実行可能になること。

### 5.2 実機受入確認チェックリスト（PR 2 完了時）

UI の見た目・ライフサイクル挙動はコード確認と実機（スマートフォン PWA / ブラウザ）で担保する：

- [ ] 接続設定済みの端末で、前回同期から 1 時間未満でアプリを起動・復帰しても自動同期が走らないこと。
- [ ] 前回同期から 1 時間以上経過した状態でアプリを起動・復帰すると、UI をブロックせずに自動同期が実行され、完了後に一覧・最終同期日時が最新化されること。
- [ ] ボトルを登録・編集・状態変更した直後には自動同期が走らないこと（即時 Push / 30 秒スロットルなし）。
- [ ] 未送信の変更がある状態でアプリをバックグラウンドへ移行すると自動 Push が走り、別端末で 1 時間後または手動同期により変更が反映されること。
- [ ] オフライン状態で編集→バックグラウンド移行してもエラーダイアログ等で UI を邪魔せず、オンライン復帰後に再同期されること。
- [ ] データ管理タブの「今すぐ同期」・手動設定・接続テストが従来どおり動作すること。

---

## 6. 設計条件チェックリスト（実装 PR 本文転記用）

| # | 設計条件 | 対応箇所 | 検証方法 |
| :-: | :--- | :--- | :--- |
| 1 | 起動時・フォアグラウンド復帰時は前回同期から 1 時間以上空いているときのみ実行（未送信変更ありは Push、なしは Pull） | `src/domain/autoSyncPolicy.ts`, `src/hooks/useAutoSync.ts` | `tests/autoSyncPolicy.test.ts`, 実機確認 |
| 2 | 送信側の主トリガーは `dirty` 状態での `visibilitychange` (`hidden`) のみ（30 秒スロットル・変更直後の即時 Push は入れない） | `src/domain/autoSyncPolicy.ts`, `src/hooks/useAutoSync.ts` | `tests/autoSyncPolicy.test.ts`, コード確認 |
| 3 | `dirty` 状態は IndexedDB `meta.syncDirty` に原子的に永続化し、同期中編集保護（`hasPendingLocalChanges`）と失敗時保持を満たす | `src/storage/syncStorage.ts`, `bottleStore.ts`, `photoStore.ts`, `backupStorage.ts` | `tests/storage.test.ts` |
| 4 | 前回同期時刻は既存 `meta.lastSyncAt` を再利用し、手動同期と統一管理する | `src/storage/syncStorage.ts`, `src/services/autoSyncService.ts` | `tests/autoSyncService.test.ts` |
| 5 | 二重実行は既存 `syncService.isSyncInFlight` で排他し、手動同期 UI とも安全に共存する | `src/services/syncService.ts`, `src/services/autoSyncService.ts`, `src/components/SyncSection.tsx` | `tests/autoSyncService.test.ts`, 実機確認 |
| 6 | 既存の `executeFullSync()` をそのまま再利用し、新規の同期経路・プロトコル・データ形式・GAS 変更を行わない | `src/services/autoSyncService.ts` | 差分確認、`npm run verify` |
| 7 | 自動同期は UI をブロックせず、手動同期 UI はすべて維持する | `src/hooks/useAutoSync.ts`, `src/App.tsx`, `src/components/SyncSection.tsx` | コード確認・実機確認 |
| 8 | 恒常テストはロジックのみ対象とし、UI 文言テストを増やさず `npm run verify` exit 0 を満たす | `tests/autoSyncPolicy.test.ts`, `tests/autoSyncService.test.ts`, `tests/storage.test.ts` | `npm run verify` |

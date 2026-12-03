# 全体監査（2026-12-02）修正パッケージ 1 設計書（同期・UI の Must 修正＋関連 Should 3 件）

- **作成日**: 2026-12-02
- **ステータス**: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）
- **対象ベースライン**: `main`（`afbd899`、PR #67 マージ時点）
- **参照元監査レポート**: [docs/codebase-audit-2026-12-02.md](codebase-audit-2026-12-02.md)（§1、PR #68）
- **参照正本**: [AGENTS.md](../../AGENTS.md) ／ [全体設計書](../architecture.md) ／ [要件定義書](../requirements.md) ／ [自動同期設計書](auto-sync-design.md)
- **開発ゲート区分（`AGENTS.md` §4）**: PR 1＝**重**（同期・ストレージ変更を含むため 2 者レビュー必須）、PR 2・PR 3＝**中**（データ形式・同期プロトコル・保存先を変えない UI／表示ロジック修正）

---

## 0. 目的・対象範囲・絶対に維持すべき不変条件

### 0.1 目的と対象 7 項目

2026-12-02 の全体監査レポート（PR #68）で特定された指摘の全件実施にあたり、第 1 パッケージとして**実害バグ・データ整合性リスク・1 時間ごとの自動同期メモリ負荷**に直結する Must 4 件および関連する Should 3 件（計 7 項目）を最小リスクで修正するための詳細設計・PR 分割・完了条件・設計条件チェックリストを確定する。

| 監査 ID | 重要度 | 概要 | 根拠箇所（`afbd899`） | 割当 PR |
| :---: | :---: | :--- | :--- | :---: |
| **R-M3** | `Must` | 同期処理（1 時間ごとの自動同期含む）のたびに全写真の Base64 `dataUrl` が 2 回フルロードされる | `src/services/syncService.ts:438, 474`, `src/storage/syncStorage.ts:61-62`, `src/domain/syncMerge.ts:154, 207, 333` | **PR 1** |
| **R-S9** | `Should` | サンプルデータ入りバックアップ復元時に `pendingBackupRestoreAt` が残留し `hasUnsyncedLocalChanges()` が `true` になる | `src/storage/backupStorage.ts:390-405`, `src/storage/syncStorage.ts:316-337` | **PR 1** |
| **R-M1** | `Must` | `clearAll()` 後に `SyncSection` へ旧 `config` / `lastSyncAt` が残留し、手動同期後も `meta.syncConfig` が `null` のまま自動同期が永続サイレント停止する | `src/components/DataManagementView.tsx:204-227`, `src/components/SyncSection.tsx:31-32, 58-84, 140-143`, `src/services/syncService.ts:364-376` | **PR 2** |
| **R-M2** | `Must` | 自動同期実行中（`inFlight`）と破壊的操作（復元・サンプル投入・全削除）／空端末復元の排他欠如 | `src/components/DataManagementView.tsx:146-227, 266-323`, `src/components/EmptyCollectionBanner.tsx:20-40, 62-97` | **PR 2** |
| **R-S8** | `Should` | バックアップ復元確認モーダルの写真枚数表示が削除済み写真を除外しておらず PR #63 実装とズレている | `src/components/DataManagementView.tsx:125-131, 389-395`, `src/storage/backupStorage.ts:310, 349` | **PR 2** |
| **R-M4** | `Must` | `BottleDetailModal` で複数写真かつ非先頭代表写真のときにロード完了時に先頭写真へジャンプする | `src/components/BottleDetailModal.tsx:70, 77-93, 231-253`, `src/storage/useBottlePhotos.ts:22-27, 47-51` | **PR 3** |
| **R-S3** | `Should` | `BottleCountAdjustmentModal` の `useEffect` 依存により、編集中に自動同期が完了して在庫数が変わると入力状態が無言リセットされる | `src/components/BottleCountAdjustmentModal.tsx:77-89, 255-256`, `src/App.tsx:71-78, 832-840` | **PR 3** |

### 0.2 絶対に維持すべき不変条件（変更禁止事項）

本パッケージの全 PR（PR 1〜PR 3）を通じて、以下を一切変更・破壊してはならない。

1. **同期プロトコル・ペイロード形式・GAS は完全不変**:
   - `gas/Code.gs`、`gas/appsscript.json`、`functions/api/sync-config.ts`、`src/types/sake.ts`、`src/domain/validation.ts` は変更しない。
   - 4 フェーズ同期プロトコル（`ping` / `sync_metadata` / `upload_photo` / `download_photos`）のリクエスト／レスポンス JSON 形式は完全不変とする。特に `sync_metadata` の `photoMetas` 配列へ `hasLocalData` 等の内部補助フィールドを絶対に混入させない。
2. **データ形式・IndexedDB スキーマは完全不変**:
   - `BottleRecord` / `PhotoRecord` / `PhotoSyncMeta` / `BackupData` / `SyncConnectionConfig` のデータ構造を変更しない。
   - `DB_NAME = 'sake-collection-db'`、`DB_VERSION = 1`、`bottles` / `photos` / `meta` の 3 ストア構成およびインデックス定義を変更しない。
3. **既存の同期意味論は完全不変**:
   - LWW マージ規則および同一 `updatedAt` 時の決定的タイブレーク（ボトル・写真メタとも `deleted === true` 優先、さらに一致時はリモート／サーバー優先、`driveFileId` は `remote.driveFileId ?? local.driveFileId ?? null`）。
   - S2（同期中のローカル編集・新規登録・`pendingDeletedPhotos` 追加・別バックアップ復元の無条件保護と `hasPendingLocalChanges` 返却）。
   - `meta.syncDirty` の記録・クリア条件（`commitSyncResultToDb` で `hasPendingLocalChanges === false` の場合のみ `false` へクリア、保護発生時は `true` 維持）。
   - M1（バックアップ復元時の `updatedAt` 昇格と `ping.serverTime` によるクロックスキュー補正）、空端末保護、サンプルデータ混入防止ガード、Phase 2 / Phase 3 のレジューム動作。
   - 自動同期ポリシー（`src/domain/autoSyncPolicy.ts` / `src/services/autoSyncService.ts` / `src/hooks/useAutoSync.ts`）のトリガー・間隔（1 時間）・背景 `dirty` Push・失敗後 5 分クールダウン。
4. **手動同期の既存動作を変えない**:
   - 「今すぐ同期」ボタン（進捗バー・完了バナー・再同期案内・エラー表示）、接続設定の自動取得・手動保存・`ping` 接続テスト、`EmptyCollectionBanner` からのワンタップ復元、および `executeFullSync(options)` の既存引数契約（`options.config`・`options.onProgress`）をすべて維持する。
5. **依存構成・品質検証・テスト方針の厳守**:
   - 新規の外部パッケージは導入しない（ランタイム依存は `react`・`react-dom`・`idb` の 3 パッケージを維持）。
   - 各 PR ごとに `npm run verify`（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）が exit 0 であること。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 明示的 `any` は 0 件を維持する。
   - `AGENTS.md` §3 に従い、恒常テストはロジック（ドメイン・ストレージ・同期サービス）を対象とし、UI ソース文字列テストは追加しない。

### 0.3 スコープ外（本パッケージに明示的に含めないもの）

- `bumpLocalRecordsUpdatedAt`（`src/storage/syncStorage.ts:228-268`）のカーソル化：バックアップ復元直後の初回同期時のみ実行される M1 補正であり、定例同期（1 時間ごと）のメモリ問題には該当しないため、M1 回帰リスクを避け本パッケージでは触らない。
- Web Locks API 等によるブラウザ複数タブ間の厳密排他（`docs/auto-sync-design.md` §1.4 と同様、単一タブ内の `isSyncInProgress()` による排他に留める）。
- `R-S1`（同期受信ボトル検証）・`R-S2`（バンドル分割）・`R-S4`（トランザクション共通ヘルパー）・`R-S5`〜`R-S7`・`R-N1`〜`R-N3` およびパッケージ 2〜3（ドキュメント同期・Gemini プロンプト最適化）。

---

## 1. PR 分割案・実施順序・依存関係

対象 7 項目を「同期・ストレージ中核」「データ管理・同期 UI」「詳細・本数調整モーダル UI」の 3 領域へ分離し、**全 3 PR** として段階的に実装する。

```mermaid
flowchart LR
  PR1["PR 1（ゲート: 重）\nR-M3 + R-S9\n同期写真フルロード解消\n＋サンプル復元メタ整合"]
  PR2["PR 2（ゲート: 中）\nR-M1 + R-M2 + R-S8\nデータ管理・同期 UI の\n状態整合と排他ガード"]
  PR3["PR 3（ゲート: 中）\nR-M4 + R-S3\n詳細写真ジャンプ修正\n＋本数調整リセット防止"]

  PR1 -. "推奨順（独立・衝突なし）" .-> PR2
  PR2 -. "推奨順（独立・衝突なし）" .-> PR3
```

| 順序 | PR | 対象項目 | 主な変更ファイル（予定） | 他 PR との依存・競合 | 推奨ゲート（`AGENTS.md` §4） |
| :-: | :--- | :--- | :--- | :--- | :---: |
| **1** | **PR 1** | `R-M3`, `R-S9` | `src/domain/syncMerge.ts`, `src/storage/photoStore.ts`, `src/storage/syncStorage.ts`, `src/storage/backupStorage.ts`, `src/storage/db.ts`, `src/services/syncService.ts`, `tests/{syncMerge,storage,syncService}.test.ts` | なし（UI ファイル非接触） | **重**（2 者レビュー必須） |
| **2** | **PR 2** | `R-M1`, `R-M2`, `R-S8` | `src/hooks/useSyncInProgress.ts`（新設）, `src/components/SyncSection.tsx`, `src/components/DataManagementView.tsx`, `src/components/EmptyCollectionBanner.tsx` | PR 1・PR 3 と変更ファイル完全非重複 | **中**（ChatGPT レビュー必須・再レビュー 1 回まで） |
| **3** | **PR 3** | `R-M4`, `R-S3` | `src/domain/photoUtils.ts`, `src/components/BottleDetailModal.tsx`, `src/components/BottleCountAdjustmentModal.tsx`, `tests/photoAndBatchStorage.test.ts`（または新規ロジックテスト） | PR 1・PR 2 と変更ファイル完全非重複 | **中**（ChatGPT レビュー必須・再レビュー 1 回まで） |

### 分割理由

1. **ゲート重（PR 1）を同期・ストレージ層だけに最小化**: 同期中核・IndexedDB 読み出しを変更する `R-M3`・`R-S9` を UI 変更から完全に分離することで、2 者レビューにおいて「同期プロトコル・タイブレーク・S2 保護・`syncDirty` クリア条件の不変性」をノイズなく厳密検証できる。
2. **PR 2 と PR 3 は変更ファイル重複ゼロ**: PR 2 はデータ管理／同期 UI 結合（`DataManagementView` / `SyncSection` / `EmptyCollectionBanner`）、PR 3 は個別ボトル閲覧・調整モーダル（`BottleDetailModal` / `BottleCountAdjustmentModal`）に閉じ、いずれも `syncService.ts` 本体・ストレージ保存ロジック・同期プロトコルに触れないため、中ゲートで迅速・安全に消化できる。

---

## 2. PR 1 詳細設計：同期経路の写真フルロード解消（`R-M3`）＋ サンプル復元整合（`R-S9`）

### 2.1 `R-M3`: 同期処理における全写真 Base64 `dataUrl` 2 回フルロードの解消

#### 現状のボトルネック（2 箇所）

1. **`src/services/syncService.ts:438`（および M1 補正時 `L474`）**:
   - `let allPhotos = await getAllPhotos();` で `photos` ストア全件（Base64 `dataUrl` 含む）をメモリへ読み込み、Phase 1〜3 完了まで保持している。
   - しかし `allPhotos` の利用箇所は以下 3 箇所のみで、**`dataUrl` の文字列本体は一度も使用していない**（Phase 2 アップロード時は既に `L549` の `getPhoto(pid)` で 1 枚ずつ取得している）：
     - `L495`: `allPhotos.map(toPhotoSyncMeta)`（GAS 送信用の軽量 `PhotoSyncMeta[]`）
     - `L517`: `reconcilePhotosWithBottles({ ..., localPhotos: allPhotos, ... })`（内部では `PhotoSyncMeta` の 11 項目と `Boolean(localPhoto && localPhoto.dataUrl && localPhoto.dataUrl.length > 0)` のみ参照）
     - `L532`: `allPhotos.filter((p) => Boolean(p.dataUrl && p.dataUrl.length > 0)).map((p) => p.id)`
2. **`src/storage/syncStorage.ts:61-62`（Phase 4 `commitSyncResultToDb`）**:
   - `const existingPhotos = await photoStore.getAll();`
   - `const effectivePhotoIds = new Set<string>(existingPhotos.map((p) => p.id));`
   - `existingPhotos` はキー一覧 `p.id` の抽出にしか使われていない。

#### 変更仕様

1. **軽量エントリ型の追加と `reconcilePhotosWithBottles` の後方互換拡張（`src/domain/syncMerge.ts`）**:
   - 以下の型を export 追加する：
     ```ts
     /** dataUrl 本体を保持せずローカル存在フラグのみ持つ同期用写真メタエントリ */
     export interface LocalPhotoSyncEntry extends PhotoSyncMeta {
       hasLocalData: boolean;
     }
     ```
   - `toPhotoSyncMeta` の引数型を `photo: PhotoRecord | PhotoSyncMeta` へ拡張する（戻り値は従来どおり純粋な `PhotoSyncMeta` の 11 フィールドのみを明示構築するため、`LocalPhotoSyncEntry` を渡しても `hasLocalData` が戻り値オブジェクトに一切残らない）。
   - `ReconcilePhotosOptions.localPhotos` の型を `Array<PhotoRecord | LocalPhotoSyncEntry>` へ拡張する（既存の `PhotoRecord[]` を渡す全テストおよび呼び出し元と 100% 後方互換）。
   - 内部に非公開ヘルパー `hasLocalPhotoData(photo: PhotoRecord | LocalPhotoSyncEntry | undefined): boolean` を追加し、`'hasLocalData' in photo` なら `photo.hasLocalData`、そうでなければ `Boolean(photo.dataUrl && photo.dataUrl.length > 0)` を返す。
   - `reconcilePhotosWithBottles` 内の LWW マージ・`knownHashToDriveId`・親ボトル `photoIds` 正規化・振り分けロジック・ソート順は 1 行も変えない。

2. **カーソル逐次走査による写真メタ取得関数の追加（`src/storage/photoStore.ts` + `src/storage/db.ts`）**:
   - `src/storage/photoStore.ts` に以下を追加し、`src/storage/db.ts` から再 export する：
     ```ts
     /**
      * 全写真の同期用メタデータとローカル画像有無をカーソル逐次走査で取得する
      * （全件分の dataUrl を同時にヒープへ保持しない省メモリ取得）
      */
     export async function getAllPhotoSyncEntries(
       includeDeleted: boolean = false
     ): Promise<LocalPhotoSyncEntry[]>
     ```
   - 実装要件：
     - `const tx = db.transaction('photos', 'readonly');`
     - `let cursor = await tx.objectStore('photos').openCursor();`
     - 各レコードで `if (includeDeleted || !record.deleted)` のとき、`hasLocalData = typeof record.dataUrl === 'string' && record.dataUrl.length > 0` を算出して `{ ...toPhotoSyncMeta(record), hasLocalData }` を結果配列へ push し、`cursor = await cursor.continue();` で次へ進む。
     - `await tx.done;` 後に配列を返す。
   - 既存の `getAllPhotos()` は削除せず後方互換を維持する。

3. **同期オーケストレーターの切り替え（`src/services/syncService.ts`）**:
   - `L438` および M1 補正後の再取得 `L474` を `getAllPhotos()` から `getAllPhotoSyncEntries()`（既定 `includeDeleted = false` で従来の `getAllPhotos()` と完全同一条件）へ置換する。
   - `L495`: `const localPhotoMetas: PhotoSyncMeta[] = allPhotoEntries.map(toPhotoSyncMeta);`
     - **不変条件**: `toPhotoSyncMeta` により `hasLocalData` を除外した純粋な `PhotoSyncMeta` のみを GAS `sync_metadata` リクエストへ送信する。
   - `L517`: `reconcilePhotosWithBottles({ ..., localPhotos: allPhotoEntries, ... })`
   - `L531-533`: `allPhotoEntries.filter((p) => p.hasLocalData).map((p) => p.id)`
   - Phase 2 の `getPhoto(pid)`（`L549`）および Phase 3・Phase 4 は変更しない。

4. **Phase 4 コミット時の `photoStore.getAll()` を `getAllKeys()` へ置換（`src/storage/syncStorage.ts`）**:
   - `L61-62` を以下へ変更する：
     ```ts
     const existingPhotoKeys = await photoStore.getAllKeys();
     const effectivePhotoIds = new Set<string>(existingPhotoKeys);
     ```
   - `photoStore.getAll()` は `deleted` フィルタなしで全レコードの `id` を取っていたため、`photoStore.getAllKeys()` と完全に同一の ID 集合を返す（`dataUrl` 本体を一切メモリへ読み出さない）。

### 2.2 `R-S9`: サンプルデータ入りバックアップ復元時の `pendingBackupRestoreAt` 残留修正

#### 変更仕様（`src/storage/backupStorage.ts:390-405`）

- `importBackupData` 内の `isSample` 分岐を `loadSampleData()`（`L453-463`）と完全統一する：
  ```ts
  const isSample = hasSampleDataRecords(bottles);
  await metaStore.put({
    key: 'isSampleDataLoaded',
    value: isSample,
    updatedAt: restoredAt,
  });
  await metaStore.put({
    key: 'syncDirty',
    value: !isSample,
    updatedAt: restoredAt,
  });
  if (isSample) {
    await metaStore.delete('pendingBackupRestoreAt');
  } else {
    await metaStore.put({
      key: 'pendingBackupRestoreAt',
      value: restoredAt,
      updatedAt: restoredAt,
    });
  }
  ```
- 非サンプルのバックアップ復元時の動作（M1 クロックスキュー補正用 `pendingBackupRestoreAt` 設定および `syncDirty: true`）は一切変わらない。

### 2.3 PR 1 テスト計画（恒常テスト）

1. `tests/syncMerge.test.ts`:
   - `reconcilePhotosWithBottles` へ `LocalPhotoSyncEntry[]`（`hasLocalData: true / false` 混在）を渡した場合に、従来の `PhotoRecord[]` を渡した場合と完全に同一の結果（`reconciledPhotoMetas`, `photosToUpload`, `photosToDownload`, `missingRemotePhotoIds`, `deduplicatedDriveFileIds`, `photosToPurgeFromLocal`, `localPhotoIdsToKeep`）になること。
   - `toPhotoSyncMeta(entry)` の返り値に `hasLocalData` プロパティが存在しないこと（`Object.keys` / `'hasLocalData' in meta === false`）。
2. `tests/storage.test.ts`:
   - `getAllPhotoSyncEntries()` が `dataUrl` を含まず、`hasLocalData` を正しく判定（非空 `dataUrl` は `true`、空文字は `false`）し、既定で `deleted: true` を除外・`includeDeleted: true` で含めること。
   - `commitSyncResultToDb` が `photoStore.getAllKeys()` 置換後も既存 S2 保護・`photosToPurge`・`photosToUpsert`・双方向整合・`syncDirty` クリア条件をすべて維持すること（既存テスト全通過）。
   - `R-S9`: サンプルデータ入りバックアップを `importBackupData` した直後に `getMeta('pendingBackupRestoreAt') === undefined`、`getSyncDirtyFlag() === false`、（復元前に同期済み写真なしなら）`hasUnsyncedLocalChanges() === false` となること。通常バックアップ復元時は引き続き `pendingBackupRestoreAt` が設定され `hasUnsyncedLocalChanges() === true` となること。
3. `tests/syncService.test.ts`:
   - `executeFullSync` が GAS `sync_metadata` へ送信する `photoMetas` の各要素に `dataUrl` も `hasLocalData` も含まれないこと。
   - 既存 26 ケース（`gas/Code.gs` 実結合テスト、M1 補正、S1 再認証、S2 同期中編集保護、Phase 2/3 レジューム）がすべて無修正で通過すること。

### 2.4 PR 1 完了条件・設計条件チェックリスト

- **完了条件**:
  - `npm run verify`（6 ステップ）exit 0
  - 2 者レビュー通過（ゲート: **重**）
- **PR 本文用 設計条件チェックリスト**:
  - [ ] `src/storage/photoStore.ts` にカーソル走査の `getAllPhotoSyncEntries()` を追加し、`src/storage/db.ts` から再 export していること（既存 `getAllPhotos()` は互換維持）
  - [ ] `src/domain/syncMerge.ts` の `reconcilePhotosWithBottles` が `PhotoRecord | LocalPhotoSyncEntry` を後方互換で受け入れ、既存 LWW・タイブレーク・`contentHash` 重複排除・振り分け規則を一切変更していないこと
  - [ ] `src/services/syncService.ts` の `L438` / `L474` が `getAllPhotoSyncEntries()` を使用し、GAS `sync_metadata` 送信 `photoMetas` に `hasLocalData` 等の余分なキーが含まれないこと
  - [ ] `src/storage/syncStorage.ts` の `commitSyncResultToDb` が `photoStore.getAll()` ではなく `photoStore.getAllKeys()` を使用し、S2 保護・`syncDirty` クリア条件・双方向整合の意味論を完全に維持していること
  - [ ] `src/storage/backupStorage.ts` の `importBackupData` でサンプルデータ復元時は `pendingBackupRestoreAt` を削除し、通常バックアップ復元時は従来どおり設定すること
  - [ ] `gas/Code.gs`・`functions/api/sync-config.ts`・`src/types/sake.ts`・`DB_VERSION`・UI コンポーネントに一切変更がないこと
  - [ ] 上記 2.3 の恒常テストが追加され、`npm run verify` が exit 0 であること

---

## 3. PR 2 詳細設計：データ管理・同期 UI の状態整合と排他ガード（`R-M1`, `R-M2`, `R-S8`）

### 3.1 `R-M1`: `clearAll()` 後の `SyncSection` 状態不整合と自動同期サイレント停止の解消

#### 根本原因（2 層）

1. `DataManagementView.handleClearAll()` が `onClearAll()`（＝`clearDatabase()` による `meta` ストア全消去）を呼んでも、`SyncSection` がアンマウントされず旧 `config` / `lastSyncAt` の React state が残存する。
2. `SyncSection.handleSyncNow()`（`L140-143`）が `executeFullSync({ config: config ?? undefined, ... })` で古いインメモリ `config` を明示渡しするため、`syncService.ts:365-376` の `getSyncConfig()` → `fetchAutoSyncConfig()` → `saveSyncConfig()` 経路を素通りし、IndexedDB の `meta.syncConfig` が `null` のまま放置されて以後の自動同期が永続的に `reason: 'unconfigured'` でスキップされる。

#### 変更仕様（二重防御）

1. **防御 1：`DataManagementView` → `SyncSection` へのリセット通知（`resetSignal`）と再初期化**:
   - `DataManagementView.tsx`:
     - `const [syncResetSignal, setSyncResetSignal] = useState<number>(0);` を保持する。
     - `handleClearAll()` で `await onClearAll();` が成功した直後に `setSyncResetSignal((n) => n + 1);` を実行する。
     - `<SyncSection onSyncComplete={onSyncComplete} resetSignal={syncResetSignal}>` として渡す。
   - `SyncSection.tsx`:
     - `SyncSectionProps` にオプショナルな `resetSignal?: number` を追加する（既存呼び出し互換維持）。
     - `loadInitialState` にリクエスト連番（`initSeqRef`）＋アンマウントガード（`isMountedRef`）を導入し、並列／アンマウント後の古い応答による state 上書きを防ぐ。
     - `resetSignal` 変更時（初回マウント時は通常の初回 `loadInitialState` と二重実行しないよう直前値 `prevResetSignalRef` と比較）：
       1. まず `config` / `lastSyncAt` / `gasUrlInput` / `passphraseInput` / `testResult` / `bannerMessage` を即時クリア（`null` / `''`）する。
       2. 続けて `loadInitialState()` を再実行する。
          - Cloudflare Access 認証済みの本番／プレビュー環境では `/api/sync-config` から自動再取得され `saveSyncConfig()` で IndexedDB へ再保存されたうえで「接続可能・最終同期: 未同期」へ自動復帰する。
          - ローカル開発環境（`/api/sync-config` 非応答）では「未設定・最終同期: 未同期」へ正しくリセットされる。

2. **防御 2：`SyncSection.handleSyncNow` から `config` 明示渡しを廃止し、DB 解決経路へ一本化**:
   - `SyncSection.tsx:140-143` を以下へ変更する：
     ```ts
     const res = await executeFullSync({
       onProgress: (p) => setProgress(p),
     });
     ```
   - これにより、仮に `clearAll()` 直後の自動再取得完了前にユーザーが「今すぐ同期」を押しても、必ず `executeFullSync()` 内で `getSyncConfig()` → 未保存なら `fetchAutoSyncConfig()` → `saveSyncConfig()` が実行され、IndexedDB の `meta.syncConfig` が確実に永続化される。
   - あわせて `SyncSection.tsx:171-176`（`handleSyncNow` の `finally` 内）の設定再同期を `configUpdatedAtRef.current` 比較（または `config === null` 時の更新）へ統一し、古いクロージャ値 `config?.updatedAt` 参照を解消する。
   - **手動同期の既存動作不変の確認**:
     - 通常時（手動保存済み・自動取得済みとも `meta.syncConfig` に保存済み）：`executeFullSync` は `getSyncConfig()` から同一の `config` を読み込むため動作は 100% 同一。
     - 手動フォームに入力しただけの未保存値で同期しない仕様も従来どおり（「設定を保存」後に `meta.syncConfig` へ保存される）。
     - `executeFullSync(options)` の `options.config` パラメータ自体は削除せず既存 API 契約を維持する。

### 3.2 `R-M2`: 自動同期実行中（`inFlight`）と破壊的操作／空端末復元の排他ガード

#### 変更仕様

1. **共通フック `src/hooks/useSyncInProgress.ts` の新設**:
   ```ts
   import { useState, useEffect } from 'react';
   import { isSyncInProgress, subscribeSyncState } from '../services/syncService';

   /**
    * クラウド同期（手動・自動）が現在実行中であるかを購読する共通フック
    */
   export function useSyncInProgress(): boolean {
     const [inFlight, setInFlight] = useState<boolean>(() => isSyncInProgress());

     useEffect(() => {
       setInFlight(isSyncInProgress());
       return subscribeSyncState((state) => {
         setInFlight(state.inFlight);
       });
     }, []);

     return inFlight;
   }
   ```
   - `SyncSection.tsx` も `isSyncInFlight` の購読を `useSyncInProgress()` に統一し、`SyncSection` 内の `subscribeSyncState` は「完了時（`!state.inFlight && state.lastOutcome === 'succeeded'`）の `lastSyncAt` / `syncConfig` 再読込」専用に整理する。

2. **`src/components/DataManagementView.tsx` の排他ガード**:
   - `const isSyncInFlight = useSyncInProgress();` を導入し、`const isActionDisabled = isProcessing || isSyncInFlight;` とする。
   - 同期中かつ操作ブロック対象であることを示す簡潔なインライン注記（`isSyncInFlight` 時のみ表示：`クラウド同期の実行中はバックアップ・サンプル読込・全削除を実行できません。完了までお待ちください。`）をバックアップ／初期化カード付近に表示する。
   - **UI 無効化対象**:
     - 「バックアップを書き出す（JSON）」ボタン（`disabled={isActionDisabled}`）
     - 「バックアップを読み込む（復元）」ボタン（`disabled={isActionDisabled}`）
     - 復元確認モーダルの「この内容で復元する」ボタン（`disabled={isActionDisabled}`）
     - 「受入確認用サンプルデータを読み込む」ボタン（`disabled={isActionDisabled}`）
     - 「全データを削除して初期化」ボタン（`disabled={isActionDisabled}`）
   - **ハンドラ先頭＆`window.confirm` 直後の同期的ガード（レース対策）**:
     - `handleConfirmImport` の先頭、`handleResetSample` の先頭および **`window.confirm` 承認直後**、`handleClearAll` の先頭および **`window.confirm` 承認直後**、`handleExport` / `handleFileChange` の先頭で `if (isSyncInProgress())` を確認する。
     - 同期実行中だった場合は処理を中断し、`setStatusMessage({ type: 'error', text: '現在クラウド同期が実行中のため操作できません。同期完了後に再度お試しください。' })` を表示する（復元確認モーダルが開いていた場合は `pendingImport` は閉じず同期完了後に再実行可能とする）。

3. **`src/components/EmptyCollectionBanner.tsx` の排他ガード**:
   - `const isSyncInFlight = useSyncInProgress();` を導入し、`const isAnySyncRunning = isRestoring || isSyncInFlight;` とする。
   - `handleRestoreFromCloud` 先頭：`if (isAnySyncRunning || isSyncInProgress()) return;`
   - サンプル読込ボタンのハンドラをラップし、`if (isAnySyncRunning || isSyncInProgress()) return;` を通してから `onResetSampleData()` を呼ぶ。
   - バナー内 3 ボタン（クラウド復元・手入力登録・サンプル読込）の `disabled` を `isAnySyncRunning` に統一する。
   - 復元ボタンのラベル：`isAnySyncRunning` 時はスピナー付きで `restoreProgress || 'クラウドから同期・復元中...'` を表示する（自動同期による起動時復元中にもボタンが押下不能・進行中表示になり、`SYNC_IN_PROGRESS_ERROR_MESSAGE` の誤エラーを防げる）。

### 3.3 `R-S8`: バックアップ復元確認モーダルの写真枚数表示整合

- `src/components/DataManagementView.tsx:125-131` を以下へ修正する：
  ```ts
  const activeBottleCount = valResult.data.bottles.filter((b) => !b.deleted).length;
  const deletedBottleCount = valResult.data.bottles.length - activeBottleCount;
  const activePhotoCount = valResult.data.photos.filter((p) => !p.deleted).length;
  setPendingImport({
    fileName: file.name,
    data: valResult.data,
    activeBottleCount,
    deletedBottleCount,
    photoCount: activePhotoCount,
  });
  ```
- これにより、PR #63（`src/storage/backupStorage.ts:310, 349, 419`）で実装された「復元時に `deleted: true` 写真を除外して有効写真のみ保存・件数返却」と確認画面の表示件数が 100% 一致する。

### 3.4 PR 2 検証計画

- `AGENTS.md` §3 に従い UI ソース文字列テストは追加しない。
- `npm run verify`（型チェック・lint・全 487 テスト・ビルド・dist 検査）exit 0 に加え、以下の手動・実機確認手順を実施する：
  1. **R-M1 確認（本番／プレビュー環境＋ローカル環境）**: データ管理タブで「全データを削除して初期化」を実行した直後に、`SyncSection` の「最終同期」が `未同期` に変わり、ローカル環境では `未設定` バッジ、Access 認証環境では設定再取得＋IndexedDB `meta.syncConfig` 保存が行われること。続けて「今すぐ同期」を実行し、その後アプリをバックグラウンドへ移行した際に自動同期が `unconfigured` でスキップされず正常動作すること。
  2. **R-M2 確認**: 同期実行中（DevTools Network スロットリング等で確認）に、`DataManagementView` のバックアップ・サンプル投入・全削除ボタンおよび復元確定ボタンが無効化され、`EmptyCollectionBanner` も同期中表示で押下不可になること。
  3. **R-S8 確認**: `deleted: true` の写真を含む検証用 JSON（`local-data/` 配下）を選択した際、確認モーダルの写真枚数と復元完了バナーの写真枚数が一致すること。

### 3.5 PR 2 完了条件・設計条件チェックリスト

- **完了条件**:
  - `npm run verify`（6 ステップ）exit 0
  - ChatGPT レビュー通過（ゲート: **中**、再レビューは 1 回まで）
- **PR 本文用 設計条件チェックリスト**:
  - [ ] `DataManagementView` の `handleClearAll()` 成功後に `resetSignal` を経由して `SyncSection` の state（`config`, `lastSyncAt`, 入力欄, `testResult`, `bannerMessage`）をリセット＆再初期化していること（`initSeqRef`・アンマウントガード付き）
  - [ ] `SyncSection.handleSyncNow()` が `config` を明示渡しせず `executeFullSync({ onProgress })` を呼び、手動同期時も必ず IndexedDB 解決／自動取得保存経路を通ること（`syncService.ts` の `ExecuteFullSyncOptions.config` 契約および手動同期の既存動作は不変）
  - [ ] `src/hooks/useSyncInProgress.ts` を新設し、`SyncSection`・`DataManagementView`・`EmptyCollectionBanner` の 3 箇所で同期実行中状態を共通購読していること
  - [ ] `DataManagementView` の破壊的操作（復元確定・サンプル投入・全削除）および書き出し／ファイル選択が `isSyncInFlight` 中は無効化され、さらにハンドラ先頭および `window.confirm` 直後でも `isSyncInProgress()` で同期ガードしていること
  - [ ] `EmptyCollectionBanner` が `isSyncInFlight` 中に復元・サンプル読込・登録ボタンを無効化し、同期中スピナー表示かつハンドラ先頭ガードを備えていること
  - [ ] `DataManagementView.tsx` の復元確認モーダル `photoCount` が `valResult.data.photos.filter((p) => !p.deleted).length` で集計されていること
  - [ ] `src/services/syncService.ts`・`src/services/autoSyncService.ts`・`src/storage/*`・`gas/Code.gs`・データ形式に一切変更がないこと
  - [ ] `npm run verify` が exit 0 であること

---

## 4. PR 3 詳細設計：詳細・本数調整モーダルの UI 状態保護（`R-M4`, `R-S3`）

### 4.1 `R-M4`: `BottleDetailModal` の非先頭代表写真ジャンプ不具合の修正

#### 原因と解決方針

- `BottleDetailModal` が選択写真を配列インデックス（`activePhotoIndex = 0`）で保持しているため、`photoIds = [p1, p2]`・`primaryPhotoId = p2` のボトルを開いた直後は `[p2]` の index `0`（＝`p2`）が表示され、`useBottlePhotos` の読み込み完了で `[p1, p2]` へ変わった瞬間に index `0`（＝`p1`）へ画像がジャンプする。
- **解決**: 選択状態を写真 ID（`selectedPhotoId: string | null`）へ変更し、表示すべき写真 ID の決定ロジックを純粋関数 `resolveDisplayedPhotoId` として `src/domain/photoUtils.ts` へ切り出す（これにより `AGENTS.md` §3 に沿ってロジック層で恒常テスト可能になる）。

#### 変更仕様

1. **純粋関数 `resolveDisplayedPhotoId` の追加（`src/domain/photoUtils.ts`）**:
   ```ts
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
   ```

2. **`src/components/BottleDetailModal.tsx` の更新**:
   - `activePhotoIndex` state を廃止し、`const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);` へ置換する。
   - `bottle?.id` 変更時の `useEffect`（`L77-82`）で `setSelectedPhotoId(null);` にリセットする。
   - 表示写真の解決：
     ```ts
     const activePhotoId = resolveDisplayedPhotoId(
       bottlePhotos.map((p) => p.id),
       selectedPhotoId,
       primaryPhotoId
     );
     const activePhoto =
       (activePhotoId !== null
         ? bottlePhotos.find((p) => p.id === activePhotoId)
         : undefined) ?? bottlePhotos[0];
     ```
   - サムネイル一覧（`L233-251`）：
     - `onClick={() => setSelectedPhotoId(p.id)}`
     - 選択中スタイル判定：`activePhoto?.id === p.id`

#### エッジケース動作マトリクス

| ケース | ロード前 `bottlePhotos` | ロード後 `bottlePhotos` | `selectedPhotoId` | 表示結果 |
| :--- | :--- | :--- | :--- | :--- |
| 非先頭代表（`primary = p2`）初期表示 | `[p2]` | `[p1, p2]` | `null` | ロード前 `p2` → ロード後 **`p2` 維持（ジャンプなし）** |
| ユーザーが `p1` サムネイル選択 | `[p1, p2]` | `[p1, p2]` | `p1` | `p1` を維持 |
| 編集で選択中だった `p1` を削除 | `[p1, p2]` | `[p2]` | `p1`（不在） | 自動的に `p2`（代表）へフォールバック |
| 代表未指定（`primaryPhotoId = null`） | `[p1]` | `[p1, p2]` | `null` | `effectivePrimaryPhotoId = p1` により `p1` 維持 |
| 写真 0 枚 | `[]` | `[]` | `null` | `null`（写真なしプレースホルダー） |
| 別ボトルへ切替（`bottle.id` 変化） | — | — | `null` へリセット | 新ボトルの代表写真を初期表示 |

### 4.2 `R-S3`: `BottleCountAdjustmentModal` の編集中リセット防止と在庫変化検知

#### 原因と潜伏リスク

- 現状（`src/components/BottleCountAdjustmentModal.tsx:77-89`）は `useEffect` の依存配列に `[isOpen, groupKey, initialTotal, initialOpened]` を入れているため、モーダル編集中に自動同期が完了して `initialTotal` / `initialOpened` が変化すると、ユーザーが設定中の目標本数・減少モード・日付・個別差し替えが無言で全初期化される。
- さらに注意すべき点として、単に依存配列から `initialTotal` / `initialOpened` を外すだけでは、`handleSubmit`（`L255-256`）が最新 props の `initialTotal` / `initialOpened` を `expectedCurrentTotal` / `expectedCurrentOpened` として渡してしまうため、**「3 本→2 本（1 本減らす）」つもりだった操作が、裏で 4 本に増えた最新値に対して「4 本→2 本（2 本減らす）」として確定されてしまう**危険がある。

#### 変更仕様（`src/components/BottleCountAdjustmentModal.tsx`）

1. **オープン／`groupKey` 切替時のみ初期化する制御（`latestCountsRef`＋`prevInitKeyRef`）**:
   - `latestCountsRef = useRef({ total: initialTotal, opened: initialOpened });` を毎レンダー更新する。
   - モーダルが開いた時点のベースラインスナップショットを state として保持する：
     ```ts
     const [baselineCounts, setBaselineCounts] = useState<{ total: number; opened: number }>({
       total: initialTotal,
       opened: initialOpened,
     });
     ```
   - `activeInitKey = isOpen && groupKey ? groupKey : null;` とし、`prevInitKeyRef` を用いて **`activeInitKey` が `null → groupKey` または別 `groupKey` へ変化したときのみ** 初期化関数 `resetFormToCurrentCounts(latestCountsRef.current.total, latestCountsRef.current.opened)` を実行する（閉じたら `prevInitKeyRef.current = null` に戻す）。
   - `useEffect` の依存配列は `[activeInitKey]` のみとし、`initialTotal` / `initialOpened` の変化で自動リセットされないことを構造的に保証する。

2. **編集中に在庫が変化した場合の安全停止と明示リセット UI**:
   - 変化検知フラグ：
     ```ts
     const hasInventoryChangedWhileOpen =
       isOpen &&
       !isSubmitting &&
       (initialTotal !== baselineCounts.total || initialOpened !== baselineCounts.opened);
     ```
     （※ `!isSubmitting` により、自分が「調整を確定する」を実行してモーダルが閉じる直前の `inStockBottles` 更新で警告が一瞬チラつくのを防ぐ。）
   - 変化検知時（`hasInventoryChangedWhileOpen === true`）：
     - ユーザーの入力 state は勝手に消さない。
     - モーダルボディ上部に明確な警告バナーを表示する：
       - 例：「同期などにより、この銘柄の現在の在庫数が変更されました（開いた時点: 全{baselineCounts.total}本・開封{baselineCounts.opened}本 → 最新: 全{initialTotal}本・開封{initialOpened}本）。最新の在庫数でやり直してください。」
       - バナー内に **「最新の在庫数でやり直す」** ボタンを配置（`min-h-touch`、押下時に `resetFormToCurrentCounts(initialTotal, initialOpened)` を実行してベースラインとフォームを最新値へ明示更新）。
     - `canSubmit` 条件に `!hasInventoryChangedWhileOpen` を追加し、古い前提のまま誤確定できないようにする。
   - **楽観的同時実行チェックの整合（`handleSubmit`）**:
     - `expectedCurrentTotal: baselineCounts.total`、`expectedCurrentOpened: baselineCounts.opened` を渡す。これにより、万一ユーザーが確定ボタンを押した直前のミリ秒単位で DB 側が変化した場合でも、既存の `buildBottleCountAdjustmentPlan` の楽観的同時実行チェックが確実にブロックする。
   - **エッジケース（編集中に在庫が 0 本になった場合）**:
     - `isOpen && groupKey && inStockBottles.length === 0`（例: 自動同期で他端末の飲み切り・削除が反映され在庫が消滅）の場合、空画面にせず「同期などにより、この銘柄の在庫がなくなったため本数を調整できません。」の案内と「閉じる」ボタンを表示して安全にモーダルを閉じられるようにする。

### 4.3 PR 3 テスト＆確認計画

1. **恒常テスト（`tests/photoAndBatchStorage.test.ts` または `tests/bottleUtils.test.ts`）**:
   - `resolveDisplayedPhotoId` の全 6 ケース（非先頭代表写真のロード前後維持、ユーザー選択維持、選択中写真削除時の代表フォールバック、代表未指定時の先頭フォールバック、空配列時 `null`、利用可能一覧に代表がない場合の先頭フォールバック）。
2. **手動・実機確認手順**:
   - **R-M4**: 2 枚以上の写真を持ち 2 枚目を代表写真に設定したボトルの詳細モーダルを開き、読み込み完了前後で代表写真（2 枚目）がジャンプせず維持されること、サムネイルタップで 1 枚目へ切り替えられること。
   - **R-S3**: 本数調整モーダルを開いて目標本数・減少モード・日付を変更した状態で裏の自動同期により在庫が変わった場合（または開発確認時）、入力が無言リセットされず警告バナー＋「最新の在庫数でやり直す」ボタンが表示され、古い前提のまま確定できないこと。

### 4.4 PR 3 完了条件・設計条件チェックリスト

- **完了条件**:
  - `npm run verify`（6 ステップ）exit 0
  - ChatGPT レビュー通過（ゲート: **中**、再レビューは 1 回まで）
- **PR 本文用 設計条件チェックリスト**:
  - [ ] `src/domain/photoUtils.ts` に純粋関数 `resolveDisplayedPhotoId` を追加し、非先頭代表写真の維持・ユーザー選択保持・不在時フォールバック・空配列の恒常テストを追加していること
  - [ ] `BottleDetailModal.tsx` が `activePhotoIndex` を廃止して `selectedPhotoId`＋`resolveDisplayedPhotoId` で表示写真を解決し、複数写真ロード完了時に画像がジャンプしないこと
  - [ ] `BottleCountAdjustmentModal.tsx` の初期化 `useEffect` が `initialTotal` / `initialOpened` に依存せず、オープン時／`groupKey` 切替時のみ初期化すること
  - [ ] `BottleCountAdjustmentModal.tsx` が `baselineCounts` を保持し、編集中に在庫が変化した際は無言リセットせず警告バナー＋「最新の在庫数でやり直す」ボタンを表示し、`canSubmit` 抑止かつ `expectedCurrentTotal/Opened` に `baselineCounts` を渡していること（`!isSubmitting` により正常確定時のチラつきを防止）
  - [ ] 編集中に在庫が 0 本になった場合でもモーダルを安全に閉じられる表示になっていること
  - [ ] 同期処理・ストレージ層・データ形式・`gas/Code.gs` に一切変更がないこと
  - [ ] `npm run verify` が exit 0 であること

---

## 5. リスク・ロールバック方針・パッケージ完了後の実機受入シナリオ

### 5.1 リスクと軽減策

| リスク | 影響 | 軽減策 |
| :--- | :--- | :--- |
| `getAllPhotoSyncEntries` の `hasLocalData` が誤って GAS `sync_metadata` JSON に混入する | サーバー側シートに余計なキーが保存される | `syncService.ts` は必ず `toPhotoSyncMeta()` を経由して 11 項目のみ抽出する設計とし、`tests/syncService.test.ts` と `tests/syncMerge.test.ts` で `'hasLocalData' in meta === false` を機械検証する |
| `clearAll()` 後の `SyncSection` 再初期化中にユーザーが即座に「今すぐ同期」を押す | `loadInitialState` と手動同期が競合 | `handleSyncNow` から `config` 明示渡しを廃止し、常に `executeFullSync()` 側で DB 解決／自動取得保存する二重防御＋`initSeqRef` キャンセル保護を入れる |
| `BottleCountAdjustmentModal` で送信直後に在庫変化バナーが一瞬表示される | UX のチラつき | `hasInventoryChangedWhileOpen` に `!isSubmitting` を含め、確定処理中は警告を表示しない |

### 5.2 ロールバック方針

- 3 PR ともデータ形式・IndexedDB `DB_VERSION`・GAS・同期プロトコルを一切変更しないため、万一問題が発覚した場合も該当 PR の `git revert`（通常マージコミット）のみで既存ユーザーデータおよびクラウド同期データを損なわずに即時ロールバック可能。

### 5.3 パッケージ完了後の実機受入確認シナリオ（全 4 本）

1. **全削除 → 再同期 → 自動同期復帰（`R-M1`）**: 本番／プレビュー環境で「全データを削除して初期化」後、「最終同期: 未同期」表示を確認 → 「今すぐ同期」または空端末バナーで復元 → ボトル 1 件編集してアプリをバックグラウンドへ移行し、次回起動・他端末で変更が自動同期されていることを確認。
2. **同期実行中の排他保護（`R-M2`・`R-S8`）**: 同期進行中にデータ管理タブのバックアップ／サンプル投入／全削除ボタンが無効化されること、およびバックアップ復元確認モーダルと復元完了バナーの写真枚数が一致することを確認。
3. **複数写真・非先頭代表の詳細表示（`R-M4`）**: 2 枚以上の写真を持ち 2 枚目以降を代表写真にしたボトルの詳細を開き、代表写真のままジャンプせずサムネイル切替も正常なことを確認。
4. **本数調整の通常確定と保護（`R-S3`）**: 本数調整モーダルで増減・開封数変更・個別選択が従来どおり正常に確定でき、通常確定時に警告バナーがチラつかないことを確認。

# 全体監査（2026-12-02）修正パッケージ 4 設計書（堅牢化・重複排除・バンドル軽量化）

- **作成日**: 2026-12-03
- **ステータス**: 設計案（承認待ち・実装前）
- **対象ベースライン**: `main`（`431b37f`、第 1〜第 3 パッケージ PR #69〜#77 マージ時点）
- **参照元監査レポート**: [docs/codebase-audit-2026-12-02.md](codebase-audit-2026-12-02.md)（§1、PR #68）
- **参照正本**: [AGENTS.md](../AGENTS.md) ／ [全体設計書](architecture.md) ／ [要件定義書](requirements.md) ／ [優先度 B リファクタリング設計書](audit-b-refactor-design.md)
- **開発ゲート区分（`AGENTS.md` §4）**: PR 1＝**重**（同期受信検証・IndexedDB トランザクション制御の変更を含むため 2 者レビュー必須）、PR 2・PR 3・PR 4＝**中**（データ形式・同期プロトコル・保存先を変えず、失敗してもデータ損失がないため。ChatGPT レビュー必須・再レビュー 1 回まで）

---

## 0. 目的・対象範囲・絶対に維持すべき不変条件

### 0.1 目的と対象 9 項目

2026-12-02 の全体監査レポート（PR #68）§1 に残る **Should 6 件・Nit 3 件（計 9 項目）** を対象に、①同期受信レコードのスキーマ検証欠落や `readwrite` トランザクションのロールバック漏れといった**堅牢性の穴**を塞ぎ、②ドメイン・UI・ストレージに散在する**重複と未使用コード・不要な型アサーション**を整理し、③初期バンドルに常駐している **`sampleData.ts` 本体のみを安全に分離**することで、保守性・安全性・実行効率を引き上げる。

| 監査 ID | 重要度 | 概要 | `431b37f` 時点の実態確認・根拠箇所 | 割当 PR |
| :---: | :---: | :--- | :--- | :---: |
| **R-S1** | `Should` | 同期受信ボトル（`metaResponse.bottles`）のクライアント側スキーマ検証欠如 | `src/services/syncService.ts:530-554, 691-702`（写真は `validatePhotoRecord` 済みだがボトルは未検証のまま `reconcilePhotosWithBottles` / Phase 4 へ渡る） | **PR 1** |
| **R-S2** | `Should` | `sampleData.ts`（748 行）の初期バンドル常駐（**`sampleData` の分割のみ対象**） | `src/data/sampleData.ts`, `src/domain/syncMerge.ts:2, 401`, `src/components/EmptyCollectionBanner.tsx:4, 110`, `src/storage/backupStorage.ts:7, 449-474` | **PR 2** |
| **R-S4** | `Should` | `readwrite` トランザクションの `abortTransactionSafely` 適用漏れ | 未適用：`bottleStore.ts:45-68, 272-337`, `photoStore.ts:127-150`, `syncStorage.ts:41-268, 350-403`, `backupStorage.ts:442-486` | **PR 1** |
| **R-S5** | `Should` | `ReuseBottlePickerModal` の属性検索漏れ＋UI 層の `getPhotosByIds` 直接呼び出し重複 | `src/components/ReuseBottlePickerModal.tsx:4, 49-88`, `src/components/BottleFormModal.tsx:37, 165-184, 355-396`, `src/storage/useBottlePhotos.ts:15-77` | **PR 4** |
| **R-S6** | `Should` | 肥大化モジュールの段階分割＋`gas/Code.gs` の ESLint 対象化 | `src/services/syncService.ts:386-761`（761 行）, `eslint.config.js:11`, `src/domain/geminiPrompt.ts`（1,151 行） | **PR 1** / **PR 3** |
| **R-S7** | `Should` | 横断的なコード重複（6 系統：写真クローン・日付入力 UI・`vintageYear`・`isInStockBottle`・代表写真解決・`SyncSection` 設定再同期） | ①`bottleForm.ts:309` / `photoStore.ts:235`, ②`BulkOpenConfirmModal.tsx:91` / `BottleCountAdjustmentModal.tsx:574, 654`, ③`validation.ts:208` / `geminiPrompt.ts:700` / 5 箇所のキャスト, ④`bottleCountAdjustment.ts:121` / `foodPairingPrompt.ts:98` 等, ⑤`bottleUtils.ts:201` / `BottleFormModal.tsx:163, 378` / `GeminiBatchImportModal.tsx:40`, ⑥`SyncSection.tsx:136-144, 200-210`（注：古いクロージャ参照自体は PR #71 で修正済み） | **PR 3** / **PR 4** |
| **R-N1** | `Nit` | デッドコード・到達不能分岐・未参照 export・`db.ts` 位置づけ明確化 | `syncStorage.ts:427`（`clearSyncDownloadCache`）, `BottleFormModal.tsx:244-268`, `db.ts:1-9`, 外部未参照 export 群（注：`EXPLANATION_CORRECTION_ERROR_CODES` は PR #75 で `tests/explanationCorrection.test.ts:7, 215` から参照済みのため `export` を維持） | **PR 1** / **PR 3** / **PR 4** |
| **R-N2** | `Nit` | 型アサーション（`as`）のホットスポット整理 | `src/domain/bottleUtils.ts:277-285`（`as BottleRecord`）＋`sortAndGroup.ts:59`, `src/domain/validation.ts:386, 389, 392, 395`, `src/domain/geminiPrompt.ts:623` | **PR 3** |
| **R-N3** | `Nit` | 軽微なライフサイクル・描画／I/O 最適化 | ①`FoodPairingConsultModal.tsx:65-73, 94-97, 107`, ②`GeminiConsultSection.tsx:61`, ③`SyncSection.tsx:70-97`（**PR #71 で `isMountedRef`＋`initSeqRef` 対応済み・追加変更不要**）, ④`BottleFormModal.tsx:419`＋`bottleStore.ts:324-326`, ⑤`useCollection.ts:236-254` | **PR 1** / **PR 4** |

### 0.2 絶対に維持すべき不変条件（変更禁止事項）

本パッケージの全 PR（PR 1〜PR 4）を通じて、以下を一切変更・破壊してはならない。

1. **データ形式・スキーマの完全不変**:
   - `src/types/sake.ts` の `BottleRecord` / `PhotoRecord` / `BackupData` / `PhotoSyncMeta` / `SyncConnectionConfig` / `GeminiImportPayload` の型構造と JSON 表現、`SAKE_CATEGORIES`（固定 12 種・順序）、`BOTTLE_STATUSES`（4 状態）、`userEditedFields` のキー規約を変えない。
   - IndexedDB スキーマ（`DB_NAME = 'sake-collection-db'`、`DB_VERSION = 1`、`bottles` / `photos` / `meta` の 3 ストアとインデックス定義）を変えない。
2. **同期プロトコル・GAS 実行コードの完全不変**:
   - `gas/Code.gs`・`gas/appsscript.json`・`functions/api/sync-config.ts` の実行ロジックおよび 4 フェーズ同期プロトコル（`ping` / `sync_metadata` / `upload_photo` / `download_photos`）のリクエスト／レスポンス形式を一切変更しない（PR 1 の GAS Lint 導入は `eslint.config.js` の静的設定追加のみで完結させ、GAS 再デプロイを発生させない）。
   - LWW マージ規則・決定的タイブレーク・S2 同期中編集保護・M1 バックアップ復元クロックスキュー補正・`meta.syncDirty` 管理・空端末保護・サンプルデータ混入防止ガード・自動同期ポリシー（1 時間間隔・背景 `dirty` Push・失敗後 5 分クールダウン）を変えない。
3. **保存の意味論の完全不変**:
   - 単一トランザクションの原子性、失敗時のロールバック、論理削除時の写真物理削除＋Drive 同期済み写真の `pendingDeletedPhotos` 退避、バックアップ自己検証と削除済み写真除外、一覧の代表写真限定ロード＋オンデマンド取得を変えない。
   - `importBackupData` は例外送出ではなく `{ success: false, error }` を返す既存契約を維持する。
4. **外部から見える振る舞いの完全不変**:
   - 画面レイアウト・操作フロー・タップ領域（`min-h-touch` / 44px 以上）・日本語 UI・購入価格と相場目安の分離・Gemini 相談プロンプトの正確性ルール／4 部構成／背景写り込み注意／外部 LLM API 直接呼び出し禁止・PWA オフライン起動およびオフラインでのサンプルデータ投入動作をすべて維持する。
   - `R-S5`（`ReuseBottlePickerModal` 検索）は従来の銘柄名・購入場所・感想メモ検索をすべて維持したまま、種類別主要属性もヒットするよう上位互換で拡張する。
5. **依存構成・品質検証・テスト方針の厳守**:
   - 新規の外部パッケージは導入しない（ランタイム依存は `react`・`react-dom`・`idb` の 3 パッケージを維持）。
   - 各 PR 単位で `npm run verify`（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）が exit 0 であること。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 明示的 `any` は 0 件を維持する。
   - `AGENTS.md` §3 に従い、恒常テストはロジック（ドメイン・検証・ストレージ・同期サービス）を対象とし、UI ソース文字列テストおよび日本語文面の完全一致アサーションは増やさない。

### 0.3 スコープ外（本パッケージに明示的に含めないもの）

- **`React.lazy` によるモーダル・画面コンポーネントのコード分割（`R-S2` のうち後半）**: 優先度 B 設計書（[docs/audit-b-refactor-design.md](audit-b-refactor-design.md)）で Service Worker 全チャンクプリキャッシュとの兼ね合い・`<Suspense>` 複雑性増大を理由に見送り済みのため、**本パッケージでは再提案・実施しない**。`R-S2` は `sampleData.ts` のメタ情報分離と動的 `import()` のみに限定する。
- **`gas/Code.gs` 本体のリファクタリング・検証項目追加**: 同期バックエンドの変更および clasp 再デプロイを伴うため本パッケージのスコープ外とする（`R-S1` はクライアント側 fail-closed 検証で堅牢化し、`R-S6` は `eslint.config.js` の静的検査追加に留める）。
- **`App.tsx`・`BottleCountAdjustmentModal.tsx`・`bottleCountAdjustment.ts`・`explanationCorrection.ts` の大規模分割**: `R-S6` の監査推奨どおり全面リライトは過剰投資であり、本パッケージでは行わない。
- **`SyncSection.tsx` のアンマウントキャンセルガード（`R-N3` 項目 3）および古いクロージャ修正（`R-S7` 項目 6 の一部）**: PR #71（`ae6ac92`）で実装済みのため再対応しない。
- **`EXPLANATION_CORRECTION_ERROR_CODES` の非公開化（`R-N1` の一部）**: PR #75（`6b744bf`）以降の恒常テストで参照中のため `export` を維持する。

---

## 1. PR 分割案・実施順序・依存関係

対象 9 項目を責務と変更リスク（開発ゲート区分）に応じて **全 4 PR** へ分割する。すべてのファイル衝突を構造的に避けるため、以下の順序で直列にマージする。

```mermaid
flowchart LR
  PR1["PR 1（ゲート: 重）\nR-S1 + R-S4 + R-S6一部 + R-N1一部 + R-N3一部\n同期検証・TX統一・syncService分割・GAS Lint・useCollection"]
  PR2["PR 2（ゲート: 中）\nR-S2（sampleData 分割のみ）\nsampleMeta 分離＋loadSampleData 動的 import"]
  PR3["PR 3（ゲート: 中）\nR-S6一部 + R-S7ドメイン + R-N1ドメイン + R-N2\ngeminiParser 分離・ドメイン重複排除・型整理"]
  PR4["PR 4（ゲート: 中）\nR-S5 + R-S7 UI + R-N1 UI + R-N3 UI\n流用検索・写真フック集約・日付入力共通化・描画/I/O最適化"]

  PR1 -->|"backupStorage.ts / photoStore.ts 競合回避"| PR2
  PR2 -->|"photoStore.ts / テスト整合の直列化"| PR3
  PR3 -->|"PR 3 追加ヘルパーを UI が参照"| PR4
```

| 順序 | PR | 対象項目 | 主な変更ファイル（予定） | 他 PR との依存・競合 | 推奨ゲート（`AGENTS.md` §4） |
| :-: | :--- | :--- | :--- | :--- | :---: |
| **1** | **PR 1** | `R-S1`, `R-S4`, `R-S6`（`syncService.ts` 分割・GAS Lint）, `R-N1`（storage/sync）, `R-N3`（`useCollection.ts`） | `src/services/syncService.ts`, `src/storage/{dbConnection,bottleStore,photoStore,syncStorage,backupStorage,db,useCollection}.ts`, `eslint.config.js`, `tests/{syncService,storage}.test.ts` | 起点 PR（UI・ドメインファイル非接触、`gas/Code.gs` 非変更） | **重**（2 者レビュー必須） |
| **2** | **PR 2** | `R-S2`（**`sampleData` 分割のみ**） | `src/data/sampleMeta.ts`（新設）, `src/domain/syncMerge.ts`, `src/components/EmptyCollectionBanner.tsx`, `src/storage/backupStorage.ts`, `tests/setup.test.ts` | PR 1 後（`backupStorage.ts` の `loadSampleData` 競合回避） | **中**（ChatGPT レビュー必須・再レビュー 1 回まで） |
| **3** | **PR 3** | `R-S6`（`geminiParser.ts` 分離）, `R-S7`（ドメイン系 ①③④⑤）, `R-N1`（ドメイン系）, `R-N2` | `src/domain/{geminiPrompt,geminiParser,categories,photoUtils,bottleUtils,bottleForm,sortAndGroup,validation,bottleCountAdjustment,foodPairingPrompt,searchAndFilter,referencePriceEstimate}.ts`, `src/storage/photoStore.ts`, `tests/{categories,photoAndBatchStorage,bottleUtils,sortAndGroup,validation,geminiImport}.test.ts` | PR 1 後（`photoStore.ts` 競合回避。PR 2 完了後を推奨） | **中**（ChatGPT レビュー必須・再レビュー 1 回まで） |
| **4** | **PR 4** | `R-S5`, `R-S7`（UI 系 ②③④⑤⑥）, `R-N1`（UI 系）, `R-N3`（UI 系 ①②④） | `src/domain/{searchAndFilter,foodPairingPrompt}.ts`, `src/storage/useBottlePhotos.ts`, `src/components/{DateInputWithShortcuts,ReuseBottlePickerModal,BottleFormModal,BulkOpenConfirmModal,BottleCountAdjustmentModal,BottleDetailModal,GeminiBatchImportModal,GeminiConsultSection,FoodPairingConsultModal,SyncSection,DataManagementView}.tsx`, `src/App.tsx`, `tests/{searchAndFilter,foodPairingPrompt}.test.ts` | **PR 3 必須依存**（PR 3 で導入する `getBottleVintageYear` / `isInStockBottle` を UI が利用） | **中**（ChatGPT レビュー必須・再レビュー 1 回まで） |

### 分割理由

1. **ゲート「重」の最小化**: 同期・トランザクション制御に関わる変更（`R-S1`, `R-S4`, `syncService.ts` 分割、`useCollection.ts`）を PR 1 に集約し、2 者レビューの対象範囲を明確化する。PR 2〜4 はデータ形式・同期プロトコル・保存先を変えない「中」ゲートとして軽快に進められる。
2. **バンドル削減効果の独立計測**: `R-S2`（`sampleData` 分割）を PR 2 に独立させることで、ビルド成果物 `dist/assets/index-*.js` のサイズ削減と `dist/sw.js` へのチャンク自動プリキャッシュ・`verify:dist` 通過をノイズなく確認できる。
3. **ドメイン先行 → UI 追従の安全順序**: PR 3 で純粋ドメインヘルパーと型整理・パーサー分離を完了させ恒常テストで固めた上で、PR 4 が UI 側の呼び出し切替とライフサイクル／I/O 最適化を行うため、各 PR が小さくレビューしやすい。

---

## 2. PR 1 詳細設計：同期堅牢化・トランザクション統一・`syncService` 分割・GAS Lint

対象：`R-S1`, `R-S4`, `R-S6`（`syncService.ts` 分割＋`eslint.config.js` GAS Lint）, `R-N1`（storage/sync 系）, `R-N3`（`useCollection.ts`）

### 2.1 `R-S1`: 同期受信ボトル（`metaResponse.bottles`）のクライアント側スキーマ検証

#### 現状の問題（`src/services/syncService.ts:530-558`）
- Phase 3 ダウンロード写真（`downloadRes.photos`）は `validatePhotoRecord` で 1 件ずつ検証して fail-closed 停止している（`L693-700`）が、Phase 1 で受信した `metaResponse.bottles` は配列チェックも `validateBottleRecord` 検証も経ずにそのまま `reconcilePhotosWithBottles`・Phase 2/3・Phase 4（`commitSyncResultToDb`）へ渡されている。
- `gas/Code.gs:270-318` の `validateBottlePayload` は主要 9 項目のみ検査しているため、シート手動編集や破損で `categoryAttributes` 不正・状態と日付の不整合・`primaryPhotoId ∉ photoIds` 等が混入した場合、ローカル保存後のバックアップ書き出し自己検証（`exportBackupBlob`）が失敗する状態に陥り得る。

#### 変更仕様
- Phase 1（`sync_metadata`）の応答 `metaResponse.ok === true` 確認直後、かつ `reconcilePhotosWithBottles` および `updatePhotoDriveFileId` を実行する**前**に、以下の fail-closed 検証を追加する：
  1. `Array.isArray(metaResponse.bottles)` および `Array.isArray(metaResponse.photoMetas)` を検証する（非配列なら `notify('error', ...)` のうえ例外送出して同期を中止）。
  2. `metaResponse.bottles` の全要素（`deleted: true` のトームストーンを含む）に対し、`validateBottleRecord(rawBottle, idx)` を順次実行する。
     - 1 件でも検証失敗した場合は `受信したボトルレコードが不正です: ${valRes.error}` を `notify('error', ...)` して例外送出する（Phase 2〜4 に一切進まず、ローカル IndexedDB を無変更のまま保護する）。
  3. 検証を通過した `validatedBottles: BottleRecord[]` を後続の `reconcilePhotosWithBottles` および Phase 4 `commitSyncResultToDb` へ渡す。
- **既存正常データとの互換確認**:
  - 正常な削除済みボトルは `deleted: true`, `photoIds: []`, `primaryPhotoId: null` であり `validateBottleRecord` を通過する。
  - 既存テスト（`tests/syncService.test.ts`）のモック応答に含まれるボトルレコードがすべて `validateBottleRecord` を満たすことも実装時に確認し、テスト側の本番挙動は変えない。

### 2.2 `R-S4`: `runReadWriteTx` ヘルパー導入と全 `readwrite` トランザクション統一

#### 現状の問題
- `src/storage/` の複数ストア `readwrite` トランザクションのうち、`saveBottle`, `saveBottles`, `deleteBottle`, `saveBottleWithPhotos`（`bottleStore.ts`）、`savePhoto`, `savePhotos`（`photoStore.ts`）、`commitSyncResultToDb`, `bumpLocalRecordsUpdatedAt`, `updatePhotoDriveFileId`, `saveSyncDownloadCache`（`syncStorage.ts`）、`loadSampleData`, `clearDatabase`（`backupStorage.ts`）が `try / catch` + `abortTransactionSafely(tx)` を経由しておらず、途中失敗時（例：`QuotaExceededError`）に `tx.done` が未処理拒否（Unhandled Rejection）になる余地がある。

#### 変更仕様
1. `src/storage/dbConnection.ts` に共通トランザクションラッパーを追加・export する：
   ```ts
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
   ```
   - `fn(tx)` 内で例外が発生した場合も、`await tx.done` 自体が拒否された場合も、`abortTransactionSafely(tx)` を確実に経由した上で元の例外を再送出する。
   - `abortTransactionSafely` 自体は既存の互換性のため `dbConnection.ts` / `db.ts` からの export を維持する。
2. 以下の全 `readwrite` トランザクション関数を `runReadWriteTx` 呼び出しへ統一する（トランザクションのストア構成・読み書き順序・`syncDirty` 更新・戻り値・エラー種別は一切変えない）：
   - `src/storage/bottleStore.ts`: `saveBottle`, `saveBottles`, `bulkOpenBottlesInDb`, `applyBottleCountAdjustmentInDb`, `deleteBottle`, `saveBottleWithPhotos`, `saveBottlesBatchWithPhotos`
   - `src/storage/photoStore.ts`: `savePhoto`, `savePhotos`
   - `src/storage/syncStorage.ts`: `commitSyncResultToDb`, `bumpLocalRecordsUpdatedAt`, `updatePhotoDriveFileId`, `saveSyncDownloadCache`
   - `src/storage/backupStorage.ts`: `importBackupData`（外側の `try / catch` で `{ success: false, error: ... }` を返す既存契約を厳守）, `loadSampleData`, `clearDatabase`

### 2.3 `R-S6`（PR 1 分担）: `syncService.ts` Phase 1〜4 分割 ＋ `eslint.config.js` への GAS Lint 追加

#### (1) `src/services/syncService.ts` の Phase 1〜4 プライベート関数分割
- `executeFullSyncInternal`（約 375 行）を見通しよく保守するため、以下の非公開ヘルパー関数（同ファイル内）へ責務分割する：
  - `resolveSyncConnectionConfig(options, notify)`: 接続設定の解決（引数 → IndexedDB → 自動取得）と未設定エラー判定
  - `createGasCaller(initialConfig, notify)`: `runGasStep` / `runGasWithAutoReauth`（`UNAUTHORIZED` 時 1 回自動再取得）をクロージャで提供する小さなコンテキスト生成
  - `prepareLocalSyncContext(gasCaller, notify)`: サンプルデータガード・M1 クロックスキュー補正（`ping` → `bumpLocalRecordsUpdatedAt`）・空端末判定・S2 開始時スナップショット取得
  - `runPhase1SyncMetadata(gasCaller, localCtx, notify)`: `sync_metadata` 送信・**`R-S1` の `metaResponse.bottles` 検証**・`reconcilePhotosWithBottles`・重複排除 `driveFileId` 即時保存
  - `runPhase2UploadPhotos(gasCaller, phase1Result, localCtx, notify)`: 1 枚ずつの `upload_photo` と即時 `driveFileId` 保存（レジューム対応）
  - `runPhase3DownloadPhotos(gasCaller, phase1Result, notify)`: キャッシュ検証・健全化・最大 3 枚チャンクの `download_photos`・`validatePhotoRecord`・キャッシュ保存
  - `runPhase4CommitSync(phase1Result, validCachedPhotoMap, localCtx, notify)`: ダウンロード完結確認・`commitSyncResultToDb`・警告メッセージ生成
- **不変条件**: 公開関数（`executeFullSync`, `fetchAutoSyncConfig`, `testSyncConnection`, `isSyncInProgress`, `subscribeSyncState`, `tryAcquireDestructiveSyncLock` 等）、進捗ステップ名（`SyncStep`）・メッセージ・エラー文言・返却 `SyncResult` は一切変更しない。

#### (2) `eslint.config.js` に `gas/Code.gs` 向け軽量ブロック追加
- `eslint.config.js` の既存 TS/JS ブロックとは別に、`files: ['gas/**/*.gs']` 向けの独立設定ブロックを追加する：
  - `languageOptions`: `ecmaVersion: 2022`, `sourceType: 'script'`、GAS 実行環境グローバル（`SpreadsheetApp`, `DriveApp`, `PropertiesService`, `ContentService`, `Utilities`, `LockService`, `Session`, `Logger` を `'readonly'` 定義）。
  - `rules`: `js.configs.recommended.rules` をベースに、GAS のトップレベルエントリポイント（`doPost`, `doGet`）とアンダースコア付き未使用引数（`_driveContext` 等）を許容する `no-unused-vars` 設定（例：`varsIgnorePattern: '^do(Get|Post)$'`, `argsIgnorePattern: '^_'`, `caughtErrorsIgnorePattern: '^_'`）および `no-undef: 'error'`・`no-redeclare: 'error'`・`no-unreachable: 'error'` を有効化。
  - **制約**: `gas/Code.gs` 自体は 1 行も編集せず、`npm run verify:lint`（`eslint . --max-warnings 0`）が 0 errors / 0 warnings で通過することを条件とする（仮に `gas/Code.gs` 側に実害のある未宣言変数・構文誤りが検出された場合は設計へ差し戻し、独断で `gas/Code.gs` を書き換えない）。

### 2.4 `R-N1` / `R-N3`（PR 1 分担）: ストレージ・同期周辺の整理と `useCollection.ts` 改善

1. **`clearSyncDownloadCache` 削除（`R-N1`）**: `src/storage/syncStorage.ts:427-430` および `src/storage/db.ts:66` から参照 0 件の `clearSyncDownloadCache` を削除する（ダウンロードキャッシュのクリアは `commitSyncResultToDb` 内 `metaStore.delete('syncDownloadCache')` および `setSyncDownloadCache([])` が担っている）。
2. **`isOfflineOrNetworkError` 非公開化（`R-N1`）**: `src/services/syncService.ts:198` の `export` を外しファイル内プライベート関数とする（`DB_NAME` / `DB_VERSION` の `db.ts` からの不要 re-export も整理し、`dbConnection.ts` 内の定数に留める）。
3. **`src/storage/db.ts` の位置づけ明確化（`R-N1`）**: ヘッダコメントを「互換バレル」から「IndexedDB ストレージ層の公開ファサード（エントリポイント）」へ更新する。
4. **`useCollection.ts` の `changeBottleStatus` 改善（`R-N3` 項目 5）**:
   - `src/storage/useCollection.ts:236-254` で `allBottles.find((b) => b.id === bottleId)` の代わりに `const target = await getBottle(bottleId);` で IndexedDB の最新レコードを取得する。
   - `!target || target.deleted` の場合は `null` を返して何もしない（論理削除済みボトルへの誤更新も防止）。
   - `useCallback` の依存配列を `[allBottles, refresh]` から `[refresh]` へ変更し、コールバック参照の安定化とステールスナップショット上書きリスクの排除を同時に実現する。

### 2.5 PR 1 回帰テスト方針（恒常テスト）

- `tests/syncService.test.ts` に以下を追加：
  - `R-S1`: Phase 1 の `metaResponse.bottles` に不正レコード（例：未知 `category`、状態と日付不整合、`primaryPhotoId ∉ photoIds`、必須項目欠落）または非配列が含まれる場合、fail-closed でエラーになり Phase 2（`upload_photo`）・Phase 3（`download_photos`）が呼ばれず、ローカル IndexedDB の既存ボトル・写真・`lastSyncAt` が一切変更されないこと。
  - `R-S1`: `metaResponse.photoMetas` が非配列の場合も同様に fail-closed で同期中止すること。
  - `R-S1`: 正常な論理削除済みボトル（`deleted: true`, `photoIds: []`, `primaryPhotoId: null`）を含む応答は従来どおり正常同期できること。
- `tests/storage.test.ts` に以下を追加：
  - `R-S4`: `runReadWriteTx` 内でエラーが発生したとき、トランザクションがロールバックされて先行 `put` が残らず、`tx.done` の未処理拒否を発生させずに呼び出し元へ例外が伝播すること（代表的な未適用関数 `saveBottleWithPhotos` / `deleteBottle` / `commitSyncResultToDb` / `loadSampleData` 等の異常系ロールバック検証を含む）。
  - `R-S4`: `importBackupData` のトランザクション失敗時に従来どおり `{ success: false, error }` を返し例外で落ちないこと。
  - `R-N3`（`useCollection` ロジックの土台検証）: `getBottle` で最新状態取得＋`deleted: true` ガードの挙動を既存ストレージテストの延長で確認（UI フックの文字列テストは書かない）。
- 既存全テスト（28 ファイル・503 テスト）が無変更（または `R-S1` に反する明らかな不備モックがない限り無変更）で全通過すること。

### 2.6 PR 1 完了条件・設計条件チェックリスト（PR 本文転記用）

- [ ] **不変条件の厳守**: `src/types/sake.ts`、`gas/Code.gs`、`gas/appsscript.json`、`functions/api/sync-config.ts`、`DB_VERSION = 1`、同期プロトコル JSON 形式、LWW/S2/M1/`syncDirty` 仕様が一切変更されていないこと。
- [ ] **`R-S1` 受信ボトル厳密検証**: Phase 1 応答直後（`reconcilePhotosWithBottles` 前）に `Array.isArray(metaResponse.bottles)`・`Array.isArray(metaResponse.photoMetas)` および全ボトルの `validateBottleRecord` 検証を行い、不正時は fail-closed で同期中止しローカル DB を汚さないこと。
- [ ] **`R-S4` トランザクション安全中止の統一**: `src/storage/dbConnection.ts` に `runReadWriteTx` を導入し、`bottleStore.ts`・`photoStore.ts`・`syncStorage.ts`・`backupStorage.ts` の全 `readwrite` トランザクションが `abortTransactionSafely` 経由で異常系ロールバックされること（`importBackupData` の `{ success: false, error }` 契約を維持）。
- [ ] **`R-S6` `syncService.ts` 分割と GAS Lint**: `executeFullSyncInternal` が Phase 1〜4 等の責務別プライベート関数へ分割され、`eslint.config.js` に `gas/**/*.gs` 向け軽量ブロックが追加されて `gas/Code.gs` 非変更のまま `npm run verify:lint` が 0 warnings で通過すること。
- [ ] **`R-N1` / `R-N3` ストレージ整理**: `clearSyncDownloadCache` 削除、`isOfflineOrNetworkError` 非公開化、`db.ts` 公開ファサードコメント更新、`useCollection.ts` の `changeBottleStatus` が `getBottle(bottleId)` による DB 最新値取得＋`deleted` ガード＋`[refresh]` 依存になっていること。
- [ ] **回帰テストと標準検証**: `tests/syncService.test.ts`・`tests/storage.test.ts` に回帰テストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

---

## 3. PR 2 詳細設計：初期バンドル軽量化（`R-S2`：`sampleData` の分割のみ）

対象：`R-S2`（**`sampleData.ts` のメタ情報分離と動的 `import()` のみ。`React.lazy` は対象外**）

### 3.1 `R-S2`: `sampleData.ts` の軽量メタ分離と `loadSampleData()` の動的 `import()`

#### 現状の構造
- `src/data/sampleData.ts`（748 行・ダミー写真 Base64 4 枚＋17 本分の解説・属性データを含む）が、以下の 3 箇所から通常利用パスに静的 import されており、初期バンドル `dist/assets/index-*.js`（現在約 478 kB / 実サイズ 500 KiB 超）へ常時含まれている：
  1. `src/domain/syncMerge.ts:2, 401`: 固定 UUID 集合 `SAMPLE_BOTTLE_ID_SET` のためだけに `SAMPLE_BOTTLES` を静的 import。
  2. `src/components/EmptyCollectionBanner.tsx:4, 110`: 件数表示 `（17本）` のためだけに `SAMPLE_BOTTLES` を静的 import。
  3. `src/storage/backupStorage.ts:7, 449-474`: ユーザーが明示的に「サンプルデータを読み込む」を実行したときのみ呼ばれる `loadSampleData()` のために `SAMPLE_BOTTLES` / `SAMPLE_PHOTOS` を静的 import。

#### 変更仕様
1. **軽量メタモジュール `src/data/sampleMeta.ts` を新設**：
   - `SAMPLE_BOTTLES` に含まれる 17 件の固定 UUID のみを定義した `export const SAMPLE_BOTTLE_IDS = [ ... ] as const;` を配置する。
   - `export const SAMPLE_BOTTLE_COUNT: number = SAMPLE_BOTTLE_IDS.length;`
   - `export const SAMPLE_BOTTLE_ID_SET: ReadonlySet<string> = new Set(SAMPLE_BOTTLE_IDS);`
   - `src/data/sampleData.ts` には依存しない（一方向依存・循環なし）。
2. **静的参照の切り替え**：
   - `src/domain/syncMerge.ts`: `SAMPLE_BOTTLES` の import を廃止し、`../data/sampleMeta` の `SAMPLE_BOTTLE_ID_SET` を使用する（`hasSampleDataRecords` の仕様・シグネチャは完全不変）。
   - `src/components/EmptyCollectionBanner.tsx`: `SAMPLE_BOTTLES` の import を廃止し、`../data/sampleMeta` の `SAMPLE_BOTTLE_COUNT` を表示に使用する。
3. **`loadSampleData()` の動的 `import()` 化（`src/storage/backupStorage.ts`）**：
   - ファイル先頭の `import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../data/sampleData';` を削除する。
   - `loadSampleData()` の先頭（**IndexedDB トランザクション開始前**に `await` すること！IDB トランザクション内で非 IDB 非同期処理 `import()` を待つとトランザクションが自動コミット／失効するため、必ず `runReadWriteTx` の**外側**で解決する）で以下を実行する：
     ```ts
     const { SAMPLE_BOTTLES, SAMPLE_PHOTOS } = await import('../data/sampleData');
     ```
   - 読み込み後の `runReadWriteTx(['bottles', 'photos', 'meta'], ...)` 内の処理（クリア・全件投入・`isSampleDataLoaded: true`・`syncDirty: false`・`pendingBackupRestoreAt` 削除・件数返却）は完全不変。
4. **後方互換・PWA プリキャッシュ・ビルド検査との整合**：
   - `src/data/sampleData.ts` 自体は `SAMPLE_BOTTLES`・`SAMPLE_PHOTOS` のエクスポート名・内容を一切変更しないため、`scripts/verify-data.ts` および既存テストファイル群はそのまま動作する。
   - `vite.config.ts:48-58` の `sakePwaPrecachePlugin` は `dist/assets/*.js` を全自動収集して `dist/sw.js` の `PRECACHE_URLS` と `CACHE_VERSION` へ注入するため、動的分割された `sampleData` チャンクも自動的にプリキャッシュされ、オフライン環境でのサンプルデータ投入も問題なく動作する。
   - `scripts/verify-data.ts --dist`（`verify:dist`）も `dist/` 配下全域を走査するため、分割チャンクに対する秘密情報・LLM API・不正ファイル検査も引き続き有効。

### 3.2 PR 2 回帰テスト方針（恒常テスト）

- `tests/setup.test.ts` に不変条件テストを追加：
  - `SAMPLE_BOTTLE_IDS` が `SAMPLE_BOTTLES.map((b) => b.id)` と完全一致すること（順序・件数・重複なしを含む）。
  - `SAMPLE_BOTTLE_COUNT === SAMPLE_BOTTLES.length` かつ `SAMPLE_BOTTLE_ID_SET.size === SAMPLE_BOTTLES.length` であること。
  - 将来 `sampleData.ts` にサンプルボトルを追加・変更した際に `sampleMeta.ts` の更新漏れをテストで即座に検知できることを保証する。
- 既存の `tests/storage.test.ts`（`loadSampleData` テスト）および `tests/syncMerge.test.ts`（`hasSampleDataRecords` テスト）が無変更で全通過すること。
- ビルド結果確認：`npm run verify`（`verify:build` + `verify:dist`）の出力で、`dist/assets/index-*.js` から `sampleData` が別チャンクへ分離され、かつ `dist/sw.js` の `PRECACHE_URLS` に分割チャンクが含まれることを目視確認する。

### 3.3 PR 2 完了条件・設計条件チェックリスト（PR 本文転記用）

- [ ] **スコープ厳守（`React.lazy` 非導入）**: `sampleData` の分割のみを実施し、`React.lazy` / `<Suspense>` によるモーダル・画面コード分割を導入していないこと。
- [ ] **不変条件の厳守**: `SAMPLE_BOTTLES` / `SAMPLE_PHOTOS` の中身・エクスポート名、`hasSampleDataRecords` の判定、データ形式・同期プロトコル・`loadSampleData` の保存意味論が変わっていないこと。
- [ ] **トランザクション安全性**: `loadSampleData()` の `await import('../data/sampleData')` が `runReadWriteTx` の開始前に完了しており、IndexedDB トランザクション内での非 IDB `await` が発生しないこと。
- [ ] **初期バンドル分離と PWA 整合**: `src/data/sampleMeta.ts` が新設され、`syncMerge.ts`・`EmptyCollectionBanner.tsx`・`backupStorage.ts` から `sampleData.ts` の静的 import が除去されており、ビルド時に `sampleData` が別チャンク出力され `dist/sw.js` の `PRECACHE_URLS` へ含まれること。
- [ ] **整合テストと標準検証**: `tests/setup.test.ts` に `sampleMeta` と `sampleData` の完全一致テストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

---

## 4. PR 3 詳細設計：ドメイン重複排除・パーサー分離・未参照 export 整理・型安全性向上

対象：`R-S6`（`geminiPrompt.ts` パーサー分離）, `R-S7`（ドメイン系 ①③④⑤）, `R-N1`（ドメイン系）, `R-N2`

### 4.1 `R-S6`（PR 3 分担）: `geminiPrompt.ts` のプロンプト構築と JSON パーサー分離

#### 現状の構造
- `src/domain/geminiPrompt.ts`（1,151 行）に「①プロンプト構築・ガイド生成」「②JSON 抽出・数値正規化・単体/一括バリデーション・`cropBox` 検証・`mergeGeminiPayloadIntoBottle`」が混在している。

#### 変更仕様
- パース・抽出・バリデーション・マージ責務を `src/domain/geminiParser.ts`（新設）へ分離する：
  - `geminiParser.ts` に移す対象：`extractJsonFromText`, `parseEstimatedPriceYen`, `normalizeReferencePriceFields`, `parseAndValidateGeminiJson`, `parseAndValidateGeminiBatchJson`, `parseAndValidateGeminiInput`, `mergeGeminiPayloadIntoBottle`、および関連する内部ヘルパー・型定義（`GeminiImportPayload`, `GeminiValidationResult`, `GeminiBatchItemResult`, `GeminiBatchValidationResult`, `GeminiUnifiedParseResult`, `GeminiCropBox`, `ParsedEstimatedPriceResult` 等）。
  - `geminiPrompt.ts` に残す対象：プロンプト定数（`MAX_GEMINI_BATCH_SIZE`, `REFERENCE_PRICE_PROMPT_RULES` 等）、`buildCategoryAttributesPromptGuide`, `buildGeminiConsultationPrompt`、および `geminiParser.ts` からの **後方互換 re-export**。
  - **依存方向**: `geminiPrompt.ts` ← `geminiParser.ts`（または共通定数 `MAX_GEMINI_BATCH_SIZE` のみ `geminiParser.ts` 側で定義し `geminiPrompt.ts` から re-export することで完全な非循環・一方向依存を保つ）。
  - 既存の全呼び出し元（`src/components/*`, `src/domain/referencePriceEstimate.ts`, `src/domain/geminiStepFlow.ts`, `tests/*`）は `geminiPrompt.ts` からの既存 import のまま 100% 互換を維持する。

### 4.2 `R-S7`（PR 3 分担）: ドメイン層の重複排除（4 系統）

1. **① 写真クローン処理の単一正本化**:
   - `src/domain/photoUtils.ts` に純粋関数 `createClonedPhotoRecord` を追加する：
     ```ts
     export function createClonedPhotoRecord(params: {
       sourcePhoto: PhotoRecord;
       newPhotoId: string;
       bottleId: string;
       nowIso: string;
     }): PhotoRecord
     ```
     仕様：`{ ...sourcePhoto, id: newPhotoId, bottleId, driveFileId: null, createdAt: nowIso, updatedAt: nowIso, deleted: false }`。
   - `src/domain/bottleForm.ts:309-331`（`clonePhotosForBottle`）および `src/storage/photoStore.ts:235-256`（`buildClonedPhotoRecord`）の双方が `createClonedPhotoRecord` へ委譲する（既存の関数名・export・テスト互換は維持）。
2. **③ `vintageYear` ハードコード＆型キャストの解消**:
   - `src/domain/categories.ts` に以下の 2 関数を追加する：
     - `isNumberCategoryAttribute(category: SakeCategory, key: string): boolean`：`CATEGORY_ATTRIBUTE_DEFS[category]` から該当キーの `inputType === 'number'` を判定。
     - `getBottleVintageYear(bottle: Pick<BottleRecord, 'category' | 'categoryAttributes'>): number | null`：`hasVintageYearCategory(bottle.category)` が真かつ `vintageYear` が有限数値（`typeof val === 'number' && Number.isFinite(val)`）のときのみその数値を返し、それ以外は `null` を返す。
   - ドメイン側の適用：
     - `src/domain/validation.ts:208`：`k === 'vintageYear'` を `isNumberCategoryAttribute(category, k)` へ置換（整数チェックの意味論を維持）。
     - `src/domain/geminiParser.ts`（旧 `geminiPrompt.ts:700`）：`key === 'vintageYear'` を `isNumberCategoryAttribute(category, key)` ベースへ整合（`vintageYear` の 1800〜2100 範囲チェックと警告挙動は完全維持）。
     - `src/domain/sortAndGroup.ts:64-69, 214-218`・`src/domain/foodPairingPrompt.ts:458-464` の `(categoryAttributes as { vintageYear?: number | null }).vintageYear` キャストを `getBottleVintageYear(bottle)` へ置換。
3. **④ `isInStockBottle` 判定の統一**:
   - `src/domain/sortAndGroup.ts` に `export function isInStockBottle(bottle: Pick<BottleRecord, 'deleted' | 'status'>): boolean { return !bottle.deleted && (bottle.status === 'unopened' || bottle.status === 'opened'); }` を定義する（`bottleUtils.ts`・`photoUtils.ts`・`foodPairingPrompt.ts`・`bottleCountAdjustment.ts` が既に `sortAndGroup.ts` を参照しているため新たな循環依存を作らずに統一できる）。
   - ドメイン側の重複箇所（`sortAndGroup.ts:159`, `bottleCountAdjustment.ts:121, 898`, `foodPairingPrompt.ts:98`, `photoUtils.ts:186`, `searchAndFilter.ts:134`, `bottleUtils.ts:306`）を `isInStockBottle` へ置換する。
4. **⑤ `resolveEffectivePrimaryPhotoId` のドメイン側再実装解消**:
   - `src/domain/bottleUtils.ts:201-206`（`createNewBottle` 内の代表写真決定ロジック）を既存 `resolveEffectivePrimaryPhotoId(photoIds, input.primaryPhotoId ?? null)` 呼び出しへ置換する。

### 4.3 `R-N1`（PR 3 分担）: ドメイン層の外部未参照 export 整理

- リポジトリ全体（`src/`, `tests/`, `scripts/`）で外部参照が 0 件の内部専用シンボルから `export` を外してモジュール非公開化する：
  - `src/domain/geminiParser.ts`（旧 `geminiPrompt.ts:602`）: `validateSingleGeminiItem`
  - `src/domain/bottleCountAdjustment.ts:29-30`: `BASE_MAX_TOTAL_COUNT`, `MAX_ADD_PER_ADJUSTMENT`
  - `src/domain/photoUtils.ts:7-8`: `MAX_IMAGE_DIMENSION`, `JPEG_QUALITY`
  - `src/domain/referencePriceEstimate.ts:25`: `REFERENCE_PRICE_ESTIMATE_ERROR_CODES`（型 `ReferencePriceEstimateErrorCode` の `export type` は維持）
- **明示的に維持するもの**: `src/domain/explanationCorrection.ts:26` の `EXPLANATION_CORRECTION_ERROR_CODES` は `tests/explanationCorrection.test.ts:7, 215` で参照中のため `export` を維持する。

### 4.4 `R-N2`: 型アサーション（`as`）ホットスポットの整理

1. **`generateGroupKey` の引数型狭小化（`src/domain/sortAndGroup.ts:59`, `src/domain/bottleUtils.ts:277-285`）**：
   - `generateGroupKey` の引数型を `Pick<BottleRecord, 'name' | 'category' | 'volumeMl' | 'categoryAttributes'>`（または `GroupKeyTarget` 型エイリアス）へ狭める。
   - `bottleUtils.ts` の `findDuplicateBottles` から 4 項目ダミーオブジェクトに対する `as BottleRecord` 強制キャストを撤廃し、型安全な対象オブジェクトをそのまま渡す。
2. **直前型ガード後の不要な `as` 除去**：
   - `src/domain/validation.ts:386, 389, 392, 395`：`p['width']`, `p['height']`, `p['byteSize']`, `p['driveFileId']` をそれぞれ `const` ローカル変数へ受けて TypeScript の型ナローイングを効かせ、`(p['width'] as number)`・`(p['driveFileId'] as string)` 等の不要な `as` を削除する。
   - `src/domain/geminiParser.ts`（旧 `geminiPrompt.ts:623`）：`const rawCategory = obj['category']; const category: SakeCategory = isSakeCategory(rawCategory) ? rawCategory : 'その他';` として不要な `as SakeCategory` を削除する。

### 4.5 PR 3 回帰テスト方針（恒常テスト）

- 新規・追加するロジック単体テスト：
  - `tests/photoAndBatchStorage.test.ts`: `createClonedPhotoRecord` の単体テスト（新 UUID・`bottleId` 更新・`driveFileId: null`・`deleted: false`・`createdAt`/`updatedAt` 統一・元写真非破壊）および `clonePhotosForBottle` / `buildClonedPhotoRecord` の一致確認。
  - `tests/bottleForm.test.ts` または `tests/validation.test.ts`: `isNumberCategoryAttribute`（12 種類全属性のうち `vintageYear` のみ `true`）および `getBottleVintageYear`（ワイン・スパークリングの正常年／`null`／`undefined`／`NaN`、他カテゴリで `null` 返却）。
  - `tests/bottleUtils.test.ts`: `findDuplicateBottles` のワイン／スパークリング年違い・NV 判定が型キャスト撤廃後も不変であること。
  - `tests/sortAndGroup.test.ts`: `isInStockBottle`（全 4 状態 × `deleted: true/false` の 8 通り）、`generateGroupKey` へ `Pick<BottleRecord, ...>` の最小オブジェクトを渡せること、および既存グループ化・並び順テストの全通過。
  - `tests/geminiImport.test.ts` / `tests/geminiBatchImport.test.ts`: `geminiPrompt.ts` 経由の再 export 互換を含め、全既存テストが無変更で全通過すること。

### 4.6 PR 3 完了条件・設計条件チェックリスト（PR 本文転記用）

- [ ] **不変条件の厳守**: `src/types/sake.ts`、同期・保存・プロンプト出力・取り込み JSON 仕様・後方互換が一切変わっていないこと。
- [ ] **`R-S6` パーサー分離**: `src/domain/geminiParser.ts` が新設され、プロンプト構築（`geminiPrompt.ts`）と JSON 抽出・検証（`geminiParser.ts`）が一方向依存で分離され、`geminiPrompt.ts` からの後方互換 re-export により既存呼び出し元が壊れていないこと。
- [ ] **`R-S7` ドメイン重複排除**: `createClonedPhotoRecord`・`isNumberCategoryAttribute`・`getBottleVintageYear`・`isInStockBottle`・`resolveEffectivePrimaryPhotoId` がドメイン正本として統一され、対象ドメイン箇所の重複実装が解消されていること。
- [ ] **`R-N1` ドメイン未参照 export 整理**: 外部参照 0 件の内部専用シンボルが非公開化され、テスト参照中の `EXPLANATION_CORRECTION_ERROR_CODES` は維持されていること。
- [ ] **`R-N2` 型アサーション整理**: `findDuplicateBottles` の `as BottleRecord` 強制キャストおよび `validation.ts:386-395`・`geminiParser.ts` の不要な `as` が除去されていること。
- [ ] **回帰テストと標準検証**: ドメイン単体テストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

---

## 5. PR 4 詳細設計：UI 重複排除・流用検索＋写真フック集約・UI ライフサイクル／I/O 最適化

対象：`R-S5`, `R-S7`（UI 系 ②③④⑤⑥）, `R-N1`（UI 系）, `R-N3`（UI 系 ①②④）

### 5.1 `R-S5`: `ReuseBottlePickerModal` の属性検索対応 ＋ オンデマンド写真解決の集約

#### (1) 流用ピッカーの検索ロジック統一（属性検索漏れの解消）
- **現状**: `ReuseBottlePickerModal.tsx:74-88` が `name`・`purchasePlace`・`tastingNote` の単純部分一致のみを独自実装しており、蔵元・産地・品種・蒸留所などの種類別主要属性で検索できず、スペース区切り AND 検索にも対応していない。
- **変更仕様**:
  - `src/domain/searchAndFilter.ts` に純粋関数 `filterBottlesForReuse(bottles: BottleRecord[], options: { category?: SakeCategory | 'all'; query?: string }): BottleRecord[]` を追加する。
  - 検索対象テキストは既存の `extractSearchableText(bottle)`（銘柄名＋種類別主要属性）に `bottle.purchaseInfo.purchasePlace` と `bottle.tastingNote` を加えた結合文字列とし、既存の `matchesQuery` と同じく**スペース区切り AND 検索（大文字小文字非区別）**で判定する（従来の銘柄名・購入場所・メモ検索を 100% 維持した上位互換）。
  - `ReuseBottlePickerModal.tsx` は独自フィルタを廃止して `filterBottlesForReuse` を呼び出す。

#### (2) UI 層からの `getPhotosByIds` 直接呼び出し廃止（写真解決フック／ヘルパーの集約）
- **現状**: `BottleFormModal.tsx:37` と `ReuseBottlePickerModal.tsx:4` が `../storage/db` の `getPhotosByIds` を直接 import し、「`primaryPhotoMap` 確認 → 不足 ID のみ `getPhotosByIds` → キャンセル制御」を `useBottlePhotos.ts` と合わせて 3 箇所で重複実装している。
- **変更仕様**:
  - `src/storage/useBottlePhotos.ts` に以下の 2 つを集約・export する：
    1. **`resolvePhotosWithCache(photoIds: readonly string[], primaryPhotoMap: ReadonlyMap<string, PhotoRecord>): Promise<PhotoRecord[]>`**：
       - 指定 `photoIds` がすべて `primaryPhotoMap` に揃っていれば IndexedDB I/O 0 回で指定順に返却。
       - 不足がある場合は未キャッシュ分（または指定 ID 群）を `getPhotosByIds` で取得し、`photoIds` の順序で返却する非同期ヘルパー（`BottleFormModal` の既存写真読込・流用時 `handleSelectReuse` のイベント駆動非同期読込の双方で利用）。
    2. **`useSupplementaryPhotos(photoIds: readonly string[], primaryPhotoMap: ReadonlyMap<string, PhotoRecord>, enabled: boolean): ReadonlyMap<string, PhotoRecord>`**（または `useMissingPhotosMap`）：
       - `enabled === true` かつ `primaryPhotoMap` に未含の ID がある場合のみ裏で `getPhotosByIds` を実行し、アンマウント／入力変化時の `cancelled` 制御つきで補完マップを返すフック（`ReuseBottlePickerModal` で利用）。
  - `BottleFormModal.tsx` および `ReuseBottlePickerModal.tsx` から `../storage/db` の `getPhotosByIds` 直接 import を削除する（`BottleFormModal` の `activeInitKey` 初期化保護・`reuseSeqRef` による非同期競合防止・エラーメッセージ表示はすべて維持）。

### 5.2 `R-S7`（PR 4 分担）: UI 側の重複排除（②・③/④/⑤ の UI 適用・⑥）

1. **② 日付入力＋ショートカットボタン UI の共通化（`src/components/DateInputWithShortcuts.tsx` 新設）**：
   - `BulkOpenConfirmModal.tsx:91-138`（開封日一括設定）と `BottleCountAdjustmentModal.tsx:574-618`（開封増時の開封日）・`L654-695`（減少時の飲み切り日／手放した日）の 3 箇所で重複している「ラベル＋`<input type="date">`＋「今日にする」「日付を空欄にする」ボタン（`min-h-touch`）＋エラー／補助メッセージ領域」を共通コンポーネント `DateInputWithShortcuts` へ抽出する。
   - 見た目・アクセシビリティ（`htmlFor` / `id` 紐付け、`disabled`、`min-h-touch`）は現行と完全同一とする。
2. **③/④/⑤ の UI 側呼び出し置換（PR 3 で導入済みのドメイン関数を利用）**：
   - ③ `getBottleVintageYear(bottle)`: `BottleDetailModal.tsx:141`, `BulkOpenConfirmModal.tsx:147-149`, `BottleCountAdjustmentModal.tsx:145-148` のキャストを置換。
   - ④ `isInStockBottle(bottle)`: `App.tsx:114, 241`, `BottleDetailModal.tsx:282`, `DataManagementView.tsx:285` のインライン判定を置換。
   - ⑤ `resolveEffectivePrimaryPhotoId`: `BottleFormModal.tsx:163, 378-381`, `GeminiBatchImportModal.tsx:40-45` の再実装を置換。
3. **⑥ `SyncSection` 内の設定再同期ヘルパー共通化**：
   - `src/components/SyncSection.tsx` の `subscribeSyncState` 内（`L136-144`）と `handleSyncNow` `finally` 内（`L200-213`）の重複を、コンポーネント内 `useCallback` ヘルパー `refreshSyncConfigIfChanged(isActiveCheck)` へ統合する（PR #71 で導入済みの `configUpdatedAtRef.current`・`isMountedRef` 保護は維持）。

### 5.3 `R-N1`（PR 4 分担）: `BottleFormModal` の到達不能 `onBatchSubmit` フォールバック削除

- `src/components/BottleFormModal.tsx:238-268` の `else` 分岐（`onBatchSubmit` 未指定時にループで 1 本ずつ非原子保存する 25 行の到達不能コード）を削除する。
- 唯一の呼び出し元 `src/App.tsx:887` が常に `onBatchSubmit` を渡しているため、`BottleFormModalProps` の `onBatchSubmit` をそのまま（未指定時は安全に早期 return または必須 prop 化）シンプル化する（`App.tsx` 以外の呼び出し元がないことを `tsc --noEmit` で機械保証）。

### 5.4 `R-N3`（PR 4 分担）: UI の描画・ライフサイクル・I/O 最適化（3 件）

1. **① `FoodPairingConsultModal.tsx` の二重走査・毎レンダー全件走査の解消**：
   - `src/domain/foodPairingPrompt.ts` に、既に算出済みの `sections: PairingCategorySection[]` を受け取ってプロンプトを組み立てる純粋関数 `buildFoodPairingPromptFromSections(sections, input)` を追加する。既存の `buildFoodPairingPrompt(bottles, input)` は内部で `collectPairingSections` を呼んで `buildFoodPairingPromptFromSections` へ委譲する形とし、既存 API と出力文字を 1 文字も変えない。
   - `FoodPairingConsultModal.tsx:94-97` では既に `useMemo` 済みの `filteredSections` を `buildFoodPairingPromptFromSections(filteredSections, input)` へ渡し、食事テキスト入力ごとのボトル全件再走査を無くす。
   - `FoodPairingConsultModal.tsx:107` の `createInitialFoodPairingInput(bottles)` 毎レンダー実行を廃止し、`useMemo(() => createInitialFoodPairingInput(bottles), [bottles])`（または `inventorySummary` からの導出）へ置き換える。
2. **② `GeminiConsultSection.tsx:61` のコピータイマー管理**：
   - `copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)` を導入し、`handleCopyPrompt` で前回タイマーを `clearTimeout` してから再セットし、`useEffect` のクリーンアップでアンマウント時に確実に解除する（`GeminiWizardModal.tsx` と同一方式）。
3. **④ `BottleFormModal.tsx:419` 編集保存時の未変更既存写真再書込の回避**：
   - **現状**: 編集モーダルでテキスト（メモや価格等）のみ変更して保存しても、`handleSubmit` が初期読み込み済みの既存写真を含む `draftPhotos` 全件を `saveBottleAndPhotos` → `saveBottleWithPhotos(bottle, newPhotos)` へ渡すため、変更されていない大容量 Base64 写真まで毎回 `photoStore.put(photo)` で再書込される。
   - **変更仕様**:
     - `BottleFormModal.tsx` に `unchangedExistingPhotoIdsRef = useRef<Set<string>>(new Set())` を追加し、編集対象 `targetBottle` の初期読み込み完了時（キャッシュ即時ヒット時・`resolvePhotosWithCache` 完了時の両方）に「DB に保存済みの既存写真 ID 集合」を記録する（新規作成・流用・写真追加・写真差し替えで生成された写真は含まれない）。
     - 編集保存時（`isEditing && initialBottle`）は、`draftPhotos.filter((p) => !unchangedExistingPhotoIdsRef.current.has(p.id))` のみ（＝新規追加または差し替えられた写真のみ）を `onSubmit(validation.payload, { draftPhotos: photosToWrite })` へ渡す。
     - `saveBottleWithPhotos(bottle, newPhotos)`（`bottleStore.ts:310-337`）側は変更不要：渡された新規・差し替え写真のみ `photoStore.put` し、`bottle.photoIds` に含まれなくなった既存写真は従来どおり `by_bottleId` インデックスから検出して物理削除＋`pendingDeletedPhotos` 退避を行う。代表写真の切替（`bottle.primaryPhotoId` 変更）や並び順変更は `bottle` レコード側の更新のみで完結するため、既存写真を `put` し直す必要はない。
     - 新規作成・複数本一括登録・既存銘柄流用（`!isEditing`）時は従来どおり全 `draftPhotos` を渡す。
   - **安全性確認**: 既存写真の差し替え（`handleReplacePhoto`）は新しい UUID の `PhotoRecord` を生成するため `unchangedExistingPhotoIdsRef` には含まれず確実に新規保存され、旧写真は `bottle.photoIds` から外れるため確実に削除・退避される。

### 5.5 PR 4 回帰テスト方針＆目視確認計画

- **恒常テスト（ロジックのみ・UI ソース文字列テストは書かない）**：
  - `tests/searchAndFilter.test.ts`: `filterBottlesForReuse` のテストを追加（銘柄名・蔵元/産地/品種/蒸留所などの種類別属性・購入場所・感想メモでのヒット、スペース区切り AND 検索、カテゴリ絞り込み、論理削除ボトル除外、大文字小文字非区別）。
  - `tests/foodPairingPrompt.test.ts`: `buildFoodPairingPromptFromSections(collectPairingSections(bottles, ...), input)` の結果が `buildFoodPairingPrompt(bottles, input)` と全フィールド完全一致する不変条件テストを追加。
  - `tests/storage.test.ts`: 既存写真を保持したまま `saveBottleWithPhotos(updatedBottle, [])`（未変更写真を渡さない編集保存）を実行したとき、既存写真が維持され、さらに `photoIds` から 1 枚外して `saveBottleWithPhotos(updatedBottle, [])` を呼ぶと外れた写真のみ物理削除＋Drive 同期済みなら `pendingDeletedPhotos` 退避される回帰テストを追加。
- **手動・目視確認ポイント（マージ前）**：
  1. 流用ピッカーで蔵元名・蒸留所名・購入店舗・スペース区切り 2 語で絞り込みができ、サムネイル写真も表示されること。
  2. 複数枚写真を持つボトルを編集し、①メモのみ編集して保存しても全写真が保持されること、②1 枚追加・1 枚差し替え・1 枚削除・代表写真変更して保存すると詳細・一覧・バックアップ書き出しに整合反映されること。
  3. 「まとめて開封」「本数の直接調整」の日付入力＋「今日にする」「日付を空欄にする」ボタンの見た目・タップ操作（44px 以上）が従来どおりであること。
  4. 「食事に合うお酒の相談」で食事テキスト入力時に遅延なくプレビュー更新され、「初期状態に戻す」ボタンの有効／無効が正しく動作すること。

### 5.6 PR 4 完了条件・設計条件チェックリスト（PR 本文転記用）

- [ ] **不変条件の厳守**: データ形式・同期プロトコル・保存の意味論・外部から見える振る舞い（購入価格と相場目安の分離、背景写り込み注意、44px タップ領域）が変わっていないこと。
- [ ] **`R-S5` 流用検索と写真解決集約**: `filterBottlesForReuse` により流用ピッカーで種類別主要属性＋購入場所＋メモのスペース区切り AND 検索ができ、`BottleFormModal`・`ReuseBottlePickerModal` から `storage/db` の `getPhotosByIds` 直接 import が消えて `useBottlePhotos.ts` 側へ集約されていること。
- [ ] **`R-S7` UI 重複排除**: `DateInputWithShortcuts` が 3 箇所へ適用され、UI 側の `vintageYear` キャスト・`isInStockBottle` インライン判定・代表写真解決再実装・`SyncSection` 設定再読込重複がすべて解消されていること。
- [ ] **`R-N1` UI デッドコード削除**: `BottleFormModal` の到達不能 `onBatchSubmit` フォールバック分岐が削除されていること。
- [ ] **`R-N3` 描画／ライフサイクル／I/O 最適化**: `FoodPairingConsultModal` が `filteredSections` 再利用＋初期入力メモ化を行い、`GeminiConsultSection` のコピータイマーが ref＋クリーンアップ管理され、`BottleFormModal` 編集時に未変更既存写真の不要な `photoStore.put` を回避していること。
- [ ] **回帰テストと標準検証**: `tests/searchAndFilter.test.ts`・`tests/foodPairingPrompt.test.ts`・`tests/storage.test.ts` に回帰テストが追加され、UI ソース文字列テストを増やさず `npm run verify`（全 6 ステップ）が exit 0 であること。

---

## 6. リスクと軽減策・ロールバック方針・パッケージ完了後の実機確認シナリオ

### 6.1 リスクと軽減策

| リスク | 該当 PR | 軽減策 |
| :--- | :---: | :--- |
| 既存クラウドシート上の古いレコードが `R-S1` の `validateBottleRecord` で弾かれ同期できなくなる | PR 1 | `validateBottleRecord` は既にバックアップ書き出し自己検証および `sampleData` 検証で使われている正本バリデータであり、正規クライアントが保存した全ボトル（論理削除含む）と互換。異常レコード時は破壊的コミットを防ぐ fail-closed が本来の安全挙動であり、エラーメッセージに `[ボトル #idx]` と具体的理由を含めて原因特定可能にする。 |
| `eslint.config.js` の GAS ブロック追加で `gas/Code.gs` に既存警告が出て `verify:lint` が落ちる | PR 1 | `gas/Code.gs` のトップレベル定義・GAS 標準グローバル・`var` スタイルに合わせた専用設定ブロックを設計し、`gas/Code.gs` を編集せずに `eslint . --max-warnings 0` が通ることを確認する。 |
| `loadSampleData()` の動的 `import()` を IDB トランザクション内で呼んでしまい `TransactionInactiveError` になる | PR 2 | 設計条件チェックリストに「`await import('../data/sampleData')` は `runReadWriteTx` の開始前に完了させること」を明記し、`tests/storage.test.ts` の `loadSampleData` テストで検証する。 |
| `sampleData.ts` 更新時に `sampleMeta.ts` の ID 配列がズレる | PR 2 | `tests/setup.test.ts` で `SAMPLE_BOTTLE_IDS` と `SAMPLE_BOTTLES.map(b => b.id)` の完全一致を恒常テスト化する。 |
| `BottleFormModal` 編集時の未変更写真スキップで、新規追加・差し替え・流用写真の保存漏れが起きる | PR 4 | 初期ロード済みの既存写真 ID のみを除外集合に入れ、新規追加・差し替え（新 UUID 生成）および新規作成・流用時は常に保存対象とする。`tests/storage.test.ts` で既存保持・部分削除・追加の 3 パターンを検証する。 |

### 6.2 ロールバック方針

- 各 PR は `main` 上で単独に `npm run verify` exit 0 を満たすマージコミットとして積むため、万一不具合が判明した場合は該当 PR のマージコミット単位で `git revert -m 1` すれば安全に切り戻せる（データ形式・IndexedDB スキーマ・GAS コードを変更しないためデータ移行の巻き戻しは不要）。

### 6.3 パッケージ完了後の実機確認シナリオ（全 4 本）

1. **同期＆状態変更確認（PR 1）**: 本番相当環境で「今すぐ同期」および起動後自動同期が正常完了し、詳細画面からの状態変更（未開封→開封済み→飲み切り→元に戻す）が直後に一覧・履歴へ正しく反映されること。
2. **サンプルデータ投入＆オフライン確認（PR 2）**: 空端末（またはローカル検証環境）で「受入確認用サンプルデータを読み込む（17本）」がオンライン・オフライン双方で正常完了し、サンプル状態でのクラウド同期がガードでブロックされること。
3. **登録・編集・流用・写真管理確認（PR 3・PR 4）**: 既存銘柄からの流用ピッカーで蔵元／蒸留所名検索ができ、複数枚写真を持つボトルのテキストのみ編集・写真差し替え・写真削除後にバックアップ書き出しがエラーなく成功すること。
4. **まとめて開封・本数調整・食事ペアリング相談確認（PR 4）**: 共通化した日付入力＋ショートカットボタンがスマホ幅で押しやすく動作し、食事ペアリング相談の入力・コピーおよび登録相談のコピー表示リセットが正常に動作すること。

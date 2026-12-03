# sake-collection 全体監査レポート（2026-12-03・2回目）

- **監査日**: 2026-12-03
- **対象スナップショット**: `main`（`5faab66`、修正パッケージ 1〜4 PR #69〜#85 および Opus 5.5 再監査修正 PR #86〜#90・GAS `@11` 完了時点）
- **監査範囲**: リポジトリ全体（`src/`, `gas/`, `functions/`, `public/`, `scripts/`, `tests/`, `docs/`, `AGENTS.md`, `README.md`, ビルド・検証設定）
- **成果物種別**: 監査レポートのみ（docs-only PR。コード・既存ドキュメントの変更なし）
- **標準検証ベースライン**: `npm run verify` exit 0（6 ステップ全通過、28 テストファイル・548 テスト全通過、`dist/assets/index-*.js` は Vite 表示 `473.82 kB` / UTF-8 実ファイルサイズ `512,459 bytes` (`500.45 KiB`) / gzip `144.29 kB`、`dist/assets/sampleData-*.js` は Vite 表示 `14.33 kB` / gzip `4.30 kB`）

> **前回監査（2026-12-02 / PR #68）からの位置づけ**: 前回監査レポート（[docs/archive/codebase-audit-2026-12-02.md](archive/codebase-audit-2026-12-02.md)）の指摘 39 件は修正パッケージ 1〜4（PR #69〜#85）で対処され、続けて Opus 5.5 再監査で特定された 3 件も PR #86〜#90（および GAS `@11` デプロイ）で完了した。本レポートでは **既に対応済みの内容は一切再提案せず**、`5faab66` の実コード・実ドキュメント・開発運用をゼロベースで精査し、**本当に手を入れる価値がある重要な課題（全 11 件：`Must` 5 / `Should` 6 / `Nit` 0）のみ**を根拠付きで抽出した。また、各観点で **現状十分・変更価値が低い領域を「対応不要」として理由付きで明記**している。

---

## 0. エグゼクティブサマリー

### リポジトリ規模スナップショット（`5faab66` 実測）

| 区分 | ファイル数 | 行数 | 内訳・備考 |
| :--- | ---: | ---: | :--- |
| `src/`（アプリ本体） | 74 | 23,879 | UI 32（`components/` 28 + `bottle-form/` 4）、`domain/` 21、`storage/` 8、`hooks/` 3、`services/` 2、`utils/` 2、`data/` 2、`types/` 1、エントリ等 3 |
| `tests/`（恒常テスト） | 29 | 18,689 | Vitest 28 ファイル（548 ケース）＋ GAS 用 `node:vm` ハーネス 1 ファイル |
| `docs/`（設計・運用文書） | 27 | 10,217 | 総容量 `1,147,129 bytes`（1,120.2 KiB）。内訳: 正本 4 文書（1,061 行 / 112.7 KiB [10.1%]）＋ 履歴設計書・過去監査レポート 23 文書（9,156 行 / 1,007.6 KiB [89.9%]） |
| `gas/`・`functions/`・`public/sw.js` | 4 | 2,319 | `gas/Code.gs`（1,724 行）、`functions/api/sync-config.ts`（356 行）、`public/sw.js`（229 行）、`gas/appsscript.json`（10 行） |
| `scripts/verify-data.ts` | 1 | 654 | 6 項目の機械検証（`verify:data` およびビルド後 `verify:dist`） |

### 観点別・重要度別サマリー

| 観点 | Must | Should | Nit | 指摘計 | 対応不要とした領域数 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **1. リファクタリング** | 1 | 2 | 0 | **3** | 7 領域 |
| **2. ドキュメントと実装の乖離** | 3 | 2 | 0 | **5** | 8 領域 |
| **3. 開発における AI コスト効率**（アプリ側 Gemini 相談検証を含む） | 1 | 2 | 0 | **3** | 5 領域 |
| **合計** | **5** | **6** | **0** | **11** | **20 領域** |

### 総評：堅牢化した基盤と、今回本当に手を入れるべき 3 軸

前回監査（39 件）からの一連の修正により、アプリ側 Gemini 相談プロンプトの肥大化・リトライ浪費、同期時の全写真 `dataUrl` 2 重ロード、未到着写真の消失連鎖、GAS 24 時間累積削除ガードおよびワンタイム一時許可機構はいずれも解決済みとなった。そのうえで `5faab66` 時点で放置すると実害・手戻りに直結する課題は次の 3 軸に集約される。

1. **ローカル入力検証漏れと PR #79 受信厳密検証の噛み合わせによるシート汚染リスク（観点 1・`Must` 1 件）**:
   - 詳細画面の状態変更日付や Gemini 取り込み／フォーム属性の `vintageYear`（非整数）にローカル側検証の抜けが残っており、未検証のまま GAS へ同期されると、PR #79 で追加された Phase 1 受信側 `validateBottleRecord` により**全端末の同期が恒久停止（シート汚染）**する経路が存在する。
2. **PR #78〜#90 完了後の正本ドキュメント現行化（観点 2・`Must` 3 件 / `Should` 2 件）**:
   - PR #77 でドキュメント同期を行った直後にパッケージ 4（PR #79〜#85）と Opus 再監査対応（PR #86〜#90、GAS `@11`）が入ったため、仕様正本 `docs/architecture.md` や `docs/decisions-and-incidents.md`、`README.md`、設計書ステータス 2 件が実装から取り残されている。
3. **`src/` 全体を上回る規模まで膨張した `docs/` のフラット混在（観点 3・`Must` 1 件 / `Should` 2 件）**:
   - 履歴設計書・過去監査 23 ファイル（1,007.6 KiB / `docs/` 全体の 89.9%）が正本 4 文書とフラットに混在し、`grep` 時に **21〜76% の探索ノイズ**を発生させているほか、高変更頻度の同期・ストレージ・GAS テスト 3 ファイルが 1,597〜2,547 行へ肥大化し、ゲート「中」でも長文設計書が生成され続けている。

---

## 1. 観点 1：リファクタリング（保守性・潜在バグ・パフォーマンス）

### 1.1 要対応の指摘（全 3 件：`Must` 1 / `Should` 2）

#### [R2-M1] ローカル書き込み経路の日付・整数属性検証漏れと Phase 1 送信前検証の欠如による「全端末同期不能（シート汚染）」リスク
- **重要度**: `Must`
- **検証済み箇所**:
  - `src/components/BottleDetailModal.tsx:110-119, 418-423`（`handleConfirmStatusChange` と `<input type="date">`）
  - `src/domain/bottleUtils.ts:82-141`（`transitionBottleStatus` が `options.dateOverride` の `isValidCalendarDate` 検証なし。対照的に `src/domain/bulkOpen.ts:214-216`・`src/storage/bottleStore.ts:81-83, 140-145`・`src/domain/bottleCountAdjustment.ts:705-710`・`src/domain/bottleForm.ts:474-518` は検証済み）
  - `src/storage/useCollection.ts:252-270`（`changeBottleStatus` が未検証のまま `saveBottle`）
  - `src/domain/geminiParser.ts:558-566`（`vintageYear` が `!isNaN(numYear) && numYear >= 1800 && numYear <= 2100` のみで `Number.isInteger(numYear)` 未検査）
  - `src/domain/categories.ts:190-195`（`sanitizeCategoryAttributes` が `Number.isFinite(num)` のみで `Number.isInteger(num)` 未検査）
  - `src/domain/bottleForm.ts:561`（`sanitizeCategoryAttributes` へ委譲しており、非整数入力時にエラーにならずそのまま通過）
  - `src/domain/validation.ts:68-90, 152-160, 208-218`（`isValidCalendarDate` は `YYYY-MM-DD` かつ `1900 <= y <= 2100`、`validateBottleRecord` は `vintageYear` に対して `typeof attrVal === 'number' && Number.isInteger(attrVal)` を必須要求）
  - `src/services/syncService.ts:650-696`（Phase 1 受信側 `L687-696` は全件 `validateBottleRecord` を行う一方、送信側 `L662-672` は `bottlesForSync` を未検証で GAS へ送信）
  - `gas/Code.gs:277-325`（`validateBottlePayload` は主要項目のみ検証し、`openedDate` / `finishedDate` / `disposedDate` や `categoryAttributes` の整数制約を検査しない）
- **何がどう困るのか（重要度の根拠）**:
  1. **経路 A（詳細画面の状態変更）**: デスクトップブラウザの `<input type="date">` では手入力による桁ズレ（例：`20260-05-01` や `0206-05-01`）を確定でき、そのまま `transitionBottleStatus` を通って IndexedDB に保存される。
  2. **経路 B（Gemini 一括取り込み・フォーム属性サニタイズ）**: `GeminiBatchImportModal` 経由等で `vintageYear: 2020.5` のような小数が返った場合、`geminiParser.ts:559-561` を通過して直接 IndexedDB へ保存される（編集フォームでも `bottleForm.ts:561` → `categories.ts:192` が小数を通過させる）。
  3. **全端末同期不能への波及**: 不正値が 1 件でもローカル DB に入ると、まずバックアップ書き出し（`src/storage/backupStorage.ts:120, 221`）が自己検証で恒久失敗する。さらに次の同期（自動同期を含む）で未検証のまま GAS へ送信されると、`gas/Code.gs` は通過させてスプレッドシートへ書き込み確定して返却する一方、クライアント Phase 1 受信の `validateBottleRecord`（`syncService.ts:689`）が即拒否するため、**スプレッドシート汚染により他端末を含む全端末の同期が恒久停止する**（シート手動修正まで復旧不能）。
- **最小かつ具体的な推奨対応**:
  1. `src/domain/bottleUtils.ts` の `transitionBottleStatus` 先頭で、`typeof options.dateOverride === 'string' && !isValidCalendarDate(options.dateOverride)` の場合に例外を送出し、`prepareBulkOpenBottles` と契約を統一する。
  2. `src/components/BottleDetailModal.tsx` の状態変更 UI で `isValidCalendarDate`（または既存の `validateBulkOpenedDate`）による事前検証・エラー表示・保存ボタン無効化を行い、`handleConfirmStatusChange` に送信中ガードと `try/catch` エラー表示を追加する。
  3. `src/domain/geminiParser.ts:560` に `Number.isInteger(numYear)` を追加し、`src/domain/categories.ts:192`（および `bottleForm.ts` の数値属性入力チェック）でも整数のみ許可する。
  4. 最終防衛線として `src/services/syncService.ts` の `runPhase1SyncMetadata`（`postToGas` 直前）で送信対象 `bottlesForSync` を `validateBottleRecord` で検証し、ローカル破損レコードが GAS シートを汚染する前に fail-closed で止める。

#### [R2-S1] 手動同期失敗（特に `MASS_DELETE_BLOCKED`）が自動同期クールダウンに反映されず、GAS エディタ切替時にバックグラウンド同期が無駄打ち・競合する
- **重要度**: `Should`
- **検証済み箇所**:
  - `src/services/autoSyncService.ts:50-57, 137, 158`（`subscribeSyncState` が `!state.inFlight && state.lastOutcome === 'succeeded'` の解除のみ監視し、`lastOutcome === 'failed'` を無視）
  - `src/services/syncService.ts:397-407`（手動・自動を問わず失敗時に `notifySyncState({ inFlight: false, lastOutcome: 'failed' })` を既に発行済み）
  - `src/hooks/useAutoSync.ts:59-65`（`visibilityState === 'hidden'` で即座に `triggerAutoSync('background')` を実行）
  - `src/components/SyncSection.tsx:212-274, 438-561`（PR #90 の `MASS_DELETE_OVERRIDE` 手順は、手動同期で `MASS_DELETE_BLOCKED` 検知後に一時解除コードをコピーし、GAS エディタへタブ／アプリ切替する導線）
- **何がどう困るのか（重要度の根拠）**:
  - まとめ削除や古いバックアップ復元で `MASS_DELETE_BLOCKED` が出た利用者が、案内手順どおり一時解除コードをコピーして GAS エディタへ切り替えた瞬間、`visibilitychange: hidden` が発火する。このとき `syncDirty === true` かつ `lastFailureAtMs === null` のままのため、**一時許可トークンなしの `background` 自動同期が即座に GAS へ飛ぶ**。
  - これにより GAS 側の `ScriptLock` 取得・全シート読込・Drive フォルダ走査を毎回無駄打ちして必ず `MASS_DELETE_BLOCKED` で失敗するほか、GAS 設定後に素早くアプリへ戻った際、バックグラウンド同期が完了前だと `isAnySyncRunning === true` となり「一時許可で 1 回だけ同期する」ボタンが一時的に押せなくなる（`UNAUTHORIZED` 等での設定確認切替時も同様）。
- **最小かつ具体的な推奨対応**:
  - `src/services/autoSyncService.ts:53-57` の `subscribeSyncState` コールバックで、`!state.inFlight && state.lastOutcome === 'failed' && !isAutoSyncEvaluating` の場合に `lastFailureAtMs = Date.now()` を記録する（`isAutoSyncEvaluating` 中の自動同期失敗は既存の `L158` `resolvedDeps.now()` に任せることで既存テストの時刻注入を壊さない）。手動同期自体はクールダウンの影響を受けず、成功時は既存の `lastOutcome === 'succeeded'` 分岐で即座にクールダウンが解除される。

#### [R2-S2] メインバンドル（`dist/assets/index-*.js`）が Vite 500 kB 警告直前（`473.82 kB` / UTF-8 実寸 `512.46 kB`）に再到達
- **重要度**: `Should`
- **検証済み箇所**:
  - `dist/assets/index-CmFGSMfx.js`（実測：Vite 計測基準 UTF-16 長 **473.82 kB**＝500 kB 警告上限まで残り **26.18 kB**、UTF-8 実ファイルサイズ **512,459 bytes / 500.45 KiB**、gzip `144.29 kB`）
  - `src/App.tsx:34-43, 728-892`（初期一覧画面に不要な 7 画面／モーダルをすべて静的 import。特に `BottleCountAdjustmentModal` は `L832-840` で閉じている間も常時マウント）
  - `vite.config.ts:48-58`（`sakePwaPrecachePlugin` が `dist/assets/*.js` を全自動収集して `dist/sw.js` の `PRECACHE_URLS` へ注入）
- **何がどう困るのか（重要度の根拠）**:
  - PR #83（`sampleData.ts` の動的 `import()` 分離）で捻出したバンドル余力は、PR #86〜#90 の機能追加で相殺され、初期バンドルは PR #83 以前（`473.53 kB`）を既に上回った。
  - `src/` コードベース全体の約半数を占めるデータ管理画面・編集／再推定／修正／ペアリングモーダル・Gemini パーサー群が初回一覧表示のたびに同期評価されており、次の小改修で Vite の 500 kB 警告を超過する状態にある。
- **最小かつ具体的な推奨対応**:
  - 初期一覧表示に不要で独立性の高い上位エントリーポイント 6 種（`DataManagementView`, `BottleFormModal`, `BottleCountAdjustmentModal`, `ExplanationCorrectionModal`, `ReferencePriceEstimateModal`, `FoodPairingConsultModal`）を `src/App.tsx` で `React.lazy` + `<Suspense>` 化し、`BottleCountAdjustmentModal`（`L832`）も `{adjustmentTargetGroupKey !== null && ...}` で条件マウントにする。
  - `vite.config.ts:48-58` により分割チャンクは自動で `dist/sw.js` にプリキャッシュされるためオフライン動作は維持される。SW 更新過渡期等のチャンク取得失敗に備え、遅延モーダル外周に再読込案内付きの軽量 ErrorBoundary を 1 箇所だけ配置する。

### 1.2 「対応不要」と判断した領域（観点 1：7 領域）

| 領域 | 確認済みファイル・行番号 | 対応不要と判断した理由 |
| :--- | :--- | :--- |
| **GAS バックエンド（認証・24h 累積ガード・一時許可・Drive 3 値判定・非破壊上書き）** | `gas/Code.gs:1-1724`（`verifyMassDeleteOverride` L538-600、`checkMassDeleteGuard` L605-713、`readDeletionWindowLog` / `writeDeletionWindowLog` L1087-1190、`handleSyncMetadata` L1233-1553、`handleUploadPhoto` L1558-1647、`handleDownloadPhotos` L1652-1724） | PR #88〜#89 で fail-closed 順序（通常時はログ先行確定、一時許可時はリセット成功確認後にプロパティ消費）と G1〜G4 累積ガードが設計どおり実装済み。`eslint.config.js:42-71` による `.gs` 静的検査も有効。`handleSyncMetadata` 分割や `SyncMeta` 読込統合、`handleDownloadPhotos` ロック化は個人単一運用では実害が小さく、ゲート「重」＋`clasp` 再デプロイのリスクに見合わない。 |
| **同期コアの未到着写真保護（`pendingRemotePhotos`）・S2 保護・M1 補正** | `src/storage/syncStorage.ts:184-276, 357-391`、`src/services/syncService.ts:550-639`、`src/storage/bottleStore.ts:224, 276`、`src/storage/backupStorage.ts:415, 467`、`src/domain/syncMerge.ts:215-398` | PR #86 の退避・S2 保護時維持・Phase 1 送信時合流・削除／復元／サンプル投入時クリアは原子的かつ整合済み。`PhotoManagerSection.tsx:30` は未到着枚数を上限 10 枚から控除しないが、`validation.ts` / `gas/Code.gs` ともに `photoIds` 件数上限で拒否しないためデータ破損・同期失敗には至らない。 |
| **IndexedDB ストレージ層・TX 管理・写真フック集約** | `src/storage/dbConnection.ts:158-177`、`bottleStore.ts:1-415`、`photoStore.ts:1-241`、`backupStorage.ts:1-485`、`useCollection.ts:126-210`、`useBottlePhotos.ts:31-181`、`DataManagementView.tsx:173, 219, 255`、`EmptyCollectionBanner.tsx:47` | PR #80 で全 `readwrite` TX が `runReadWriteTx` に統一され、PR #85 で写真取得も `useBottlePhotos.ts` に集約済み。全破壊的操作で `tryAcquireDestructiveSyncLock()` が取得され、`exportBackupBlob` も単一 `readonly` TX（`backupStorage.ts:149`）でスナップショット整合を担保している。 |
| **Pages Functions・Service Worker・`verify-data.ts`・ESLint 設定** | `functions/api/sync-config.ts:149-356`、`public/sw.js:14-229`、`scripts/verify-data.ts:1-654`、`eslint.config.js:1-72` | Access JWT 検証（RS256/kid/exp/nbf/iss/aud/JWKS ローテ再取得）・`no-store`・SW の `/api/*` `/cdn-cgi/*` 非介入と HTML 誤キャッシュ防止・`verify:data` / `verify:dist` の 6 検査はいずれも fail-closed で欠陥なし。 |
| **大規模プロダクションファイルの機械的分割** | `src/App.tsx`（915 行）、`BottleCountAdjustmentModal.tsx`（872 行）、`bottleCountAdjustment.ts`（936 行）、`explanationCorrection.ts`（804 行）、`SyncSection.tsx`（768 行）、`BottleFormModal.tsx`（764 行）、`geminiParser.ts`（1,009 行）、`foodPairingPrompt.ts`（734 行） | `BottleFormModal`・`GeminiWizardModal`・`geminiParser.ts`・`App.tsx` フック等の主要分離は完了済み。残る大ファイルは単一機能内に凝集しており、`[R2-S2]` の遅延ロード以上の細分化は変更コストに見合わない。 |
| **一覧・検索の描画マイクロ最適化** | `src/components/BottleCard.tsx:1-173`、`BottleGrid.tsx:1-56`、`BottleHistoryList.tsx:24`、`src/domain/searchAndFilter.ts:41-142` | 個人コレクション上限 2,000 本（実用数十〜数百本）規模では `React.memo` 化や `useMemo` 細分化の効果は数 ms 未満であり、触る ROI が低い。 |
| **共通 UI シェル・補助モーダル群** | `src/components/ModalShell.tsx:1-97`、`DateInputWithShortcuts.tsx:1-60`、`ReuseBottlePickerModal.tsx:1-241`、`GroupDetailSheet.tsx:1-268`、`BulkOpenConfirmModal.tsx:1-196` | 最前面 Esc 閉じ・スクロール制御・日付ショートカット共通化・流用検索の属性対応（PR #85）まで整備済みで潜在バグなし。 |

---

## 2. 観点 2：ドキュメントと実装の乖離（`AGENTS.md`・`README.md`・`docs/`）

### 2.1 要対応の指摘（全 5 件：`Must` 3 / `Should` 2）

#### [D2-M1] 正本 `docs/architecture.md` §4・§5 に PR #79〜#90 の同期・データ保護・セキュリティ仕様が未反映
- **重要度**: `Must`
- **検証済み箇所**:
  - ドキュメント: `docs/architecture.md:3, 170-179, 209-215`
  - 実装:
    - Phase 1 受信ボトル fail-closed 検証（PR #79）：`src/services/syncService.ts:680-696`
    - 全 `readwrite` TX ロールバック統一（PR #80）：`src/storage/dbConnection.ts:158-177`（`runReadWriteTx`）
    - 未到着写真参照退避・合流（PR #86）：`src/storage/syncStorage.ts:16-25, 184-276, 349-391`、`src/services/syncService.ts:603-639, 652-656`、`src/storage/bottleStore.ts:224, 276`、`src/storage/backupStorage.ts:415, 467`
    - 未到着写真保護案内 UI（PR #87）：`src/storage/useCollection.ts:43, 141, 186-196`、`src/components/BottleDetailModal.tsx:238-243`、`src/components/PhotoManagerSection.tsx:82-87`
    - 24 時間累積削除ガード（PR #88）：`gas/Code.gs:32-35, 605-713, 1163-1190, 1257-1260, 1496-1514`（`SyncMeta.deletionWindowLog`、シート確定前 fail-closed 記録）
    - `MASS_DELETE_OVERRIDE` 一時許可機構と `SyncError`（PR #89・#90）：`src/types/sake.ts:247`、`src/services/syncService.ts:109-120, 384, 657-671`、`gas/Code.gs:36-38, 538-600, 1437-1460, 1526-1532`、`src/components/SyncSection.tsx:18-39, 82-89, 260-262, 278-310, 438-561`
- **何がどう困るのか（重要度の根拠）**:
  - `docs/architecture.md` は現行システム仕様（As-Is）の正本（`AGENTS.md` 冒頭・`docs/architecture.md:6`）であるにもかかわらず、同期とデータ保護の最重要不変条件（`pendingRemotePhotos` の退避・送信時合流、`SyncMeta.deletionWindowLog` の先行確定、`MASS_DELETE_OVERRIDE` のスクリプトプロパティ限定・インメモリ保持限定・1 回限り自動削除、`SyncError` 判別、Phase 1 受信ボトル検証、`runReadWriteTx`）が丸ごと欠落している。
  - 後続の開発者や AI エージェントが正本を前提に同期・GAS・UI を変更すると、これら不変条件を見落として写真消失やセキュリティガード破壊を起こす恐れがある。
- **最小かつ具体的な推奨対応**:
  - `docs/architecture.md:3` の現行化コメントおよび §4（`L170-179`）・§5（`L209-215`）へ上記 6 点の現行仕様と不変条件を簡潔に追記する。

#### [D2-M2] 正本 `docs/architecture.md` §6 のディレクトリ構成・ファイル数・`sampleMeta.ts` 分離・`verify:lint` 対象が実態と乖離
- **重要度**: `Must`
- **検証済み箇所**:
  - ドキュメント: `docs/architecture.md:171, 235-239, 254`（`domain/` `20 モジュール`、`storage/` に `db.ts 互換バレル`、`sampleData.ts` のみ記載、`components/` `27 ファイル`、`verify:lint` に `.gs` 未記載）
  - 実装:
    - `src/domain/`: **21 モジュール**（PR #84 で `src/domain/geminiParser.ts` を `geminiPrompt.ts` から分離）
    - `src/data/`: **2 ファイル**（PR #83 で `src/data/sampleMeta.ts` を新設し、通常パスは `sampleMeta.ts` のみ参照、`src/storage/backupStorage.ts:442` が `loadSampleData()` 内でのみ `sampleData.ts` を動的 `import()`）
    - `src/components/`: **28 ファイル** + `bottle-form/` 4 セクション（PR #85 で `src/components/DateInputWithShortcuts.tsx` を新設）
    - `src/storage/`: `dbConnection.ts:158-177`（`runReadWriteTx`）、`db.ts:1-10`（公開ファサード）、`useBottlePhotos.ts:31-112`（`useSupplementaryPhotos` / `resolvePhotosWithCache` 集約）
    - `eslint.config.js:41-71`（PR #84 で `gas/**/*.gs` を ESLint 検査対象化）
- **何がどう困るのか（重要度の根拠）**:
  - 開発者・AI が `sampleMeta.ts` 分離（初期バンドル肥大化抑止の不変条件）を知らずに通常パスから `sampleData.ts` を再静的 `import` したり、既存モジュール（`geminiParser.ts`, `DateInputWithShortcuts.tsx`, `useSupplementaryPhotos`）を見落として重複実装したり、`gas/Code.gs` が `npm run verify:lint` の対象であることを把握し損ねる。
- **最小かつ具体的な推奨対応**:
  - `docs/architecture.md:171, 235-239, 254` のディレクトリ表記・モジュール数・ファイル数・`verify:lint` 対象説明を実態に合わせて更新する。

#### [D2-M3] 実装完了済み設計書 2 件が「設計案（承認待ち・実装前）」のまま＆`README.md` 未掲載
- **重要度**: `Must`
- **検証済み箇所**:
  - ドキュメント: `docs/audit-fix-package4-design.md:4` および `docs/opus-reaudit-fixes-design.md:4`（いずれも `- **ステータス**: 設計案（承認待ち・実装前）`）、`README.md:23-44`（§3 設計アーカイブ一覧に両ファイル未掲載）
  - 実装: Package 4 全 6 PR（PR #79〜#80, #82〜#85）および Opus 再監査全 5 PR（PR #86〜#90）はすべてマージ完了。
- **何がどう困るのか（重要度の根拠）**:
  - 新規セッションの AI や開発者が上記 2 文書を開いた際、「未承認・未実装の残課題」と誤認して二重実装や誤った前提判断を行うほか、`README.md` の設計アーカイブ目次から最新の同期セキュリティ・データ保護設計へ辿れない。
- **最小かつ具体的な推奨対応**:
  - `docs/audit-fix-package4-design.md:4` および `docs/opus-reaudit-fixes-design.md:4` を他アーカイブ設計書と同様に `- **ステータス**: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）` へ更新し、`README.md` §3 に両ファイルへのリンク（および §2 に本レポートへのリンク）を追記する。

#### [D2-S1] `docs/decisions-and-incidents.md` に PR #77〜#90・GAS `@11` 以降の重要判断が未記録（＋`DEC-001` との連続性不足）
- **重要度**: `Should`
- **検証済み箇所**:
  - ドキュメント: `docs/decisions-and-incidents.md:163-171`（最新が `DEC-017`：PR #68〜#76 までで停止）、`L39-48`（`DEC-001` の M5 記述が単発ガード時点のまま）
  - 実装: PR #77〜#80, #82〜#85（Package 3・4 完了）、PR #81, #86〜#90 ＋ GAS `@11` デプロイ（`pendingRemotePhotos` 分離方針、`deletionWindowLog` 24h 累積ガードとシート確定前 fail-closed 書き込み順、`MASS_DELETE_OVERRIDE` スクリプトプロパティ選定理由とリセット確認後消費順、署名なし LWW の脅威モデル境界）
- **何がどう困るのか（重要度の根拠）**:
  - `AGENTS.md` §9 が正本記録先と定める判断ログから「なぜリクエスト内バイパスフラグではなく GAS スクリプトプロパティ方式を採ったか」「なぜ `pendingRemotePhotos` を `bottles.photoIds` に直接残さなかったか」「署名なし LWW の構造的限界（`+24h` 以内改ざん等）」が欠落すると、将来の設計変更時に過去の議論と制約を見失う。
- **最小かつ具体的な推奨対応**:
  - `docs/decisions-and-incidents.md` に `DEC-018`（監査修正パッケージ 3・4 完了）と `DEC-019`（Opus 5.5 再監査 3 件対応・脅威モデル境界・GAS `@11`）を追記し、`DEC-001`（`L45`）に `DEC-019` 参照を 1 行補足する。

#### [D2-S2] `docs/step4-operations.md` §6.5（緊急対応・被害範囲確認）の大量削除ガード説明が旧仕様（単発ガードのみ）のまま残存
- **重要度**: `Should`
- **検証済み箇所**:
  - ドキュメント: `docs/step4-operations.md:451`（「単発リクエストによる全件消去や永久 LWW 乗っ取りは遮断されます」— 同文書内の §6.2 `L341`・§6.6 Q6 `L493-507` は PR #90 で 24h 累積ガード＋`MASS_DELETE_OVERRIDE` へ更新済み）
  - 実装: `gas/Code.gs:32-38, 538-713`（単発＋24 時間スライディングウィンドウ累積ガード＋`MASS_DELETE_OVERRIDE`）
- **何がどう困るのか（重要度の根拠）**:
  - 同一ファイル内で §6.2・§6.6 Q6 と §6.5 の説明が食い違っているほか、合言葉漏洩時の初動（§6.5 Step 1）で設定途中の `MASS_DELETE_OVERRIDE` プロパティが残っていないか確認する手順も抜けている。
- **最小かつ具体的な推奨対応**:
  - `docs/step4-operations.md:451` を単発・24 時間累積の大量削除遮断（および `+24h` 以内の内容改ざん・24 時間跨ぎ低速削除の確認注意点）へ更新し、§6.5 Step 1（`L444` 付近）に「意図しない `MASS_DELETE_OVERRIDE` プロパティが残っていれば削除する」旨を 1 行追記する。

### 2.2 「対応不要」と判断した領域（観点 2：8 領域）

| 対象 | 確認結果・対応不要と判断した理由 |
| :--- | :--- |
| **`AGENTS.md`**（`L1-71`） | 技術スタック・`npm run verify` 6 ステップ・テスト方針・ゲート 3 段階・レビュー・§6 秘匿情報ルール・役割分担とも現行実装（`package.json`, `scripts/verify-data.ts`, `eslint.config.js`）と完全一致。 |
| **`docs/requirements.md`**（`L1-122`） | 12 種類・4 状態・まとめ表示・相場目安推測・食事ペアリング・自動同期・Smart Closet 分離とも現行仕様と一致（PR #78〜#90 は内部堅牢化・保護機構であり要件変更なし）。 |
| **`docs/step4-operations.md`（§6.5 以外の全セクション）** | §1〜§5、§6.1〜§6.4、§6.6（Q1〜Q7）を実コードと照合済み。PR #90 で §6.2・§6.6 Q6 も最新化済みであり、UI 文言や GAS JSON エラー応答とも一致。 |
| **`docs/architecture.md` §1〜§3、テストファイル数（`L241`）、`verify:data`/`verify:dist`（`L246-252, 257`）** | 型定義、`DB_VERSION = 1`、12 種・4 状態・属性定義、ソート／グループ化、テストファイル数（28 ファイル＋ハーネス）、`verify-data.ts` 検査仕様はすべて実態と一致。 |
| **`docs/audit-fix-package1-design.md` / `docs/audit-fix-package2-design.md`** | 双方 `L4` が `実装済（履歴記録・現行仕様は docs/architecture.md を参照）` へ更新済み、`README.md:42-43` にも掲載済み。 |
| **旧アーカイブ設計書 17 件・過去監査レポート 2 件** | 履歴記録としてステータス明記済み・`README.md` 登録済みのため現行化不要。 |
| **全 29 Markdown ファイルの相対リンク整合性** | `README.md`・`AGENTS.md`・`docs/*.md` の相対 Markdown リンクを全件検査し、リンク切れ **0 件**を確認。 |
| **`AGENTS.md` §6 プライバシー・秘匿情報準拠** | 全 Markdown 文書において実データ・実保有本数・実 GAS URL・実 ID・合言葉・メールアドレスの混入 **0 件**（すべて `<...>` プレースホルダ表記）。 |

---

## 3. 観点 3：開発における AI コスト効率（＋アプリ側 Gemini 相談の現状検証）

### 3.0 事前確認：アプリ実行時の Gemini 相談 5 フロー（修正パッケージ 2 後）→ **対応不要**

前回監査（2026-12-02）で中心課題だったアプリ実行時の Gemini 相談プロンプトは、修正パッケージ 2（PR #74〜#76）での対応完了を実測・実行検証で確認した。

| 相談フロー | 生成関数・根拠 | 修正前（`afbd899`） | 現在（`5faab66`） | 削減率・実装確認結果 |
| :--- | :--- | :---: | :---: | :--- |
| 新規登録・編集時再相談 | `buildGeminiConsultationPrompt`<br>`src/domain/geminiPrompt.ts:104-146` | 4,182 字 | 単体 **2,216 字**<br>一括 **2,376 字** | **-47.0% / -43.2%**。`allowBatch` 既定 `false`、編集時は初期折りたたみ・配列拒否回避（`GeminiConsultSection.tsx:30,50-56`）、`geminiParser.ts:217-457` の括弧対応 JSON 抽出＋数値単位救済＋7 本超過時先頭 6 本部分救済を実装済み。 |
| 相場目安の再推定 | `buildReferencePriceEstimatePrompt`<br>`src/domain/referencePriceEstimate.ts:116-156` | 1,641〜1,714 字 | **827 字** | **-49.6%〜-51.7%**。無関係な `description` ルール・`fetchedDate` エコー・二重エラー形式を撤去済み。 |
| URL からの説明修正 | `buildExplanationCorrectionPrompt`<br>`src/domain/explanationCorrection.ts:376-463` | 1,775〜2,650 字 | **1,166 字** | **-34%〜-56%**。誤解説全文の削除（アンカリング遮断）、送信済み URL エコー削除、補足検索限定、部分 `null` 救済を実装済み。 |
| 食事に合うお酒の相談 | `buildFoodPairingPrompt`<br>`src/domain/foodPairingPrompt.ts:620-734` | 15 銘柄: 3,023 字<br>200 銘柄: 28,771 字 | 14 グループ: **1,326 字**<br>200 グループ: **10,265 字** | **-64.3%**（200 グループ規模）。60 グループ閾値での味わい要約自動 OFF、`MAX_TASTE_SUMMARY_CHARS = 45`、`prefer_opened` 時未開封要約抑止、重複除去・100 字上限を実装済み。 |

これ以上の過度な圧縮は正確さ原則やプライバシー不変条件を損なうため、**アプリ側 Gemini 相談フローは「対応不要」**と判断する。

---

### 3.1 要対応の指摘（開発 AI コスト効率：全 3 件：`Must` 1 / `Should` 2）

#### [A2-M1] `docs/` 直下に履歴設計書・過去監査 23 ファイル（1,007.6 KiB / 89.9%）が正本 4 文書とフラット混在し、検索ノイズ 21〜76% を発生させている
- **重要度**: `Must`
- **検証済み箇所・実測値**:
  - `docs/*.md` 全体：**27 ファイル / 10,217 行 / 1,120.2 KiB（1,147,129 bytes）**。アプリ本体 `src/` 全体（856.2 KiB）および `tests/` 全体（715.8 KiB）の両方を上回る。
  - うち **現行正本 4 文書**（`architecture.md` 257L/21.2KiB、`requirements.md` 122L/15.6KiB、`step4-operations.md` 511L/52.1KiB、`decisions-and-incidents.md` 171L/23.8KiB）：**1,061 行 / 112.7 KiB（10.1%）**。
  - 残り **23 ファイルがフラット混在**：履歴設計書 21 件（8,396 行 / 897.6 KiB、80.1%）＋ 過去監査レポート 2 件（760 行 / 110.0 KiB、9.8%）＝ **9,156 行 / 1,007.6 KiB（89.9%）**。前回監査（2026-12-02 時点：22 ファイル / 844.5 KiB、当時は `C-Dev-N1`）から **1 日で +275.7 KiB（+32.6%）膨張**した。
  - リポジトリ全体（`.git`, `node_modules`, `dist`, `package-lock.json` 除外）での **履歴ドキュメント由来の実測 `grep` ノイズ率**：
    - `buildGeminiConsultationPrompt`: **45 / 59 件（76.3% ノイズ）**
    - `pendingRemotePhotos`: **21 / 44 件（47.7% ノイズ）**
    - `VALID_CATEGORIES`: **12 / 32 件（37.5% ノイズ）**
    - `executeFullSync`: **49 / 153 件（32.0% ノイズ）**
    - `referencePrice`: **135 / 485 件（27.8% ノイズ）**
    - `MASS_DELETE_OVERRIDE`: **25 / 94 件（26.6% ノイズ）**
    - `validateBackupData`: **18 / 85 件（21.2% ノイズ）**
- **何がどう困るのか（重要度の根拠）**:
  - 実装・レビューを行う AI エージェントが仕様確認やシンボル検索を行うたび、旧行番号や廃止案を大量に含む 45〜75 KiB 級の履歴設計書が検索上位・文脈に混入し、入力トークンを消費すると同時に「古い設計記述と現行実装の誤認」による手戻りを誘発する。全 27 ファイルが `docs/` 直下にフラット配置されているため、`!docs/archive/**` の 1 パターン除外も機能しない。
- **最小かつ具体的な推奨対応（ゲート：軽）**:
  - 履歴設計書 21 件（および過去監査レポート）を `docs/archive/` へ移動し、`docs/` 直下は現行正本 4 文書（＋最新監査レポートのみ、または監査レポートも `archive/`）に整理する。
  - 実測した参照更新箇所は計 **13 ファイル**のみ（`README.md` 21 リンク、`docs/decisions-and-incidents.md` 7、`docs/step4-operations.md` 3、`docs/architecture.md` 1、`src/` 内コメント参照 9 箇所）と限定的であり、併せて `AGENTS.md` に「通常の仕様探索では `docs/archive/` を除外する」旨を 1 行追記する。

#### [A2-S1] 高変更頻度の同期・ストレージ・GAS テスト 3 ファイルが 1,597〜2,547 行（64〜95 KiB）に肥大化し、毎回 2〜4 回の分割読込を強いている
- **重要度**: `Should`
- **検証済み箇所・実測値（直近 80 コミットの更新頻度 × ファイル規模）**:
  - `tests/syncService.test.ts`：**2,547 行 / 94.5 KiB**（リポジトリ最大ファイル、12 `describe`・直近 80 コミットで **5 回変更**）。単体・モック結合（`L116-1239`）とクライアント×GAS `vm` 結合（`L1240-2547` の 1,308 行）が 1 ファイルに同居。
  - `tests/storage.test.ts`：**1,873 行 / 74.5 KiB**（**リポジトリ最多更新：直近 80 コミットで 9 回変更**、13 `describe`・47 ケース）。プロダクション側の `src/storage/` は B-4a で 5 モジュールへ分割済みなのに、テスト側が単一ファイルのまま残存。
  - `tests/gasBackend.test.ts`：**1,597 行 / 63.9 KiB**（8 `describe`・39 ケース、直近 80 コミットで **4 回変更**）。PR #88〜#89 だけで末尾に 760 行（`L838-1597`）が追記された。
- **何がどう困るのか（重要度の根拠）**:
  - 変更が最も集中する同期・ストレージ・GAS 領域で PR を切るたびに、実装エージェント・レビューエージェント双方が 1 ファイルあたり 2〜4 回の分割読込（800 行 / ~46 KB ウィンドウ基準で約 15k〜28k 入力トークン）を費やしてフィクスチャと追記位置を把握する必要があり、`vitest run <subfile>` によるピンポイント反復も重くなる。
- **最小かつ具体的な推奨対応**:
  - プロダクションコードに一切触れず、これら高変更頻度の 3 ファイルのみ責務別（`storage` は CRUD／バックアップ／`syncDirty`／トランザクション、`syncService` は単体モックと GAS `vm` 結合、`gasBackend` は基本同期・M2/M3 と M5 累積・一時許可ガード）へ分割し、共通テストデータ生成を `tests/helpers/` へ抽出する。実行時リスクゼロで読込トークンを約 50〜65% 削減できる。

#### [A2-S2] ゲート「中」を含むパッケージでも 46〜65 KiB 級の独立長文設計書が生成され、`AGENTS.md` §4 の軽量化方針が空文化している
- **重要度**: `Should`
- **検証済み箇所・実測値**:
  - 直近 5 本のパッケージ設計書の平均サイズは **55.9 KiB（約 465 行）**：`docs/audit-fix-package1-design.md`（492L / 45.7 KiB）、`docs/opus-reaudit-fixes-design.md`（377L / 52.4 KiB）、`docs/audit-b-refactor-design.md`（515L / 57.9 KiB）、`docs/audit-fix-package2-design.md`（467L / 58.5 KiB）、`docs/audit-fix-package4-design.md`（476L / 65.1 KiB）。
  - 特に `docs/audit-fix-package2-design.md:8` は対象全 3 PR を **ゲート「中」** と分類しているにもかかわらず、467 行（58.5 KiB）の独立長文設計書を作成しており、`AGENTS.md` §4（「**中**…独立した長文設計書は必須とせず、簡潔な設計メモまたは PR 本文の設計条件チェックリストで進める」）と乖離している。
- **何がどう困るのか（重要度の根拠）**:
  - 50〜65 KiB 級の設計書を 1 本書くだけで約 15k〜20k 出力トークンを消費するうえ、後続 3〜6 本の実装 PR・レビューターンごとに再読込されて 1 パッケージあたり合計 100k〜200k 以上の入力トークンを増幅させ、さらに `[A2-M1]` の `docs/` 膨張（直近 1 日 +275.7 KiB）の直接原因になっている。
- **最小かつ具体的な推奨対応**:
  - `AGENTS.md` §4 の運用を徹底し、ゲート「中」は独立した `docs/*-design.md` を作らず PR 本文の設計条件チェックリストで完結させ、ゲート「重」でも設計書は「不変条件・変更仕様・チェックリスト」に絞った 150〜250 行目安に抑え、パッケージ完了後に `docs/archive/` へ格納する。

### 3.2 「対応不要」と判断した領域（観点 3：5 領域）

| 領域 | 確認結果・対応不要と判断した理由 |
| :--- | :--- |
| **アプリ実行時の Gemini 相談 5 フロー** | 上記 §3.0 のとおり、修正パッケージ 2（PR #74〜#76）でプロンプト長 -43%〜-64.3% 削減と JSON／数値文字列救済が完了済み。 |
| **プロンプト文面テストの脆弱性（旧 `C-Dev-S1`）** | パッケージ 2 で 5 つの Gemini テストファイル内のプロンプト文面アサーションは 136 件（前回監査時点）から実質 **12〜15 件**（`「不明」`・`最大6本`・`100字以内`・削除済みヘッダ非混入等の不変条件確認のみ）へ削減済み。 |
| **既存のエラー／警告日本語文面テスト** | `tests/` 全 28 ファイルで日本語エラー文言アサーションが計 **75 行**（`validation.test.ts` 23 行、`geminiBatchImport.test.ts` 22 行、`geminiImport.test.ts` 13 行等）残るが低変更頻度であり、一括リファクタは逆にコスト超過。`AGENTS.md` §3 の「文面変更で落ちた箇所から順次構造・コード検証へ置換」で十分。 |
| **プロダクション側の大型ファイル分割** | `gas/Code.gs`（1,724L / 4 回変更）、`geminiParser.ts`（1,009L）、`syncService.ts`（997L / PR #82 で Phase 1〜4 ヘルパー分割済）、`App.tsx`（915L）、`bottleCountAdjustment.ts`（936L）、`explanationCorrection.ts`（804L）や低更新テスト（`foodPairingPrompt.test.ts` 等）は変更頻度が低い、または GAS 単一ファイル制約・デプロイリスクがあるため強制分割は ROI マイナス。 |
| **エージェント設定・検証スクリプト・CI ツール群** | `AGENTS.md`（71 行）・`docs/architecture.md`（257 行）は簡潔に構造化されており、`package.json:10-16` で個別 `verify:*` サブスクリプトが分離済み、`.github/workflows/verify.yml`（26 行）も最小構成で余分なコストなし。 |

---

## 4. 推奨対応の優先度整理（参考案・本 PR スコープ外）

本 PR は監査レポートの作成のみ（コード・既存文書変更なし）であり、後続で対応を進める場合は次の 3 小パッケージへ整理すると最小リスクで効果が高い。

| 順序 | パッケージ案 | 対象指摘 | 推奨ゲート（`AGENTS.md` §4） | 期待効果 |
| :-: | :--- | :--- | :---: | :--- |
| **1** | **ドキュメント現行化＋`docs/archive/` 分離** | `[D2-M1]`〜`[D2-S2]`, `[A2-M1]` | **軽**（docs-only、一部 `src/` コメント調整のみなら軽〜中） | 正本・判断ログ・運用手順の一致回復、`docs/` 検索ノイズ（21〜76%）の即時解消 |
| **2** | **ローカル入力検証補完＋自動同期クールダウン連携** | `[R2-M1]`, `[R2-S1]` | **重**（`syncService.ts` 送信前検証を含む） | 不正日付・小数 `vintageYear` によるシート汚染＝全端末同期不能の根絶、一時許可切替時の無駄打ち解消 |
| **3** | **バンドル遅延ロード＋高頻度テスト 3 ファイル分割** | `[R2-S2]`, `[A2-S1]` | **中**（`App.tsx` 遅延化）／テストのみ | 初期バンドル 500 kB 超過回避、同期・ストレージ・GAS 変更時の AI 読込トークン -50〜65% |

※ `[A2-S2]`（ゲート「中」での独立長文設計書抑止）は、次回開発サイクルからの `AGENTS.md` §4 運用徹底のみで完了できる。

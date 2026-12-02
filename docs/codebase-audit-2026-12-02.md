# sake-collection 全体監査レポート（2026-12-02）

- **監査日**: 2026-12-02
- **対象スナップショット**: `main`（`afbd899`、PR #67 マージ時点）
- **監査範囲**: リポジトリ全体（`src/`, `gas/`, `functions/`, `public/`, `scripts/`, `tests/`, `docs/`, `AGENTS.md`, `README.md`, ビルド・検証設定）
- **成果物種別**: 監査レポートのみ（docs-only PR。本 PR ではコード・既存ドキュメントの修正は一切行わない）
- **標準検証ベースライン**: `npm run verify` exit 0（6 ステップ全通過、28 テストファイル・487 テスト全通過、`dist/assets/index-*.js` は Vite 表示 473.53 kB / UTF-8 実ファイルサイズ 516,983 bytes / gzip 143.78 kB）

> **前回監査（2026-11-29 / PR #51）からの位置づけ**: 前回監査レポート（[docs/codebase-audit-2026-11-29.md](codebase-audit-2026-11-29.md)）の優先度 A・B パッケージ（A-1〜A-4、B-1〜B-4b）は PR #53〜#62 で完了し、さらに PR #56（一覧相場目安表示）、PR #63〜#64（復元時削除済み写真除外・同期タイブレーク統一）、PR #65〜#67（低頻度自動同期）がマージされている。本レポートは `afbd899` の実コード・実ドキュメントをゼロベースで再精査し、**①リファクタリング対象、②ドキュメントドリフト、③アプリの Gemini 相談まわりを中心とする余分な AI コスト**を重要度（`Must` / `Should` / `Nit`）およびファイル・行番号の根拠つきで整理した。

---

## 0. エグゼクティブサマリー

### リポジトリ規模スナップショット（`afbd899` 実測）

| 区分 | ファイル数 | 行数 | 内訳・備考 |
| :--- | ---: | ---: | :--- |
| `src/`（アプリ本体） | 70 | 22,471 | UI 31（27 + `bottle-form/` 4）、domain 20、storage 8、hooks 2、services 2、utils 2、types/data/entry 等 5 |
| `tests/`（恒常テスト） | 29 | 15,391 | Vitest 28 ファイル（487 ケース・1.74 秒）＋ GAS 用 `node:vm` ハーネス 1 ファイル |
| `docs/`（設計・運用文書） | 22 | 7,885 | 正本 4 文書（997 行 / 100.7 KB）＋ 履歴設計書・監査レポート 18 文書（6,888 行 / 743.8 KB） |
| `gas/`・`functions/`・`public/sw.js` | 4 | 2,022 | `gas/Code.gs`（1,427 行）、`functions/api/sync-config.ts`（356 行）、`public/sw.js`（229 行）、`appsscript.json`（10 行） |
| `scripts/verify-data.ts` | 1 | 654 | 6 項目の機械検証（`verify:data` およびビルド後 `verify:dist`） |

### 観点別・重要度別サマリー

| 観点 | Must | Should | Nit | 計 |
| :--- | :---: | :---: | :---: | :---: |
| **1. リファクタリング対象（保守性・重複・責務・潜在バグ）** | 4 | 9 | 3 | 16 |
| **2. ドキュメントドリフト（`architecture.md`・`README.md`・`docs/`）** | 4 | 4 | 6 | 14 |
| **3. 余分な AI コスト（アプリ Gemini 相談まわり中心）** | 3 | 3 | 1 | 7 |
| *(参考・別軸)* 開発・保守時の二次的 AI コスト | 0 | 1 | 1 | 2 |
| **合計** | **11** | **17** | **11** | **39** |

### 総評：堅実化した土台と、新たに顕在化した 3 つの重点課題

PR #53〜#62 の大規模リファクタリングにより、前回監査の主要課題（フォームリセット、SW キャッシュ消失リスク、CI での `dist/` 未検証、UI プリミティブ重複、`BottleFormModal`/`db.ts` 肥大化、一覧の全写真一括ロード）は大幅に改善され、検証網も 487 テスト＋6 ステップ `npm run verify` へ強化された。

一方で、`afbd899` 時点の全体精査では次の 3 点に明確な課題が残っている：

1. **自動同期・代表写真オンデマンド化との接点で生まれた実害バグ・メモリ負荷（観点 1・Must 4 件）**:
   - 全クリア（`clearAll`）後に `SyncSection` に旧設定が残留し、手動同期後も `meta.syncConfig` が `null` のままになって**自動同期が永続的にサイレント停止するバグ**。
   - 自動同期の実行中（`inFlight`）と破壊的操作（復元・サンプル投入・全削除）／空端末復元の排他欠如。
   - 1 時間ごとの自動同期（変更 0 件の Pull 含む）のたびに全写真の Base64 `dataUrl` が **2 回メモリへフルロード**される構造。
   - `BottleDetailModal` で非先頭の代表写真を持つ複数写真ボトルを開くと、ロード完了時に先頭写真へジャンプする UI バグ。
2. **PR #54〜#67 の高速マージに伴うドキュメントの未同期（観点 2・Must 4 件）**:
   - 実装済みの `docs/auto-sync-design.md`・`docs/audit-b-refactor-design.md` が「未実装／実装前」のまま `README.md` にも未掲載。
   - `docs/decisions-and-incidents.md` が PR #53 で更新停止しており、`DEC-012` の「未決事項」記述が PR #64 実装と矛盾している。
   - `docs/step4-operations.md` や `docs/requirements.md` に低頻度自動同期や最新運用が未反映。
3. **アプリの Gemini 相談プロンプトの肥大化とトークン／リトライ浪費（観点 3・Must 3 件）**:
   - 食事ペアリング相談は、デフォルト（`includeTasteSummary: true`・`prefer_opened`）のまま上限なしで全在庫をダンプするため、100〜250 銘柄で **14.8k〜35.7k 字（約 8.8k〜27.8k 入力トークン）** に膨張する。
   - 登録相談プロンプトは当初想定（約 1,650 字）の約 2.5 倍の **4,182 字** まで肥大化しており、編集モードでも配列・`cropBox` ルールを送って取り込み側で拒否する矛盾や、6 本一括時の整形 JSON 出力肥大化・7 本以上全損破棄によるリトライリスクを抱えている。
   - URL 指定の説明修正では「流用禁止」と明記した既存の誤解説（300〜500 字）を毎回全文送信し、入力トークン浪費と誤情報アンカリングを同時に引き起こしている。

---

## 1. 観点 1：リファクタリング対象（保守性・重複・責務・潜在バグ）

### 1.1 Must（実害バグ・データ整合性リスク・重大なメモリ負荷）

#### [R-M1] `clearAll()` 後の `SyncSection` 状態不整合と自動同期の永続サイレント停止
- **重要度**: `Must`
- **根拠**:
  - `src/components/DataManagementView.tsx:204-227`
  - `src/storage/backupStorage.ts:476-483`（`clearDatabase()` が `meta` ストアを全消去）
  - `src/storage/useCollection.ts:123-127, 315-318`
  - `src/components/SyncSection.tsx:31-32, 58-84, 140-143`
  - `src/services/syncService.ts:364-376`, `src/services/autoSyncService.ts:111`
- **事象と影響**:
  - `useCollection.refresh()` が初回以降の再読込で画面をアンマウントしなくなった結果、「全データを削除して初期化（`clearAll`）」で IndexedDB の `meta`（`syncConfig`・`lastSyncAt` を含む）が全消去されても、`SyncSection` の React state に旧 `config` と旧 `lastSyncAt` が残留する（画面は「接続可能」のまま）。
  - この状態で「今すぐ同期」を実行すると、`SyncSection.tsx:141` が古いインメモリ `config` を `executeFullSync({ config })` へ直接渡すため、`syncService.ts:365-376` の `getSyncConfig()` / `fetchAutoSyncConfig()` → `saveSyncConfig()` 経路を素通りする。結果として手動同期は成功しても IndexedDB 上の `meta.syncConfig` は `null` のまま残り、以後の自動同期（`autoSyncService.ts:111`）が `reason: 'unconfigured'` で永続的にサイレントスキップされる。
- **推奨リファクタリング**:
  - `clearAll()` 後に `SyncSection` 側の設定・`lastSyncAt` を再初期化する通知（prop 連携または購読イベント）を追加するとともに、`handleSyncNow` から `config` を明示渡しせず常に `executeFullSync()` 側で IndexedDB から解決させる（または設定未保存時に再保存する）。

#### [R-M2] 自動同期実行中（`inFlight`）と破壊的操作／空端末復元の競合
- **重要度**: `Must`
- **根拠**:
  - `src/components/DataManagementView.tsx:146-227, 266-323`
  - `src/components/EmptyCollectionBanner.tsx:20-40, 62-97`
  - `src/services/syncService.ts:109-144, 336-351`
  - `src/storage/syncStorage.ts:41-214`
- **事象と影響**:
  - `SyncSection.tsx:86-124` は `subscribeSyncState` で同期実行中のボタン無効化を行っているが、`DataManagementView` の破壊的操作（バックアップ復元・サンプルデータ投入・全データ削除）は `isSyncInProgress()` を確認していない。
  - 起動時・フォアグラウンド復帰時の自動同期（Phase 1〜3 の通信待ち）と並行してユーザーが全削除・サンプル投入・バックアップ復元を実行すると、直後に Phase 4（`commitSyncResultToDb`）が走り、直前に操作したローカル DB をリモートデータで上書き・混在させるリスクがある。
  - また `EmptyCollectionBanner.tsx:24-40` も `subscribeSyncState` 未購読のため、自動同期実行中に「クラウドからデータを復元」を押すと `SYNC_IN_PROGRESS_ERROR_MESSAGE` でエラー表示となる。
- **推奨リファクタリング**:
  - `useSyncInProgress()` 共通フックを抽出し、`SyncSection`・`DataManagementView`（復元／サンプル／全削除の無効化およびハンドラ先頭ガード）・`EmptyCollectionBanner` の 3 箇所で排他状態を共有する。

#### [R-M3] 同期処理（1 時間ごとの自動同期を含む）のたびに全写真の Base64 `dataUrl` が 2 回フルロードされる
- **重要度**: `Must`
- **根拠**:
  - `src/services/syncService.ts:438, 474, 495, 517, 531-533, 549`
  - `src/storage/photoStore.ts:28-35`
  - `src/storage/syncStorage.ts:61-62`
  - `src/domain/syncMerge.ts:154, 207, 333`
- **事象と影響**:
  - PR #62（B-4b）で一覧画面の代表写真限定ロードは達成されたが、同期経路には全写真の `dataUrl` フルロードが 2 箇所残存している：
    1. `syncService.ts:438`（および M1 補正時 `L474`）が `getAllPhotos()` で全写真の Base64 `dataUrl` を一括読み込みし、Phase 1〜3 の通信完了までメモリ上に保持している。しかし `reconcilePhotosWithBottles()` と `syncService.ts:531-533` が必要なのは `PhotoSyncMeta` と `hasDataUrl: boolean` のみであり、実データ送信を行う Phase 2 ではすでに `getPhoto(pid)`（`L549`）で 1 枚ずつ読み直している。
    2. Phase 4 の `commitSyncResultToDb()`（`syncStorage.ts:61-62`）でも `await photoStore.getAll()` で全写真を再読込しているが、実際に使っているのは `existingPhotos.map((p) => p.id)` の ID 集合のみである。
  - PR #66〜#67 の自動同期導入により、変更 0 件の定例 Pull でも 1 時間ごとに全写真の Base64 が 2 回ヒープへ展開される構造となっており、写真枚数増加時のスマートフォン OOM・GC 停止リスクが高い。
- **推奨リファクタリング**:
  - `photoStore.ts` にカーソル走査で `dataUrl` 文字列を保持しないメタ取得関数（例: `getAllPhotoSyncMetasWithPresence()`）を追加して `syncService.ts` から呼び出し、`syncStorage.ts:61` は `photoStore.getAllKeys()` に置き換える。

#### [R-M4] `BottleDetailModal` で複数写真かつ非先頭代表写真のときに表示画像がジャンプする
- **重要度**: `Must`
- **根拠**:
  - `src/components/BottleDetailModal.tsx:70, 77-93, 231-253`
  - `src/storage/useBottlePhotos.ts:22-27, 47-51, 72-76`
- **事象と影響**:
  - `photoIds = [p1, p2]` かつ `primaryPhotoId = p2` のボトルを開くと、初期レンダーでは `primaryPhotoMap` にある `p2` のみが `bottlePhotos = [p2]` として返り、`activePhotoIndex = 0` で代表写真 `p2` が表示される。
  - 直後に `useBottlePhotos` の `getPhotosByIds([p1, p2])` が完了して `bottlePhotos` が `[p1, p2]` へ更新されると、`activePhotoIndex = 0` のまま表示対象が突然 `p1` へ切り替わり、詳細画面の初期表示も代表写真ではなくなる。
- **推奨リファクタリング**:
  - 選択状態をインデックス（`activePhotoIndex: number`）ではなく写真 ID（`selectedPhotoId: string | null`）で保持し、未選択時や該当 ID 不在時は `resolveEffectivePrimaryPhotoId` で代表写真を優先表示する。

---

### 1.2 Should（保守性・責務分離・検証漏れ・重複・エッジケース）

#### [R-S1] 同期受信ボトル（`metaResponse.bottles`）のクライアント側スキーマ検証欠如と GAS 検証の偏り
- **重要度**: `Should`
- **根拠**: `src/services/syncService.ts:515-520, 660-669, 701-709`, `gas/Code.gs:270-318`
- **内容**: ダウンロード写真（`downloadRes.photos`）は `syncService.ts:661` で `validatePhotoRecord` を通しているが、同期受信ボトル（`metaResponse.bottles`）は `validateBottleRecord` を通さず直接 IndexedDB へコミットしている。`gas/Code.gs:270-318` の `validateBottlePayload` も主要 9 項目のみの検査（`categoryAttributes`・状態と日付の整合・`purchaseInfo`・`referencePrice`・`primaryPhotoId ∈ photoIds` は未検査）であるため、シート破損や手動編集で不正なボトルが混入するとローカル保存後にバックアップ自己検証（`exportBackupBlob`）が失敗する状態になり得る。
- **推奨リファクタリング**: Phase 1 受信直後に `metaResponse.bottles` を `validateBottleRecord` で検証し、不正データ時は fail-closed で同期を中止する。

#### [R-S2] 単一 JS バンドルの肥大化と全モーダル・サンプルデータ本体の同期 import
- **重要度**: `Should`
- **根拠**:
  - ビルド実測: `dist/assets/index-DK8wzV0n.js` は Vite 表示 **473.53 kB**（UTF-16 文字長ベース）、実ファイルサイズ **516,983 bytes（504.9 KiB）** / gzip 143.78 kB
  - `src/App.tsx:34-43`（9 モーダル／画面をすべて同期 import）
  - `src/components/BottleFormModal.tsx:54-57`（子モーダル 4 個を同期 import）
  - `src/data/sampleData.ts`（748 行：`syncMerge.ts:2`, `EmptyCollectionBanner.tsx:3`, `backupStorage.ts:7` から静的 import）
  - `vite.config.ts:48-58`（`sakePwaPrecachePlugin` が `dist/assets/*.js` を自動収集）
- **内容**: `docs/audit-b-refactor-design.md:35` では「SW 全チャンクプリキャッシュのため `React.lazy` は見送り」と整理されていたが、自動同期等の追加により UTF-8 実サイズは 500 KiB を超え、Vite 警告（500 kB）の目前に達している。特に `sampleData.ts`（748 行）は `SAMPLE_BOTTLE_IDS`（ID 配列）と `SAMPLE_BOTTLES.length` 参照のためだけに毎回初期バンドルへ丸ごと含まれている。
- **推奨リファクタリング**: まず `sampleData.ts` から `SAMPLE_BOTTLE_IDS` / `SAMPLE_BOTTLE_COUNT` だけを軽量モジュールへ分離し、サンプルデータ本体は `loadSampleData()` 時の動的 `import()` へ切り出す（`<Suspense>` の複雑性を増やさず即効で初期バンドルを削減可能）。今後さらに肥大化する段階でモーダル群の `React.lazy` 化を検討する。

#### [R-S3] `BottleCountAdjustmentModal` の `useEffect` 依存による自動同期完了時の編集中リセットリスク
- **重要度**: `Should`
- **根拠**: `src/components/BottleCountAdjustmentModal.tsx:77-89`, `src/App.tsx:71-78, 832-840`
- **内容**: `BottleCountAdjustmentModal.tsx:89` の初期化 `useEffect` が `[isOpen, groupKey, initialTotal, initialOpened]` に依存しているため、本数調整モーダル操作中にバックグラウンド自動同期が完了して対象銘柄の在庫数が変化すると、入力中の目標本数・減少モード・日付・個別対象差し替えが通知なく全リセットされる。
- **推奨リファクタリング**: 初期化 `useEffect` のトリガーをオープン時／`groupKey` 切替時に限定し、編集中に在庫が変化したケースは既存の楽観的同時実行チェック（`expectedCurrentTotal` / `expectedCurrentOpened`）または明示的な変更通知に委ねる。

#### [R-S4] 複数ストア `readwrite` トランザクションの `abortTransactionSafely` 適用漏れ（5 関数）
- **重要度**: `Should`
- **根拠**:
  - 未適用: `src/storage/bottleStore.ts:45-68, 272-337`, `src/storage/syncStorage.ts:41-214, 228-268`, `src/storage/backupStorage.ts:438-471`
  - 適用済み（対比）: `src/storage/bottleStore.ts:97-119, 172-263, 371-438`, `src/storage/backupStorage.ts:272-428`
- **内容**: 一部の書き込み関数のみ `try / catch` で `abortTransactionSafely(tx)` を呼んでおり、`saveBottleWithPhotos`・`deleteBottle`・`commitSyncResultToDb`・`bumpLocalRecordsUpdatedAt`・`loadSampleData` では途中の `put` 失敗時（例: `QuotaExceededError`）に `tx.done` が未処理拒否になる余地がある。
- **推奨リファクタリング**: `dbConnection.ts` に共通の `runReadWriteTx(stores, fn)` ヘルパーを導入し、全 `readwrite` トランザクションの異常系ロールバック処理を統一する。

#### [R-S5] `ReuseBottlePickerModal` の独自検索による属性検索漏れと、UI 層からの `getPhotosByIds` 直接呼び出し重複
- **重要度**: `Should`
- **根拠**: `src/components/ReuseBottlePickerModal.tsx:4, 49-88`, `src/components/BottleFormModal.tsx:37, 165-184, 355-396`, `src/storage/useBottlePhotos.ts:15-77`
- **内容**:
  - `ReuseBottlePickerModal.tsx:74-88` は `src/domain/searchAndFilter.ts` の `filterBottles` を使わず独自フィルタしているため、蔵元・産地・品種・蒸留所などの `categoryAttributes` が検索対象から漏れている（意図的な仕様差なら設計コメントで明示、そうでなければ `filterBottles` ベースへ寄せるべき）。
  - `BottleFormModal.tsx:37` と `ReuseBottlePickerModal.tsx:4` が `../storage/db` の `getPhotosByIds` を UI 層から直接呼び出し、「キャッシュ確認 → 不足分 `getPhotosByIds` → キャンセル制御」の定型処理を `useBottlePhotos.ts` と合わせて 3 箇所で重複実装している。
- **推奨リファクタリング**: オンデマンド写真解決ロジックを `src/storage/` 側の共通フック／ヘルパーへ集約し、UI コンポーネントから `storage/db` への直接依存を減らす。

#### [R-S6] 肥大化モジュールの残存と `gas/Code.gs` の Lint 対象外
- **重要度**: `Should`
- **根拠**:
  - `gas/Code.gs`（1,427 行、`handleSyncMetadata` 単体 269 行 `L988-1256`、`eslint.config.js:11` は `.gs` を対象外）
  - `src/domain/geminiPrompt.ts`（1,027 行：5 責務混在）
  - `src/domain/bottleCountAdjustment.ts`（941 行：6 責務混在）
  - `src/App.tsx`（912 行：モーダル 10 種の開閉・通知 state 14 個＋JSX 400 行超）
  - `src/components/BottleCountAdjustmentModal.tsx`（845 行）
  - `src/domain/explanationCorrection.ts`（825 行：SSRF 検証・プロンプト・出典マージ・解析・差分・状態機械）
  - `src/components/BottleFormModal.tsx`（777 行）
  - `src/services/syncService.ts`（728 行、`executeFullSyncInternal` 単体 375 行 `L353-728`）
- **推奨リファクタリング**: 全面リライトは過剰投資だが、今後の改修に合わせて ①`syncService.ts` の Phase 1〜4 をプライベート関数へ分割、②`eslint.config.js` に `gas/Code.gs` 向け軽量ブロック（`no-undef` 等）追加、③`geminiPrompt.ts` のプロンプト構築と JSON パーサー分離を段階的に行うと保守性が高い。

#### [R-S7] 横断的なコード重複の残存（6 系統）
- **重要度**: `Should`
- **根拠**:
  1. **写真クローン処理の 2 重実装**: `src/domain/bottleForm.ts:309-331`（`clonePhotosForBottle`）と `src/storage/photoStore.ts:206-227`（`buildClonedPhotoRecord`）が同一仕様を別々に実装。
  2. **日付入力＋ショートカットボタン UI の 3 箇所重複**: `src/components/BulkOpenConfirmModal.tsx:91-138`、`src/components/BottleCountAdjustmentModal.tsx:523-569`、`L603-643`。
  3. **`vintageYear` ハードコード＆キャストの 7 箇所重複**: `categories.ts` に `CATEGORY_ATTRIBUTE_DEFS`（`inputType: 'number'`）が正本化されたにもかかわらず、`src/domain/validation.ts:208`・`src/domain/geminiPrompt.ts:577` が `key === 'vintageYear'` を直書きし、さらに `BottleDetailModal.tsx:131-134`・`BottleCountAdjustmentModal.tsx:116-119`・`BulkOpenConfirmModal.tsx:147-149`・`sortAndGroup.ts:64-69, 215-218`・`foodPairingPrompt.ts:467` で `(categoryAttributes as { vintageYear?: number | null }).vintageYear ?? null` を反復記述。
  4. **`isInStockBottle` 判定の重複**: `src/domain/bottleCountAdjustment.ts:120` と `src/domain/foodPairingPrompt.ts:103` に同一の非公開関数があり、`App.tsx:114, 241`・`sortAndGroup.ts:159`・`photoUtils.ts:160`・`DataManagementView.tsx:231` にインライン散在。
  5. **`resolveEffectivePrimaryPhotoId` の再実装残存**: `src/domain/bottleUtils.ts:201-206`、`src/components/BottleFormModal.tsx:163, 378-381`、`src/components/GeminiBatchImportModal.tsx:40-45`。
  6. **`SyncSection` 内の設定再同期処理重複＋古いクロージャ参照**: `src/components/SyncSection.tsx:105-116`（`subscribeSyncState` 内）と `L171-176`（`handleSyncNow` の `finally` 内）で同一処理が重複しており、`L172` 側は古いクロージャ値 `config?.updatedAt` を参照している。
- **推奨リファクタリング**: `getBottleVintageYear(bottle)` / `isInStockBottle(bottle)` をドメイン層へ集約し、写真クローン・日付入力 UI・`SyncSection` の設定再読込ヘルパーを共通化する。

#### [R-S8] バックアップ復元確認モーダルの写真枚数表示が削除済み写真を除外していない（PR #63 とのズレ）
- **重要度**: `Should`
- **根拠**: `src/components/DataManagementView.tsx:125-131, 389-395` vs `src/storage/backupStorage.ts:310, 349, 419`
- **内容**: PR #63 により `importBackupData` は `deleted: true` の写真を保存除外して有効写真件数のみ返すようになったが、`DataManagementView.tsx:130` の確認モーダルは `valResult.data.photos.length`（削除済み含む）を表示するため、確認画面と復元完了バナーの写真枚数が一致しないケースがある。
- **推奨リファクタリング**: `DataManagementView.tsx:130` を `valResult.data.photos.filter((p) => !p.deleted).length` へ揃える。

#### [R-S9] サンプルデータ入りバックアップ復元時の `pendingBackupRestoreAt` 残留
- **重要度**: `Should`
- **根拠**: `src/storage/backupStorage.ts:390-405`（対比 `L453-463`）、`src/storage/syncStorage.ts:316-337`
- **内容**: `importBackupData` でサンプルデータを含むバックアップを復元すると、`isSampleDataLoaded: true`・`syncDirty: false` としつつ `pendingBackupRestoreAt` に `restoredAt` を書き込んでしまう。これにより `hasUnsyncedLocalChanges()`（`syncStorage.ts:333-335`）が `true` を返す不整合が生じる（自動同期自体は `isSampleDataLoaded` ガードで抑止されるため誤同期は起きない）。
- **推奨リファクタリング**: `isSample === true` のときは `metaStore.delete('pendingBackupRestoreAt')` にする（`loadSampleData()` と統一）。

---

### 1.3 Nit（軽微な改善・デッドコード・型安全性）

#### [R-N1] デッドコード・到達不能分岐・未参照 export・バレル位置づけの整理
- **重要度**: `Nit`
- **根拠**:
  - `src/storage/syncStorage.ts:427-430`（`clearSyncDownloadCache`、`src/storage/db.ts:65` からも再 export）：テスト含めリポジトリ全体で参照 0 件。
  - `src/components/BottleFormModal.tsx:244-268`：`onBatchSubmit` 未指定時の 25 行フォールバック分岐だが、唯一の呼び出し元 `App.tsx:887` が常に `onBatchSubmit` を渡しており到達不能（かつループ逐次保存で非原子的）。
  - 外部未参照 export：`src/services/syncService.ts:168`（`isOfflineOrNetworkError`）、`src/domain/geminiPrompt.ts:508`（`validateSingleGeminiItem`）、`src/domain/bottleCountAdjustment.ts`（`BASE_MAX_TOTAL_COUNT`, `MAX_ADD_PER_ADJUSTMENT`）、`src/domain/photoUtils.ts:7-8`（`MAX_IMAGE_DIMENSION`, `JPEG_QUALITY`）、`src/domain/explanationCorrection.ts:26`（`EXPLANATION_CORRECTION_ERROR_CODES`）、`src/domain/referencePriceEstimate.ts:25`（`REFERENCE_PRICE_ESTIMATE_ERROR_CODES`）、`src/storage/dbConnection.ts`（`DB_NAME`, `DB_VERSION`）。
  - `src/storage/db.ts:1-9`：全呼び出し元（`src/` 7 箇所・`tests/` 6 ファイル）が `storage/db` のみから import しており、実質的にストレージ層の公開ファサードとして機能しているため、コメントを「互換バレル」から「公開エントリポイント」へ明確化すると意図が通りやすい。

#### [R-N2] 型アサーション（`as`、59 箇所・`as any` は 0 件）のホットスポット整理
- **重要度**: `Nit`
- **根拠**:
  - `src/domain/bottleUtils.ts:277-285`：`findDuplicateBottles` が 4 項目のみのダミーオブジェクトを `as BottleRecord` へ強制キャストして `generateGroupKey()` へ渡している（`generateGroupKey` の引数型を `Pick<BottleRecord, 'name' | 'category' | 'volumeMl' | 'categoryAttributes'>` に狭めれば解消）。
  - `src/domain/validation.ts:386, 389, 392, 395` および `src/domain/geminiPrompt.ts:524`：直前の `typeof` / 型ガード後に不要な `as number` / `as string` / `as SakeCategory` が残存。

#### [R-N3] 軽微なライフサイクル・描画／I/O 最適化
- **重要度**: `Nit`
- **根拠**:
  - `src/components/FoodPairingConsultModal.tsx:64-72, 93-96, 106`：`buildFoodPairingPrompt` が入力文字変化のたびに内部で `collectPairingSections` を再実行しており `filteredSections` と二重計算になっているほか、`L106` の `createInitialFoodPairingInput(bottles)` が毎レンダーで全ボトルを再走査している（`L59` で計算済みの `inventorySummary` を再利用可能）。
  - `src/components/GeminiConsultSection.tsx:49`：`setTimeout(() => setCopied(false), 3000)` がアンマウント／連続クリック時にクリアされない（`GeminiWizardModal.tsx:100-118` と同様に ref 管理が望ましい）。
  - `src/components/SyncSection.tsx:58-84`：`loadInitialState` にアンマウントキャンセルガード（`active` フラグ）がない（直下の `subscribeSyncState` effect `L87` にはあり）。
  - `src/components/BottleFormModal.tsx:419` ＋ `src/storage/bottleStore.ts:324-326`：テキストのみ編集時でも既存の未変更写真全件を `photoStore.put(photo)` で再書込している（新規・差し替え写真のみ渡すことで大容量 IDB 書込を削減可能）。
  - `src/storage/useCollection.ts:236-254`：`changeBottleStatus` が React state の `allBottles.find(...)` に依存しているため更新のたび関数参照が変わり、DB 最新値ではなく描画時スナップショットを基点に上書きする構造になっている（`getBottle(bottleId)` 参照へ変更すると安全）。

---

## 2. 観点 2：ドキュメントドリフト（`architecture.md`・`README.md`・`docs/` と実装の乖離）

### 2.1 Must（ステータス虚偽・正本記録の重大な欠落・参照漏れ）

#### [D-M1] `docs/auto-sync-design.md` のステータスが「未実装」のまま
- **重要度**: `Must`
- **根拠**:
  - ドキュメント: `docs/auto-sync-design.md:4`（`ステータス: 設計確定待ち（未実装）`）、`L14`（`現在は手動同期のみを提供しており`）、`L419-424`（受入チェックリスト未チェック）
  - 実装・正本: PR #66（`9673c23`）・PR #67（`afbd899`）で全実装・マージ済み（`src/domain/autoSyncPolicy.ts:1-116`, `src/services/autoSyncService.ts:1-157`, `src/hooks/useAutoSync.ts:1-72`, `src/storage/syncStorage.ts:205-209, 292-337`, `src/App.tsx:71-78`, `src/components/SyncSection.tsx:34-35, 86-124`）。正本 `docs/architecture.md:3, 180-189` は既に「自動同期導入反映」と記述しており矛盾している。
- **推奨対応**: 他アーカイブ設計書（例: `docs/list-reference-price-design.md:4`）と同様に `ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）` へ更新する。

#### [D-M2] `docs/audit-b-refactor-design.md` のステータスが「実装前」のまま
- **重要度**: `Must`
- **根拠**:
  - ドキュメント: `docs/audit-b-refactor-design.md:4`（`- **ステータス**: 設計案（実装前）`）および §2.4〜§5.4 の完了チェックボックス（未チェック）
  - 実装: 設計した全 6 PR（B-1: PR #57 `acc891c`、B-2a: PR #58 `ec019ca`、B-2b: PR #59 `555cf96`、B-3: PR #60 `cc52b62`、B-4a: PR #61 `fd0a69f`、B-4b: PR #62 `0ef6c41`）がすべて実装・マージ済み。
- **推奨対応**: ステータスを `実装済（履歴記録・現行仕様は docs/architecture.md を参照）` へ更新する。

#### [D-M3] `README.md` のドキュメント一覧に実装済み設計書 2 件が欠落
- **重要度**: `Must`
- **根拠**: `README.md:22-39`（`### 3. 設計アーカイブ（実装済・履歴記録）`）
- **内容**: `docs/` 配下全 22 ファイルのうち、以下の 2 ファイルのみ `README.md` に掲載がない：
  - `docs/audit-b-refactor-design.md`
  - `docs/auto-sync-design.md`
- **推奨対応**: 両ファイルを `README.md` §3 へ追記する（本監査レポート `docs/codebase-audit-2026-12-02.md` も必要に応じて §2 へ追記）。

#### [D-M4] `docs/decisions-and-incidents.md` が PR #53 で更新停止し、`DEC-012` の「未決事項」記述が実装と矛盾
- **重要度**: `Must`
- **根拠**:
  - ドキュメント: `docs/decisions-and-incidents.md:120-126`（最終記録が `DEC-012（2026-11-29）` / PR #53 `eb6df02`）。特に `L125` に「`mergePhotoSyncMetas` と `gas/Code.gs` 間の `driveFileId` タイブレーク優先順は未決事項」と記載。
  - 実装:
    - PR #64（`ad3ad58`, `src/domain/syncMerge.ts:108-109`）で `remote.driveFileId ?? local.driveFileId ?? null` のサーバー優先に統一され、`DEC-012` の未決事項は解消済み。
    - PR #54〜#67 で実施された重要判断（監査 A-2〜A-4 のゲート 3 段階化・`verify:dist` 追加、B-4 のストレージ分割と代表写真オンデマンド化、PR #63 バックアップ復元時の削除済み写真除外、PR #65〜#67 低頻度自動同期の導入判断）が未記録。
- **推奨対応**: `DEC-012` の未決事項解消を反映し、PR #54〜#67 の主要判断を `DEC-013` 以降として追記する。

---

### 2.2 Should（正本仕様・運用手順の陳腐化・重要設計の記載漏れ）

#### [D-S1] `docs/step4-operations.md` の参照正本が旧アーカイブのままで、自動同期の運用手順が未反映
- **重要度**: `Should`
- **根拠**:
  - ドキュメント: `docs/step4-operations.md:5`（`正本設計書: docs/step3-4-design.md`）、`L48, 315-322`（§1 構成図・§6.1 同期の基本操作が手動同期のみ）、`L349`（§6.3 の `UNAUTHORIZED` 自動再取得を「今すぐ同期」時に限定表記）
  - 実装・正本: `AGENTS.md:3` の現行仕様正本は `docs/architecture.md`。自動同期（`src/hooks/useAutoSync.ts:20-72`, `src/services/autoSyncService.ts:79-157`, `src/domain/autoSyncPolicy.ts:11-116`）は起動/復帰 1 時間間隔・背景 `dirty` Push・失敗時 5 分クールダウンで動作し、`UNAUTHORIZED` 時の 1 回自動再取得も同様に `executeFullSync()` 経由で発火する。
- **推奨対応**: 参照正本を `docs/architecture.md` へ改め、§6.1・§6.3・§6.6 に自動同期の挙動とトラブルシュートを追記する。

#### [D-S2] `docs/architecture.md` §4 に一覧の代表写真限定ロード＋オンデマンド取得（B-4b）の説明が欠落
- **重要度**: `Should`
- **根拠**:
  - ドキュメント: `docs/architecture.md:168-171`（`### 写真保存・ローカル整合` に一覧での写真読み込み方式の記載なし。`L235` のディレクトリ構成に `useBottlePhotos.ts` のファイル名のみ存在）
  - 実装・ルール: `src/domain/photoUtils.ts:154-181`（`collectListPrimaryPhotoIds`）、`src/storage/photoStore.ts:63-93`（`getPhotosByIds` / `countPhotos`）、`src/storage/useCollection.ts:106-194`（`primaryPhotoMap` 差分キャッシュ）、`src/storage/useBottlePhotos.ts:15-77`（単一ボトル全写真オンデマンド取得）。`AGENTS.md:48` が「一覧での効率的な写真読み込み」を必須確認事項としている。
- **推奨対応**: `docs/architecture.md` §4 に代表写真限定ロードとオンデマンド取得の現行仕様を明記する。

#### [D-S3] `docs/architecture.md` の画像圧縮記述が「JPEG/WebP 圧縮」だが実装は JPEG 固定出力
- **重要度**: `Should`
- **根拠**:
  - ドキュメント: `docs/architecture.md:16, 169`（`JPEG/WebP 圧縮`）
  - 実装: `src/domain/photoUtils.ts:8, 250, 310, 318, 394, 402` は `canvas.toDataURL('image/jpeg', 0.82)` 固定で `mimeType: 'image/jpeg'` を生成する。`'image/webp'` は `src/types/sake.ts:204` / `validation.ts` のデータ型・取り込み互換許容値にとどまる。
- **推奨対応**: 「JPEG（品質 0.82）へ再エンコード（データ形式上は `image/jpeg` / `image/webp` を許容）」へ実態に合わせる。

#### [D-S4] `docs/requirements.md` §4・§7 が現行実装および `AGENTS.md` と乖離
- **重要度**: `Should`
- **根拠**:
  - ドキュメント: `docs/requirements.md:4`（最終改訂 2026-11-29）、`L44-47`（PR #56 の一覧カード相場目安表示が未反映）、`L73`（`通常操作は「今すぐ同期」だけの、覚えなくていい形` — 低頻度自動同期が未反映）、`L112-117`（§7 開発プロセスに廃止済みの固定モデル名・人格名が残存）
  - 実装・正本ルール: `src/components/BottleCard.tsx:29, 137-143`, `src/hooks/useAutoSync.ts:20-72`, `AGENTS.md:30-34, 54-59`（役割ベース＋ゲート 3 段階へ改定済み）。
- **推奨対応**: `docs/requirements.md` §4 に一覧カード相場目安・低頻度自動同期を簡潔に追記し、§7 は `AGENTS.md` §4・§7 参照へ整合させる。

---

### 2.3 Nit（細部差分・厳密化・予防的確認）

- **[D-N1]** `docs/architecture.md:108`: `finishedDate` のコメントが `未開封・開封済みのときは null` のみだが、`src/domain/validation.ts:174-177` は `status === 'disposed'` でも `finishedDate === null` を要求（`src/types/sake.ts:170-171` のコメントも同様に簡略化）。
- **[D-N2]** `docs/architecture.md:53`: 種類別属性見出しが `CATEGORY_ATTRIBUTE_LABELS` のみ参照しているが、PR #58 以降の単一正本は `CATEGORY_ATTRIBUTE_DEFS`（`src/domain/categories.ts:30-115`）。
- **[D-N3]** `docs/architecture.md:208` / `docs/requirements.md:48`: 開封日数の補助表示は詳細モーダルだけでなく `src/components/GroupDetailSheet.tsx:157, 212`（同一銘柄シート内の各ボトル行）でも表示している（一覧カード `BottleCard.tsx` は非表示で要件順守）。
- **[D-N4]** 実装済み設計書 2 本の実装時細部差分（履歴アーカイブのため注記レベル）：
  - `docs/auto-sync-design.md:152` の `SyncRuntimeState` は `{ inFlight: boolean }` のみだが、実装 `src/services/syncService.ts:111-114` は `lastOutcome?: 'succeeded' | 'failed'` を追加。
  - `docs/auto-sync-design.md:98` の `loadSampleData` は `syncDirty = false` のみだが、実装 `src/storage/backupStorage.ts:463` は `pendingBackupRestoreAt` も削除。
  - `docs/auto-sync-design.md:95` の `saveBottlesBatchWithPhotos` は「新規写真 1 件以上」だが、実装 `src/storage/bottleStore.ts:417-432` は参照済み実保存枚数 `savedNewPhotoCount > 0` で判定。
  - `docs/audit-b-refactor-design.md:378` のストレージ依存方向図に対し、PR #66 で `src/storage/photoStore.ts:5` が `syncStorage.ts` の `markSyncDirtyInTx` を import する非循環構造へ変化。
- **[D-N5]** `docs/architecture.md:178`: `importBackupData` の説明に、PR #63（`src/storage/backupStorage.ts:310-353`）の「復元時に `deleted: true` 写真を除外し `photoIds`/`primaryPhotoId` を整合清掃」を 1 文補足すると完全になる。
- **[D-N6]** `docs/food-pairing-consult-design.md:291`: レイアウト幅の例示として具体的な 3 桁の本数・銘柄数が記載されている。単なる幅の例示でも `AGENTS.md` §6（実在の保有本数を推定させない方針）に照らし、`XXX本（XXX銘柄）` 等へ抽象化しておくとより安全。

> **健全性を確認済みの項目**: `docs/architecture.md` §6 の全ファイル数・モジュール数・テスト件数（28 ファイル）・サンプル件数（17 本・写真 4 枚）、同 §4 の自動同期定数（1 時間・5 分クールダウン・`meta.syncDirty`）、`AGENTS.md` と `package.json`/`.github/workflows/verify.yml` の整合、全 24 Markdown 文書の相対リンク（リンク切れ 0 件）、秘匿情報非記載（0 件）はすべて実態と一致している。

---

## 3. 観点 3：AI コストが余分にかかっている箇所（アプリの Gemini 相談まわり中心）

本アプリは外部 LLM API を直接呼ばず、プロンプトコピー＋JSON 取り込み方式を採用している（`AGENTS.md` §1）。それでも実運用では **Gemini の利用枠消費（Thinking/Pro 回数上限・コンテキスト圧迫・Web 検索グラウンディング回数・応答レイテンシ・出力途切れやパースエラーによる丸ごと再実行）** および API 換算トークンコストに直結する無駄が、全 5 相談フロー（実装上は 4 つのプロンプト生成関数）に蓄積している。

### 3.1 全 5 相談フローの定量的ベースライン実測（`afbd899`）

※トークン推定は Gemini SentencePiece 系の目安（ASCII ≒ 3.5〜4.0 字/token、日本語非 ASCII ≒ 0.75〜1.0 token/字）により実測文字数から算出。

| # | 相談フロー | 生成関数・根拠 | 入力文字数（実測） | 推定入力トークン | 推定出力規模（1 回） | スケーリング特性 |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | 新規登録（単体）・編集時再相談 | `buildGeminiConsultationPrompt`<br>`src/domain/geminiPrompt.ts:128-202` | **4,182 字**<br>(ASCII 1,769 / 非 ASCII 2,413) | **2,252〜2,918 tok**<br>（＋写真 1〜3 枚の画像トークン） | 約 1,071 字<br>（約 430〜537 tok） | 固定（単体・編集時も一括ルール込） |
| 2 | 複数銘柄一括取り込み（最大 6 本） | 同上（単体と完全共用）<br>`src/domain/geminiPrompt.ts:128-202` | **4,182 字**（同一） | **2,252〜2,918 tok**<br>（＋集合写真トークン） | **約 6,908 字**（6 本整形時）<br>（**約 2,699〜3,362 tok**＋Web 検索×6〜12 回） | 出力・検索が本数比例（最大 6 倍） |
| 3 | URL からの説明修正・作成 | `buildExplanationCorrectionPrompt`<br>`src/domain/explanationCorrection.ts:376-490` | 説明なし: **1,775 字**<br>サンプル例: **1,861 字**<br>500 字説明+3URL+メモ: **約 2,650 字** | **972〜1,262 tok**<br>**1,040〜1,350 tok**<br>**約 1,550〜2,050 tok** | 約 600〜900 字<br>（約 350〜550 tok） | 既存の誤解説 300〜500 字分が毎回上乗せ |
| 4 | 相場目安の再推定 | `buildReferencePriceEstimatePrompt`<br>`src/domain/referencePriceEstimate.ts:116-177` | 容量あり: **1,641 字**<br>容量未登録: **1,714 字** | **858〜1,108 tok**<br>**900〜1,163 tok** | 約 140〜180 字<br>（約 55〜80 tok） | 固定（入力:有効出力比 ≒ 15〜20:1） |
| 5 | 食事に合うお酒の相談 | `buildFoodPairingPrompt`<br>`src/domain/foodPairingPrompt.ts:545-671` | 固定部: **747 字**＋在庫全銘柄行<br>・15 銘柄 (ON/OFF): **3,023 / 2,033 字**<br>・100 銘柄 (ON/OFF): **14,783 / 8,183 字**<br>・200 銘柄 (ON/OFF): **28,771 / 15,571 字**<br>・250 銘柄 (ON/OFF): **35,722 / 19,222 字** | 固定部: **517〜686 tok**<br>・15 銘柄: **1,862〜2,444 / 1,157〜1,507**<br>・100 銘柄: **8,846〜11,582 / 4,146〜5,339**<br>・200 銘柄: **17,114〜22,394 / 7,714〜9,908**<br>・250 銘柄: **21,236〜27,786 / 9,486〜12,178** | 自由文 Markdown（文字数上限未指定）<br>3〜5 本(+未開封別枠 1〜2 本)で約 1,000〜2,500 字 | **在庫銘柄数に線形増大（ハード上限なし）** |

#### 参考：`buildGeminiConsultationPrompt`（4,182 字）のセクション内訳
- 冒頭指示（`L134`）: 111 字（77〜102 tok）
- `【厳守する正確さの原則】`（`L136-146`）: **791 字**（502〜660 tok）
- `【相場目安（referencePrice）のルール】`（`REFERENCE_PRICE_PROMPT_RULES`, `L102-109`）: **868 字**（494〜643 tok）
- `【解説（description）の記述方針】`（`L150-155`）: **318 字**（214〜282 tok）
- `【複数のお酒が写っている場合（最大6本まで）】`（`L157-162`）: **409 字**（230〜299 tok）
- `【categoryAttributes（種類別の主要属性キー）】`（`L164-167`, 内 `buildCategoryAttributesPromptGuide()` 685 字）: **835 字**（391〜499 tok）
- `【出力JSONフォーマット】`（`L169-201`）: **843 字**（344〜431 tok）

※過去の設計書 `docs/category-hint-fix-design.md:63` では合計「約 1,650 字」、`docs/reference-price-inference-design.md:143` では相場ルール追加を「+250〜300 字程度」と見積もっていたが、機能追加の積み重ねにより**当初想定の約 2.5 倍（4,182 字）**まで膨張している。

---

### 3.2 アプリ実行時（Gemini 相談機能）のコスト指摘

#### [C-M1] `foodPairingPrompt`: 大規模在庫で全未開封ボトル＋味わい要約（60 字・既定 ON）を上限なくダンプし 9k〜28k トークンへ膨張
- **重要度**: `Must`
- **根拠**:
  - `src/domain/foodPairingPrompt.ts:24-25`（`MAX_TASTE_SUMMARY_CHARS = 60`, `PROMPT_LENGTH_WARN_THRESHOLD = 25000`）
  - `src/domain/foodPairingPrompt.ts:294-297, 355, 359`（既定 `openedPreference: 'prefer_opened'`, `includeTasteSummary: true`）
  - `src/domain/foodPairingPrompt.ts:404-540`（`collectPairingSections` / `formatPairingGroupLine`）
  - `src/components/FoodPairingConsultModal.tsx:408-426, 465-470`
- **無駄の内容**:
  1. **上限なし＆既定 ON によるトークン爆発**: 60 字の味わい要約付きでは **1 銘柄あたり平均 137〜138 字（約 80〜105 tok）**を消費し、100 銘柄で 14,783 字（8.8k〜11.6k tok）、200 銘柄で 28,771 字（17.1k〜22.4k tok）に達する。25,000 字超でも受動的な黄色警告を出すだけで自動圧縮や上限がない。
  2. **`prefer_opened`（既定）時の未開封への過剰ペイロード**: 未開封は「特に相性が良い場合のみ別枠で 1〜2 本添える」補助枠（`L296`）に過ぎないのに、大量の未開封ボトル全件にフル 60 字の味わい要約＋全属性を付与している。
  3. **行内の重複情報と低寄与メタデータの反復**:
     - 銘柄名にすでに含まれる語（`純米大吟醸`, `12年`, `紀州南高梅`, `シャンパーニュ` 等）が `formattedAttributes` で重複出力される。
     - `[未開封]`（5〜6 字）を全未開封行に反復し（200 銘柄の 8〜9 割で約 1,000 字）、ペアリング判断への寄与が薄い `volumeMl`（`720ml`/`750ml`）を全行に出力し、区切り記号 `' | '` `' / '` `'味: '` だけで 15〜20 字/行（200 銘柄で約 3,000〜4,000 字）を消費している。
  4. **出力文字数上限の未指定**: `L638-643` は「簡潔に」とのみ指示し文字数上限がなく、`suggestionCount: 5`＋未開封別枠 1〜2 本の最大 7 本分が長文 Markdown になりやすい（出力トークンは入力の 3〜5 倍単価）。
- **削減見込み**:
  - 在庫が一定規模（例: 60〜80 銘柄）以上のときは `includeTasteSummary` を自動 OFF（または未開封ボトルのみ `tasteSummary` 省略）にする → 200 銘柄・開封 15 本規模で **入力約 42〜48% 削減（約 12,000〜13,500 字）**。
  - `[未開封]` 省略（「印なし＝未開封」の 1 行注記）、銘柄名との属性重複除去、`volumeMl` は同一銘柄で複数容量があるグループのみ出力、区切り短縮 → **さらに 15〜25% 削減**（合算で **50〜65% 削減**）。
  - 1 提案あたりの出力目安（例: 各 100 字以内）を明記 → **出力 30〜40% 削減**。

#### [C-M2] `buildGeminiConsultationPrompt` の構造的肥大化（4,182 字）＋編集モードの矛盾プロンプト＋6 本一括時の出力膨張・全損リスク
- **重要度**: `Must`
- **根拠**:
  - `src/domain/geminiPrompt.ts:102-202, 282-289, 754-763, 786-796`
  - `src/components/GeminiConsultSection.tsx:39-44, 75-82, 148-190`
  - `src/components/BottleFormModal.tsx:522-528`
- **無駄の内容**:
  1. **編集モード（`isEditing === true`）での仕様矛盾と無駄**: `BottleFormModal.tsx:526` は `isEditing` を渡しているが、`GeminiConsultSection.tsx:42-44` は無視して一括（最大 6 本配列＋`cropBox`）ルール（**409 字 / 230〜299 tok**）を含む同一プロンプトを生成する。一方 `GeminiConsultSection.tsx:77-82` は編集モードで配列が返ると即エラー拒否するため、背景に他ボトルが写った写真で Gemini が配列出力すると最大 6 倍の出力＋Web 検索コストを全破棄して再実行になる。単体新規登録でも毎回 409 字の `cropBox` 指示を送っている。
  2. **同一プロンプト内の 2 重・3 重記載**:
     - **4 部解説の説明が 3 重記載**: 原則 4（`L140`）＋ `【解説の記述方針】`（`L150-155`, 318 字）＋ 見本 JSON 内 `description` 説明（`L182-187`, 245 字）。
     - **12 種類の全列挙が 2 重記載**: 原則 6 の配列（`L143`, 102 字）と `buildCategoryAttributesPromptGuide()`（`L166`, 685 字）。`日本酒` の属性例も見本 JSON（`L177-181`）と二重記載。
     - **`REFERENCE_PRICE_PROMPT_RULES`（`L102-109`, 868 字）の冗長性**: `L141`（原則 5）と `L109` で「解説本文には推測を書かない」が重複。JSON のみ／コメント禁止も `L134` と `L167` で重複。
  3. **6 本一括取り込み時の出力膨張と全損リスク**:
     - 6 本分の整形 JSON 出力は約 **6,908 字（約 2,700〜3,362 出力トークン）**に及び、うち**インデント空白だけで約 1,639 字（約 410〜468 出力トークン、約 15%）**を消費している。
     - 出力途切れ時は `JSON.parse` 全体が失敗（`L754-763`）し 6 本分の検索・出力が全損する。また UI（`GeminiConsultSection.tsx:148-190`）に「集合写真は 6 本以内」の事前案内がなく、7 本以上返ると `L786-796` が全体エラーで全件破棄するため丸ごと再実行になる。
     - `cropBox` はパーサー（`L282-289`）がすでに 4 要素配列 `[ymin, xmin, ymax, xmax]` を受理できるのに、プロンプト（`L161`）が冗長なキー付きオブジェクト形式を要求している。`fetchedDate`（`L196`）もアプリ既知の当日日付を毎本エコー出力させている。
- **削減見込み**:
  - `allowBatch?: boolean` 導入（編集時は常に `false`、新規も単体／一括切替またはオプトイン）＋重複整理・`REFERENCE_PRICE_PROMPT_RULES` 圧縮（868 字→約 380 字）・見本 JSON プレースホルダー短縮 → **入力 4,182 字 → 約 2,100〜2,400 字（約 42〜50% 削減）**。
  - 一括時はコンパクト JSON・`cropBox` 配列指定・`fetchedDate` 省略可（無警告補完）＋ 6 本超過時の全損回避（先頭 6 本を警告付き取り込み or 事前注意表示）→ **6 本一括の出力トークン約 18〜22% 削減**＋リトライ大幅減。

#### [C-M3] `explanationCorrection`: 「流用禁止」の既存誤解説（300〜500 字）を毎回全文送信＋既知 URL エコー・過剰検索・`null` 拒否リトライ
- **重要度**: `Must`
- **根拠**:
  - `src/domain/explanationCorrection.ts:416-429, 441-442, 453-458, 462-489, 495-560, 606-620`
  - 対比: `src/domain/referencePriceEstimate.ts:40, 114`（アンカリング防止のため現在値を意図的にプロンプトから除外）
- **無駄の内容**:
  1. **「流用禁止」の誤解説全文を送信**: `L441-442` で `【現在の解説（誤りが含まれる可能性があるため流用禁止）】` として既存の 4 部解説（300〜500 字 ≒ 250〜450 tok）を毎回全文送信している。`referencePriceEstimate.ts` のアンカリング防止設計と真逆であり、入力トークンを **+20〜25% 浪費**するうえに誤文言への引きずり（ハルシネーション汚染）を招く。誤りの指摘は既存の `correctionNote`（`L410-414`）で足りる。さらに説明未登録（`description === null`）時でも `L424-429` が「未登録」4 行＋「誤りがあるため」＋原則 2 の約 125 字のノイズを送っている。
  2. **既知の指定 URL を出力でエコー要求**: `L458` で指定 URL を必ず `sources` に含めさせているが、クライアント側 `mergeSubmittedUrlsIntoSources`（`L495-560`）が先頭配置を保証済みであり、長大な商品 URL 最大 3 件（最大 600 字）を出力側で完全コピーさせるのは出力トークンの浪費かつ書き損じ原因。
  3. **不要な追加 Web 検索の誘発**: `L453, 458` が公式 URL 指定時でも追加の Web 検索・補足 URL を促す文面になっており、不要なグラウンディング呼び出しを誘発する。
  4. **`null` 出力でのハード失敗による再実行**: `parseAndValidateExplanationCorrectionJson`（`L606-620`）は 4 部キーのいずれかが `null` / 欠落しただけで `invalid_schema` 即失敗となる（登録側の `geminiPrompt.ts:598-601` は空文字＋警告で救済）。
- **削減見込み**:
  - `【現在の解説】` セクション・原則 2 廃止（必要時は `correctionNote` のみ）、`sources` は補足 URL のみ（またはタイトルのみ）、追加検索を「指定 URL に情報不足がある場合のみ」に限定、テンプレート重複整理 → **入力約 45% 削減（約 2,100 字 → 約 1,050〜1,200 字）**、出力トークン -100〜300 字削減＋アンカリング解消。
  - バリデータで部分 `null` を空文字＋警告として受理（全 4 部空時のみ失敗）し不要なリトライを防止。

---

#### [C-S1] `referencePriceEstimate`: 数値 1 件取得に 1,641〜1,714 字（無関係ルール混入・二重失敗形式・`fetchedDate` エコー）
- **重要度**: `Should`
- **根拠**: `src/domain/referencePriceEstimate.ts:116-177`, `src/domain/geminiPrompt.ts:102-109, 417-430`
- **無駄の内容**:
  1. `REFERENCE_PRICE_PROMPT_RULES`（868 字＝プロンプト全体の 53%）の末尾（`geminiPrompt.ts:109`）にある `解説本文（description）には書かないでください` が、`description` を出力しない相場再推定プロンプトにも無関係に混入している。
  2. 推定不可時の出力形式が「`estimatedPriceYen` を `null`」（`geminiPrompt.ts:108`, `referencePriceEstimate.ts:136`）と「`status: "error", errorCode: "INSUFFICIENT_INFO"`」（`L168-176`, 約 220 字）の 2 通りで重複・競合している。
  3. アプリ既知の `${today}` を `fetchedDate` として毎回エコー出力させている（`L161`）。
- **削減見込み**: `REFERENCE_PRICE_PROMPT_RULES` の簡潔化＆ `description` 禁止文の分離、推定不可形式の一本化、`fetchedDate` 省略可、フォーマット 1 行化により **1,641 字 → 約 750〜850 字（約 50% 削減）**。

#### [C-S2] JSON 抽出・数値検証の厳格さによる不要リトライ（2 倍コスト）誘発
- **重要度**: `Should`
- **根拠**: `src/domain/geminiPrompt.ts:382-412`（`extractJsonFromText`）、`L417-430, 527-549`（`estimatedPriceYen` / `abv` / `volumeMl` 検証）
- **無駄の内容**:
  1. `extractJsonFromText`（`L392-401`）はコードフェンスがない応答で `参照元 [1] をもとに...\n{"name": ..., "sources": [...]}` のように本文中に `[1]` が出ると `firstBracket < firstBrace` が成立し、`[1]` から末尾 `]` までを切り出して `JSON.parse` 失敗→ユーザーに丸ごと再実行を強いる。
  2. 日本酒・焼酎ラベルで頻出する `"15%"`・`"720ml"`・`"3,500"` の文字列数値は、`vintageYear`（`L578` で `Number(val)` 許容）と異なり即ハードエラーで全抽出結果を破棄するが、プロンプト側にも「単位・カンマなしの数値型」の明示がない。
- **改善案**: プロンプトに数値型制約を 1 行明記しつつ、`extractJsonFromText` の堅牢化（` ```json ` 優先・構文妥当な候補探索）および軽微な数値文字列の安全な正規化＋警告救済を行うことで、2 倍コストのリトライを大幅に削減できる。

#### [C-S3] 写真添付・UI 導線に起因するマルチモーダル／推論トークン浪費
- **重要度**: `Should`
- **根拠**: `src/domain/geminiPrompt.ts:134`, `src/components/GeminiConsultSection.tsx:29, 148-190`, `src/components/PhotoManagerSection.tsx:65, 198`, `src/components/BottleFormModal.tsx:522-528`
- **無駄の内容**:
  1. Gemini 相談はスマホのカメラロールから元画像（高解像度）を直接添付する運用だが、`geminiPrompt.ts:134` や `PhotoManagerSection.tsx:65` が「表ラベル・裏ラベル・箱など」の複数枚添付を前提とした文言になっており、定番銘柄でも 2〜3 枚送信して画像入力トークン（高解像度タイリング時は 1 枚あたり 1,000〜2,000 tok 相当）を 2〜3 倍消費しやすい。
  2. 編集モード（`isEditing === true`）には軽量な専用モーダル（説明修正・相場再推定）が用意されているにもかかわらず、`GeminiConsultSection.tsx:29` が初期状態 `useState(true)` で重い汎用相談（4,182 字＋写真前提）を開いたまま表示している。
  3. 6 本超過時の全損防止となる事前案内や、単発の相場推定／URL 修正は高速モデルで十分である旨の軽いガイドがない。
- **改善案**: `isEditing === true` 時は `GeminiConsultSection` を初期折りたたみとし、コピーボタン周辺に 1 行ヒント（「まず正面ラベル 1 枚で OK・読み取れない場合のみ裏ラベルを追加／集合写真は 6 本以内」）を追加する。

#### [C-N1] `foodPairingPrompt` 固定テンプレート部（747 字）の文言重複
- **重要度**: `Nit`
- **根拠**: `src/domain/foodPairingPrompt.ts:616-654`
- **内容**: 「一覧の中だけから選ぶ」（`L633` と `L636`）、`openedPreference`（`L617` と `L637`）、`suggestionCount`（`L619` と `L638`）が重複し、`対象の種類: すべて`（`L618`）も一覧直前に不要。整理すれば固定部 747 字を約 450〜500 字へ **約 35%（-250〜300 字）削減**できる。

---

### 3.3 （参考・別軸）AI 開発・保守時の二次的コスト

アプリ実行時の Gemini 相談とは別軸だが、今後のプロンプト最適化や機能開発を AI エージェントで進める際の障壁・トークン消費要因として次の 2 点を確認した：

- **[C-Dev-S1]（`Should`）プロンプト日本語文面の部分一致テストが 136 箇所残存**:
  - 根拠: `tests/geminiImport.test.ts`（45 件）、`tests/foodPairingPrompt.test.ts`（39 件）、`tests/explanationCorrection.test.ts`（28 件）、`tests/referencePriceEstimate.test.ts`（20 件）、`tests/geminiBatchImport.test.ts`（4 件）で `expect(...prompt).toContain / .not.toContain / .toMatch` が計 **136 件**存在（例: `tests/geminiImport.test.ts:44-63, 116-124`, `tests/explanationCorrection.test.ts:231`）。
  - 影響: 上記 `C-M1`〜`C-N1` のプロンプト軽量化を行うたびに文面テストが大量に落ち、修正往復コストを増やす。`AGENTS.md` §3 の方針通り、プロンプト改善と同時に構造・キー・不変条件ベースへ順次置き換えるのが有効。
- **[C-Dev-N1]（`Nit`）履歴設計書 18 ファイル（743.8 KB / 全体の 88%）が正本 4 文書（100.7 KB）と `docs/` 直下に混在**:
  - 根拠: `docs/*.md` 全 22 ファイル（7,885 行 / 844.5 KB）のうち、正本 4 文書は 997 行 / 100.7 KB のみ。
  - 影響: 検索・コンテキスト読込のたびに過去の長大設計書（50〜75 KB 級）がヒットしやすい。`docs/archive/` へ分離すると探索コストを大幅に抑えられる。

---

## 4. 今後の推奨対応ロードマップ（参考案・本 PR スコープ外）

本 PR は監査レポート作成のみ（修正実施は対象外）であるが、後続で修正を進める場合は `AGENTS.md` §4 のゲート区分に沿って次の 4 パッケージへ分割すると最小リスク・最大効果で解消できる。

| 順序 | パッケージ案 | 対応する指摘 ID | 推奨ゲート（`AGENTS.md` §4） | 主な効果 |
| :-: | :--- | :--- | :---: | :--- |
| **1** | **同期・UI の Must バグ＆メモリ負荷修正** | `R-M1`, `R-M2`, `R-M3`, `R-M4`（＋任意で `R-S3`, `R-S8`, `R-S9`） | **重**（同期・ストレージ変更を含む） | `clearAll` 後自動同期停止・破壊的操作競合・画像ジャンプ解消、1 時間ごとの全写真 Base64 2 重フルロード根絶 |
| **2** | **ドキュメント正本・ステータス・判断ログの同期** | `D-M1`〜`D-M4`, `D-S1`〜`D-S4`, `D-N1`〜`D-N6` | **軽**（docs-only） | 未実装表記の解消、`README.md`・`decisions-and-incidents.md`・`step4-operations.md`・`architecture.md` の完全現行化 |
| **3** | **Gemini 相談プロンプト軽量化＆リトライ耐性強化** | `C-M1`〜`C-M3`, `C-S1`〜`C-S3`, `C-N1`（＋`C-Dev-S1` の順次構造化） | **中**（データ形式・同期・保存先不変） | ペアリング入力 -50〜65%、登録/修正/相場プロンプト -42〜50%、誤解説アンカリング解消、リトライ大幅削減 |
| **4** | **検証強化・重複整理・バンドル軽量化（機会主義的）** | `R-S1`, `R-S2`, `R-S4`〜`R-S7`, `R-N1`〜`R-N3` | **中**〜**重**（`R-S1`/`R-S4` 含む場合は重） | 同期受信ボトルの検証強化、`sampleData` 動的分離、トランザクション異常系統一、横断重複の解消 |

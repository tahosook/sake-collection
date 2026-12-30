# sake-collection 全体設計書（現行システムの正本）

作成: 2026-11-08（最終現行化: 2026-12-03、監査修正パッケージ 1〜4・Opus 再監査 PR #86〜#90・GAS `@11`・第 2 回監査後続 PR #94〜#97 反映）  
開発ルール: [AGENTS.md](../AGENTS.md) ／ 要件定義: [docs/requirements.md](requirements.md) ／ 公開・運用手順: [docs/step4-operations.md](step4-operations.md) ／ 判断・障害ログ: [docs/decisions-and-incidents.md](decisions-and-incidents.md)

本書は **`sake-collection` の現行システム仕様（As-Is）の正本** です。各機能導入時の経緯・詳細検討は機能設計アーカイブ（[README.md](../README.md) 参照）に残しつつ、現在のデータモデル・画面構成・同期方式・検証基盤の正本は本書に集約します。

---

## 1. 技術構成

- TypeScript 6.x (`strict`, `noUncheckedIndexedAccess`) + React 19 + Vite（ローカルファースト PWA）
- Tailwind CSS v4（`@tailwindcss/vite`）。モバイル優先＋段階的ワイド画面レスポンシブ（`max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl`）、タップ対象 44px 以上
- ローカル DB：IndexedDB（`idb` ラッパー、`sake-collection-db` `DB_VERSION = 1`）。`bottles` / `photos` / `meta` の 3 ストアを保持
- スキーマ・データ検証：純粋 TypeScript バリデータ（`src/domain/validation.ts`：ボトル・写真・写真同期メタ・相互参照整合・バックアップ検証）およびドメイン／UI 境界での暦日・整数属性検証
- 画像処理：Canvas API。リサイズ（長辺最大 1600px 目安）・JPEG 圧縮（品質 0.82 固定、`mimeType: 'image/jpeg'` 出力、データ型・取り込み検証上は `image/jpeg` / `image/webp` を許容）・EXIF 完全除去・`cropBox` 指定切り出し対応
- PWA：Service Worker（`public/sw.js` + `src/domain/pwaPolicy.ts`、ビルド時 Vite プラグインで `CACHE_VERSION` と `PRECACHE_URLS` を注入）
- テスト・品質検証：Vitest + ESLint + TypeScript (`tsc --noEmit`) + `scripts/verify-data.ts`
- 同期バックエンド：Google Apps Script (`gas/Code.gs`) + Google Sheets + Google Drive
- ホスティング・認証：Cloudflare Pages + Cloudflare Access（本番・プレビュー両方、メール宛ワンタイムログインコード方式）＋ Pages Functions（`functions/api/sync-config.ts`）

---

## 2. データモデル（現行確定仕様）

### 種類（固定 12 種・配列順が並び順：`src/types/sake.ts` / `src/domain/categories.ts`）
```ts
export const SAKE_CATEGORIES = [
  '日本酒',
  'ワイン',
  'スパークリングワイン',
  'ウイスキー',
  'ジン',
  '焼酎',
  'ビール',
  'ブランデー',
  'シェリー',
  'ウォッカ',
  '梅酒・果実酒',
  'その他',
] as const;
```
※ `gas/Code.gs` の `VALID_CATEGORIES` / `VALID_STATUSES` も `SAKE_CATEGORIES` / `BOTTLE_STATUSES` と同一順序で同期しており、`npm run verify:data` で一致を強制検査しています。

### 状態（`BOTTLE_STATUSES`）
```ts
export const BOTTLE_STATUSES = ['unopened', 'opened', 'finished', 'disposed'] as const; // 未開封 / 開封済み / 飲み切り / 手放した
```
- **いま家にある酒**：`status` が `unopened` / `opened`（かつ `!deleted`）
- **飲んだ記録（時系列）**：`finished`（かつ `!deleted`）
- **手放した一覧**：`disposed`（かつ `!deleted`。飲んだ記録画面内のサブタブ切り替えで分離表示）

### 種類別追加属性（単一正本：`CATEGORY_ATTRIBUTE_DEFS` / 導出ラベル：`CATEGORY_ATTRIBUTE_LABELS`）
- **日本酒**：`brewery`（蔵元）、`ricePolishingRatio`（精米歩合）、`specificName`（特定名称）
- **ワイン**：`grapeVarieties`（品種）、`region`（産地）、`wineType`（タイプ：赤・白・ロゼ・オレンジ等）、`vintageYear`（年（ヴィンテージ）。まとめ表示の別銘柄判定に使用）
- **スパークリングワイン**：`grapeVarieties`（品種）、`region`（産地）、`sparklingType`（タイプ・製法：白・ロゼ・ブリュット・瓶内二次発酵等）、`vintageYear`（年（ヴィンテージ）。まとめ表示の別銘柄判定に使用）
- **ウイスキー**：`distillery`（蒸留所）、`ageStatement`（熟成年数）
- **ジン**：`distillery`（蒸留所）、`botanicals`（主なボタニカル）
- **焼酎**：`ingredients`（原材料）、`brewery`（蔵元）
- **ビール**：`beerStyle`（スタイル）、`brewery`（醸造所）
- **ブランデー**：`region`（産地）、`grade`（等級）
- **シェリー**：`sherryType`（タイプ）、`bodega`（ボデガ）
- **ウォッカ**：`ingredients`（原料）、`region`（産地）
- **梅酒・果実酒**：`fruit`（主な果実）、`baseLiquor`（ベース酒）、`producer`（生産者・蔵元）
- **その他**：追加属性なし

※ `hasVintageYearCategory`（`src/domain/categories.ts`）により、**ワイン**と**スパークリングワイン**の 2 種が `vintageYear` 判定対象となります。編集画面でワインからスパークリングワインへ種類変更した際は、`wineType` を `sparklingType` へ自動引き継ぎします（`migrateCategoryAttributesOnChange`）。

### 解説・出典・購入情報・相場目安
```ts
export interface SakeDescription {
  summary: string;           // ① ひとことで
  tasteProfile: string;      // ② 味わい
  background: string;        // ③ 背景
  servingSuggestion: string; // ④ 飲み方
}
export interface DescriptionSource { title?: string; url: string; }
export interface PurchaseInfo {
  purchaseDate: string | null;
  purchasePlace: string;
  purchasePriceYen: number | null;
}
export const REFERENCE_PRICE_BASES = ['market', 'inferred'] as const;
export type ReferencePriceBasis = (typeof REFERENCE_PRICE_BASES)[number];
export interface ReferencePriceInfo {
  estimatedPriceYen: number | null;
  fetchedDate: string | null;
  estimationBasis?: ReferencePriceBasis; // 'market'（販売情報ベース）| 'inferred'（根拠ベース推測）| undefined（旧データ・手入力）
  note?: string;                         // 補足メモ（'inferred' 時は推測根拠を一言で記載）
}
```
購入価格（`purchaseInfo.purchasePriceYen`）と相場目安（`referencePrice`）は構造上完全に分離し、混ぜたり上書きしたりしません。相場目安は販売情報ベース（`market`）に加え、根拠に基づく推測（`inferred`）も許容し、専用モーダルでいつでも手動再推定できます。

### ボトルレコード・写真レコード・バックアップ形式
```ts
export interface BottleRecordBase<C extends SakeCategory> {
  id: string; // UUID v4
  createdAt: string; // ISO 8601 UTC（購入日未入力時の並び代用にも使用）
  updatedAt: string; // ISO 8601 UTC（同期マージの比較基準）
  deleted: boolean;  // 論理削除フラグ
  name: string;
  category: C;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: CategoryAttributesMap[C];
  status: BottleStatus;
  openedDate: string | null;   // 未開封のときは必ず null
  finishedDate: string | null; // 未開封・開封済み・手放したのときは null
  disposedDate: string | null; // 未開封・開封済み・飲み切りのときは null
  tastingNote: string;
  wantToBuyAgain: boolean;
  description: SakeDescription | null;
  sources: DescriptionSource[];
  purchaseInfo: PurchaseInfo;
  referencePrice: ReferencePriceInfo | null;
  photoIds: string[];
  primaryPhotoId: string | null;
  userEditedFields: string[];
}

export interface PhotoRecord {
  id: string; // UUID v4
  bottleId: string;
  mimeType: 'image/jpeg' | 'image/webp';
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
  contentHash: string; // SHA-256 hex
  driveFileId: string | null;
  createdAt: string;
  updatedAt: string;
  deleted: boolean;
}

export interface BackupData {
  schemaVersion: 1;
  exportedAt: string;
  bottles: BottleRecord[];
  photos: PhotoRecord[];
}
```

---

## 3. まとめ表示（グループ化）・並び順・検索

### 1本単位の並び順（`compareBottles`）
1. 状態：`opened`（開封済み）を先、`unopened`（未開封）を後
2. 種類の記載順（`SAKE_CATEGORIES` のインデックス昇順）
3. 有効購入日の新しい順（`purchaseDate ?? createdAt.slice(0, 10)`）
4. タイブレーク：`createdAt` 降順 → `id` 辞書順

### グループ化（`groupBottlesForDisplay`：表示時の純粋関数で計算）
- 対象：`!deleted` かつ `status` が `unopened` / `opened` のボトル（絞り込み後に計算）。
- 同一銘柄キー（`generateGroupKey`）：`${category}::${normalizedName}::${volumeKey}::${vintageKey}`（`vintageKey` はワイン・スパークリングワインのみ `vintageYear ?? 'nv'`、それ以外は `''`）。
- グループの属性：最優先状態（1本でも `opened` があれば `opened`）、最新有効購入日、代表写真（先頭ボトルまたはグループ内で写真を持つ最初のボトルの代表写真）。
- 1本のグループはタップで直接詳細へ、2本以上は本数バッジを表示しタップで同一銘柄一覧シート（`GroupDetailSheet`）を開いて 1 本ずつ詳細や本数調整へ進みます。

### 検索（`filterBottles` / `searchAcrossCollections`）
- 対象は「いま家にある酒」と「飲んだ記録（飲み切り／手放した）」の両方。
- 検索対象：銘柄名および各種類 `CATEGORY_ATTRIBUTE_LABELS` で定義された文字列属性（スペース区切り AND 検索）。

---

## 4. 写真保存・Drive 連携・同期・PWA

### 写真保存・ローカル整合・読み込み最適化
- 選択画像はクライアント側 Canvas で長辺最大 1600px にリサイズ・JPEG 圧縮（品質 0.82 固定、`mimeType: 'image/jpeg'` 出力、データ型・取り込み検証上は `image/jpeg` / `image/webp` を許容）し、EXIF を除去して IndexedDB `photos` ストアへ保持します。
- ローカル IndexedDB 上の不要写真は論理削除を残さず物理削除し、Drive 同期済みだった写真のみ `meta` ストアの `pendingDeletedPhotos` に退避して `bottles.photoIds` との双方向整合を常に保ちます。
- **一覧時の代表写真限定ロードとオンデマンド取得（`useCollection` / `useBottlePhotos`）**：一覧表示時は全件の `PhotoRecord` を一括読み込みせず、`collectListPrimaryPhotoIds`（`photoUtils.ts`）で抽出した代表写真 ID のみを `getPhotosByIds`（`photoStore.ts`）で差分読み込み・`primaryPhotoMap` に保持し、総写真枚数は `countPhotos()` で `dataUrl` を読まずに取得します。単一ボトル・編集・流用ピッカーでの追加写真取得は `useBottlePhotos.ts` の `useBottlePhotos` / `useSupplementaryPhotos`（`resolvePhotosWithCache` による差分ロード）へ集約し、UI コンポーネントから `storage/db` の `getPhotosByIds` を直接呼び出さない構成としています。

### 同期プロトコル（4 フェーズ同期：`src/services/syncService.ts` / `src/domain/syncMerge.ts` / `gas/Code.gs`）
1. **接続設定解決**：Cloudflare Access 認証済みのブラウザでは `GET /api/sync-config`（`functions/api/sync-config.ts`）で JWT 検証後に `gasUrl`・`passphrase` を自動取得し `meta` ストアへ保持（ローカル開発時は手動入力可）。同期前準備では `getAllPhotoSyncEntries` 等を用いて全写真の Base64 `dataUrl` を一括読み込みせず軽量メタ情報のみで処理します。
2. **Phase 1（`sync_metadata`）**：`bottles`・`photoMetas`・`pendingDeletedPhotos`・`isInitialEmptyClient`（＋後述の明示 UI 操作時のみオプショナルな `massDeleteOverrideToken`）を送信。
   - **送信前ローカルボトル検証（`LOCAL_BOTTLE_INVALID`）と削除済みトームストーン回復**：`runPhase1SyncMetadata` は `postToGas` 呼び出し前に送信対象 `bottles` 全件を `validateBottleRecord` で検証し、アクティブボトルまたは必須骨格に不正がある場合は GAS へ送信せず `SyncError(..., 'LOCAL_BOTTLE_INVALID')` で停止します（エラーには対象銘柄名・状態・検証エラー詳細と編集画面での修正／初期化手順を含め、GAS シート汚染を遮断）。`deleted: true` トームストーンの任意項目（任意日付・写真参照・非整数の数値属性）のみが破損している場合は、`sanitizeCorruptedDeletedBottleForSync` で限定正規化・再検証した上で同期し、ローカル DB も回復させます。
   - **未到着写真参照の保護（`meta.pendingRemotePhotos`）**：他端末が Phase 2 未完了のためローカル `photos` ストアに未到着（`driveFileId === null`）の写真参照は、ローカル `bottles.photoIds` から除外して M4 契約を保ちつつ IndexedDB `meta.pendingRemotePhotos` へ原子的に退避（S2 保護時も維持）し、Phase 1 送信直前に `!b.deleted` のボトルへ再合流します。これにより別端末が編集・先行同期しても未到着写真がクラウド・Drive 上で削除されず、到着確定・削除・バックアップ復元・サンプル投入時に自動クリアされます。
   - **GAS 側検証と 24 時間累積削除ガード**：GAS 側でスキーマ検証・未来日時（`+24h`）ガード・単発および `SyncMeta.deletionWindowLog` による 24 時間スライディングウィンドウ累積削除ガード（累積全消去・累積過半数・24 時間ボトル削除上限 20 本・24 時間 Drive ゴミ箱移動上限 20 件、シート確定前 fail-closed 記録）・LWW マージ・Drive 3 値状態確認（`'active' | 'missing' | 'error'`）・`contentHash` 重複排除を行い、結果と `photosToUpload` を返却します。
   - **`MASS_DELETE_OVERRIDE` 一時許可（1 回限り迂回）**：正規のまとめ削除や古いバックアップ復元で `MASS_DELETE_BLOCKED` が発動した場合、Google アカウント所有者が GAS スクリプトプロパティ `MASS_DELETE_OVERRIDE`（`<token>|<expiresAtIso>`、最小トークン長 16 文字・最大 TTL 60 分）を設定し、`SyncSection` の UI から生成したインメモリ専用トークンを 1 回限り送信して通常ガードを通過できます（通常同期・自動同期からは一切送信しない。GAS 側は定数時間比較で検証し、シート確定＋`deletionWindowLog` リセット成功確認後にプロパティを自動消去）。
   - **クライアント側 fail-closed 受信検証と `SyncError`（`INVALID_REMOTE_METADATA`）**：GAS エラー応答時は `errorCode` を保持した `SyncError` を送出します。正常応答時も `bottles` / `photoMetas` の配列検証および全ボトルの `validateBottleRecord` に加え、全 `photoMetas` の `validatePhotoSyncMeta`（`dataUrl` 非保持・`PhotoSyncMeta` 11 項目検証）と、`reconcilePhotosWithBottles`・`updatePhotoDriveFileId` 実行前の `validateSyncMetadataPhotoIntegrity`（`bottle.id` / `photoMeta.id` / `bottle.photoIds` 重複禁止、`photoMeta -> bottle` と `bottle.photoIds -> photoMeta` の双方向相互参照整合、削除済みトームストーンおよび旧形式削除済みボトル互換）を実施し、不整合時は `SyncError(..., 'INVALID_REMOTE_METADATA')` で中止してローカル DB・Phase 2/3 へ波及させません。
3. **Phase 2（`upload_photo`）**：未送信写真を 1 枚ずつアップロードし、成功ごとに `driveFileId` をローカル保存（途中中断からのレジューム対応）。
4. **Phase 3（`download_photos`）**：不足写真を最大 3 枚チャンクで取得し、`validatePhotoRecord` で検証して `syncDownloadCache` に逐次保存。
5. **Phase 4（コミット）**：単一トランザクション（`commitSyncResultToDb`、全 `readwrite` トランザクションは `dbConnection.ts` の `runReadWriteTx` に統一）で一括反映。同期中のローカル編集スナップショットを保護し（`hasPendingLocalChanges`）、`pendingDeletedPhotos` を差分クリアします。
- バックアップ復元時（`importBackupData`）は復元時に `deleted: true` 写真を除外して `photoIds` / `primaryPhotoId` の参照整合を清掃し、復元レコードの `updatedAt` を昇格させ、次回同期時に `ping.serverTime` でクロックスキュー補正（`bumpLocalRecordsUpdatedAt`）を行うことでクラウド側への巻き戻りを防ぎます。

### 低頻度自動同期（`src/domain/autoSyncPolicy.ts` / `src/services/autoSyncService.ts` / `src/hooks/useAutoSync.ts`）
- 既存の `executeFullSync()` をそのまま再利用し、新規の同期経路・データ形式・GAS 変更は行わず、手動同期 UI もすべて維持します（詳細設計：[docs/archive/auto-sync-design.md](archive/auto-sync-design.md)）。
- **トリガーと頻度**：
  - **起動時・フォアグラウンド復帰時（`visibilitychange` → `visible`）**：`meta.lastSyncAt` から 1 時間（`3,600,000 ms`）以上空いている場合のみ実行（未送信変更ありは Push、なしは Pull）。
  - **バックグラウンド移行時（`visibilitychange` → `hidden`）**：未送信変更がある（`dirty`）場合のみ 1 時間待機せず Push 実行（30 秒スロットル・変更直後の即時 Push・定期ポーリングは行いません）。
- **状態管理・排他・失敗時耐性**：
  - 未送信変更は IndexedDB `meta.syncDirty` に各書き込みトランザクションと原子的に記録し、Phase 4（`commitSyncResultToDb`）で `hasPendingLocalChanges === false` の場合のみクリアします（`pendingDeletedPhotos` / `pendingBackupRestoreAt` によるフォールバック付き）。
  - 前提条件（排他 `isSyncInProgress()`・オンライン・`syncConfig` 設定済み・非サンプルデータ・失敗後 5 分クールダウン外）を満たさない場合は静かにスキップし、失敗時も UI をブロックせず `syncDirty` を保持して次回同期へ回します。また `autoSyncService.ts` は `subscribeSyncState` で同期失敗を購読しており、排他ロック拒否および自動同期の実際の実行中（`isAutoSyncExecuting`）以外の**手動同期失敗**（自動同期の事前評価ウィンドウ中の手動失敗を含む）でも 5 分クールダウン（`failure_cooldown`）へ連携し、GAS エディタ等へのタブ切替直後の空振り・競合を防ぎます（手動同期自体はクールダウン対象外で即時実行可能、成功時に即解除）。
  - `SyncSection` は `subscribeSyncState` を購読して実行中状態および完了後の `lastSyncAt` 表示を共有します。

### セキュリティ境界と先行アプリ分離
- **画面側（Cloudflare Access）**：本番・プレビュー双方をワンタイムログインコード認証で保護。
- **データ側（GAS Web App）**：`SYNC_PASSPHRASE` による fail-closed 認証（定数時間比較）。シートの `SyncMeta.appIdentifier === 'sake-collection'` 検証や Drive フォルダ非公開確認を実施。
- **外部 LLM API 境界（Pages Functions プロキシ限定・2 キー物理分離）**：外部 LLM API（`generativelanguage.googleapis.com`、`gemini-helium` 固定）の呼び出しは **Cloudflare Pages Functions プロキシ（`functions/api/gemini.ts` 単一ファイルのみ）** に限定し、Cloudflare Access JWT 検証を通過した認証済みリクエストに対してのみ実行する。キーは 2 系統に物理分離し相互フォールバックを禁止する：**`food_pairing`（「食事に合うお酒を相談」）** は無料枠 `SAKE_GEMINI_API_KEY`（`tools` なし）を維持し、Web 検索必須の **`reference_price`（「相場目安の再推定」）** と **`bottle_registration`（「ボトル登録・一括取り込み（写真付き）」）** のみ `SAKE_GEMINI_ENABLE_GROUNDING === "true"` かつ別プロジェクトの有料 Tier 1 キー `SAKE_GEMINI_PAID_API_KEY`（`tools: [{ googleSearch: {} }]` 固定、`responseMimeType` 非併用）で許可する（未有効時は `403 action_disabled`、同一キー誤設定時は `503 paid_proxy_unconfigured`、Preview 環境はすべて未設定 `503` fail-closed）。説明修正（URL 指定）はコピー方式専用。`verify:data` / `verify:dist` では `functions/api/gemini.ts` 以外のエンドポイント参照（`dist/` 上限 **0 ファイル**）およびファイル×シンボル単位許可リスト（`ALLOWED_GEMINI_API_CALLER_SYMBOLS`）を検査する。
- **PWA**：`public/sw.js` は `/api/*`・`/cdn-cgi/*`・`/sw.js`・外部オリジンを完全に素通しし、`install` 時に Access リダイレクト等を受けた場合は中断して既存キャッシュを保護します。
- 先行アプリ（Smart Closet）とはリポジトリ・Drive・Sheets・GAS・Cloudflare Pages / Access を完全に分離しています。

---

## 5. 画面構成と現行機能一覧

下部ナビゲーション（4 タブ：**家にある酒** / **飲んだ記録** / **登録** / **データ管理**）＋モーダル／シートで構成します。

- **家にある酒（一覧）**：
  - レスポンシブ写真グリッド（`BottleGrid` / `BottleCard`）、同一銘柄のまとめ表示（`GroupDetailSheet`）、種類・状態フィルタ、横断検索（`SearchBar`）。`BottleCard` の銘柄名直下にはグループ内の相場目安サマリー（同額時は `相場目安 ¥X`、異額時は `¥最小〜¥最大`、未設定時は非表示。購入価格とは非混在）を表示。
  - **まとめて開封（選択モード）**（`BulkOpenActionBar` / `BulkOpenConfirmModal`）：一覧から複数の未開封ボトルを選択し、開封日指定つきで一括開封。
  - **食事に合うお酒の相談**（`FoodPairingConsultModal`）：ヘッダボタンから起動。在庫（未開封・開封済み）を銘柄単位で要約（`purchaseInfo`・`tastingNote` 等は型レベルで除外）し、献立・条件から生成したプロンプトを用いて **認証済みサーバー（`/api/gemini`、`gemini-helium` 固定）経由のアプリ内相談方式** と **プロンプトコピー方式** を切り替えられる（`GET /api/gemini` 利用可能時は保存済み `preferredMode ?? 'api'`、Preview 未設定 `503`・未認証 `403`・ローカル `404`・オフライン時はコピー方式が既定。無料枠超過・エラー時は入力を保持したまま 1 タップでプロンプトコピー＋コピー方式へ切替）。連携ステータス確認（`GeminiApiSettingsPanel`）はデータ管理タブに配置（API キー入力 UI なし）。
- **飲んだ記録**：
  - 飲み切りの時系列一覧と「手放した酒」の画面内サブタブ切り替え、「また買いたいのみ」絞り込み（`BottleHistoryList`）。
- **ボトル詳細**（`BottleDetailModal`）：
  - 写真ギャラリー（代表写真優先表示）、他端末からの未到着写真保護案内バナー（`pendingRemotePhotoCount > 0` 時）、基本スペック・種類別属性、開封日欄での開封日数補助表示（`opened` かつ開封日あり時のみ；同一銘柄シート `GroupDetailSheet` 内の各ボトル行でも同様に補助表示し、一覧カードでは非表示）、状態変更（`transitionBottleStatus` が `unopened` 以外の不正 `dateOverride` を例外拒否し、UI でも `min="1900-01-01" max="2100-12-31"`・インラインエラー表示・保存無効化・送信中ロックを実施）、4 部構成解説＋出典、購入情報と相場目安（根拠区分バッジ・補足メモ）の分離表示、「また買いたい」トグル。
  - 詳細起点のサブフロー：**本数の直接調整**（`BottleCountAdjustmentModal`：在庫の増減・開封数変更を原子的計画で実行）、**URL 指定による説明の修正**（`ExplanationCorrectionModal`：公開 URL を基にした再生成 JSON の差分確認反映）、**相場目安の専用再推定**（`ReferencePriceEstimateModal`）。
- **登録・編集**（`BottleFormModal`）：
  - 最小手入力、`vintageYear` 等の数値属性（`isNumberCategoryAttribute` / `inputType === 'number'`）の整数制約強制（`CategoryAttributesSection` での `step={1}`・`inputMode="numeric"`、`validateAndBuildBottleSubmission` での保存前エラー返却、`sanitizeCategoryAttributes` の `Number.isInteger` 強制、`geminiParser.ts` での非整数値警告付き `null` 化）、複数写真登録・差し替え・代表指定・未到着写真の保護案内バナー（`PhotoManagerSection`）、単体 Gemini 相談＋JSON 取り込み（`userEditedFields` 保護つき、`GeminiConsultSection`）、Gemini 一括取り込み＋`cropBox` 切り出し（`GeminiBatchImportModal`）、既存銘柄流用（`ReuseBottlePickerModal`）、複数本一括登録、編集時の説明修正／相場再推定連携。
- **データ管理・設定**（`DataManagementView` / `SyncSection`）：
  - 「今すぐ同期」ワンタップ実行・進捗表示、自動取得／手動接続設定・接続テスト（`ping`）、`MASS_DELETE_BLOCKED` 検知時の緊急警告・インメモリ一時解除コード生成／コピー・1 回限り一時許可同期 UI、省メモリ JSON バックアップ書き出し・2 段階検証＋確認モーダル付き復元、サンプルデータ投入・初期化。

---

## 6. リポジトリ構成と標準検証コマンド

### 主なディレクトリ・ファイル構成
```text
sake-collection/
├── .github/
│   ├── dependabot.yml                 # Dependabot 依存更新設定 (npm / github-actions 週次)
│   └── workflows/
│       ├── verify.yml                 # CI 標準検証ワークフロー (npm run verify)
│       └── visual-evidence.yml        # CI Playwright E2E＋視覚証跡固定コメントワークフロー
├── AGENTS.md / README.md              # 開発ルール正本・案内
├── docs/                              # 現行正本・運用文書群 (archive/ に履歴設計書・過去監査を分離)
├── e2e/                               # Playwright ブラウザ E2E・視覚証跡テスト (5 spec + helpers)
├── functions/
│   ├── _lib/accessJwt.ts              # Cloudflare Access JWT 検証共有モジュール
│   └── api/
│       ├── gemini.ts                  # Gemini API プロキシ (GET 稼働確認 / POST food_pairing 限定)
│       └── sync-config.ts             # 同期設定配信 (Access JWT 検証)
├── gas/                               # Code.gs, appsscript.json (clasp デプロイ対象)
├── playwright.config.ts               # Playwright 実行設定 (vite preview / SW block)
├── public/                            # sw.js, manifest.webmanifest, _headers, icons/
├── scripts/verify-data.ts             # verify:data 検証スクリプト
├── src/
│   ├── types/sake.ts                  # 全データモデル・同期型定義
│   ├── utils/                         # 汎用ブラウザ・表示整形 (clipboard.ts, format.ts)
│   ├── hooks/                         # 画面・ライフサイクルフック (useBulkOpenSelection.ts, useAutoSync.ts, useSyncInProgress.ts)
│   ├── domain/                        # 純粋ドメインロジック (22 モジュール；geminiParser.ts / pairingResponseFormat.ts を含む)
│   ├── storage/                       # IndexedDB 分割層 (dbConnection [runReadWriteTx] / photoStore / bottleStore / syncStorage / backupStorage + db.ts 公開ファサード), geminiSettingsStorage.ts (localStorage 分離), useCollection.ts, useBottlePhotos.ts
│   ├── services/                      # 同期・外部連携サービス (syncService.ts / autoSyncService.ts / geminiApiService.ts)
│   ├── data/                          # サンプルメタ定義 (sampleMeta.ts) + 受入確認用サンプルデータ本体 (sampleData.ts 動的 import・17 本・写真 4 枚)
│   ├── components/                    # UI コンポーネント (28 ファイル + bottle-form/ 4 セクション；DateInputWithShortcuts.tsx 追加)
│   ├── App.tsx / main.tsx / index.css
└── tests/                             # Vitest 恒常テスト (40 ファイル / 618 ケース) + helpers/ (GAS vm ハーネス・共通フィクスチャ)
    ├── storage{CrudAndTx,BackupAndMigration,BatchAndPhotos,SyncMeta}.test.ts
    ├── gasBackend{CoreAndDrive,MassDeleteGuard,MassDeleteOverride}.test.ts
    ├── syncService{CorePhases,Resilience,Validation,GasIntegration,PhotoSyncIntegration}.test.ts
    ├── syncConfigFunction.test.ts     # Functions Access JWT 実署名・fail-closed 検証
    ├── securityHeaders.test.ts        # _headers 静的検証
    ├── visualEvidenceSanitizer.test.ts # 視覚証跡ワークフロー権限分離・無害化検証
    └── その他ドメイン／フック／ポリシーテスト (25 ファイル) + helpers/gasTestHarness.ts, gasBackendFixtures.ts, syncServiceFixtures.ts
```

### 標準検証コマンド（`npm run verify`）
以下の 6 ステップを直列実行し、すべて exit 0 の場合のみ完了とみなします：
1. `verify:data`（`tsx scripts/verify-data.ts`）：
   - サンプルデータ整合性・双方向参照整合性（`validateBackupData` 委譲＋全 12 種・全 4 状態・SHA-256/byteSize）
   - 禁止コメント検査（`public/` を含む対象全体で `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` を検出）
   - 許可外 JSON・画像ファイル混入防止（ホワイトリスト方式＋`local-data/` Git 未追跡検査）
   - 許可ファイル以外の外部 LLM API 直呼び出し・ファイル×シンボル単位許可リスト（`ALLOWED_GEMINI_API_CALLER_SYMBOLS`）外の `geminiApiService` 参照およびシンボル違反・全 LLM SDK 参照禁止検査（`functions/api/gemini.ts` のみ `generativelanguage.googleapis.com` を許可。`src/`・リポジトリ直下設定ファイル・`index.html`・`functions/` 他ファイル・`gas/`・`public/`・`scripts/`、他社 LLM API、SDK は全面禁止）
   - 秘密情報（実 GAS URL・`VITE_GAS_`・`VITE_GEMINI_`・Google API キー形式）および他アプリ識別子混入防止検査
   - `gas/Code.gs` の `VALID_CATEGORIES` / `VALID_STATUSES` と `src/types/sake.ts` の完全一致検査
   - `public/_headers` の必須セキュリティ・キャッシュヘッダ検査
2. `verify:types`（`tsc --noEmit`）
3. `verify:lint`（`eslint . --max-warnings 0`：`gas/**/*.gs`・`e2e/` を含む JS/TS/GAS 全域検査、`no-explicit-any`・`ban-ts-comment` 強制）
4. `verify:test`（`vitest run`：ロジック・ストレージ・PWA ポリシー・GAS `node:vm` 結合・Functions JWT 検証・`_headers`・視覚証跡無害化テスト）
5. `verify:build`（`vite build`：本番ビルド＋SW プリキャッシュ注入）
6. `verify:dist`（`tsx scripts/verify-data.ts --dist`：ビルド後の `dist/` に対する許可外画像・JSON・許可外 LLM API 参照（`dist/` 許可数 **0 ファイル**）・秘密情報（`VITE_GAS_`・`VITE_GEMINI_`・Google API キー形式）・他アプリ識別子の混入検査および `dist/_headers` セキュリティヘッダ（`/api/gemini` の `Cache-Control: no-store` を含む）検査）

※ 上記 6 ステップに加えて、ブラウザ E2E・視覚証跡テスト（`npm run test:e2e` / CI `visual-evidence.yml`）を恒常実行します（詳細は [docs/verification-checklist.md](verification-checklist.md) 参照）。

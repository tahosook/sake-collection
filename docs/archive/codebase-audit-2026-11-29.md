# sake-collection コードベース・ドキュメント・AI開発運用 全体監査レポート

- **監査日**: 2026-11-29
- **対象スナップショット**: ブランチ `feat/food-pairing-consult-ui`（`5abca4c`）／ `origin/main`（`453a1a3`、PR #51 時点）
- **監査範囲**: リポジトリ全体（`src/`, `gas/`, `functions/`, `public/`, `scripts/`, `tests/`, `docs/`, `AGENTS.md`, `README.md`, ビルド・検証設定）
- **標準検証の現状**: `npm run verify` は exit 0（21 テストファイル・398 テスト全通過、`dist/assets/index-*.js` は 471.56 kB / gzip 138.77 kB）

---

## 0. エグゼクティブサマリー

### リポジトリ規模スナップショット
| 区分 | ファイル数 | 行数 | 備考 |
| :--- | ---: | ---: | :--- |
| `src/`（アプリ本体） | 48 | 20,393 | UI 22 ファイル（8,932行）、`App.tsx`（1,001行）、domain 17 ファイル、storage 3 ファイル、services 1 ファイル |
| `tests/`（恒常テスト） | 22 | 12,453 | 21 テストファイル（398 ケース）＋ GAS 用 `node:vm` ハーネス 1 ファイル |
| `docs/`（設計・運用文書） | 18 | 6,174 | 要件・全体設計・ステップ設計 4 本・機能設計 10 本・運用手順・判断ログ |
| `gas/`・`functions/`・`public/sw.js` | 4 | 1,976 | `gas/Code.gs`（1,396行）、`functions/api/sync-config.ts`（353行）、`public/sw.js`（217行）、`appsscript.json`（10行） |
| `scripts/verify-data.ts` | 1 | 703 | サンプル検証・禁止記述・混入防止・LLM 禁止・GAS 整合 |

### 総評：健全な土台と、51 PR の高速開発で蓄積した 4 つの負債
約 3 週間・51 PR という高密度な開発の割に、本リポジトリの基盤は堅実である。ランタイム依存は `react`・`react-dom`・`idb` の 3 パッケージのみ、`eslint-disable` / `@ts-ignore` / `as any` は 0 件、外部 LLM API の直接呼び出しも 0 件であり、`gas/Code.gs` や `public/sw.js` の本番コードそのものを `node:vm` で直接検証するテスト体制（398 テスト・1.4 秒）も優れている。

一方で、各機能の設計書に「既存ファイルは変更しない」という制約を置きつつ機能を追加し続けた結果、次の 4 領域に構造的な負債が溜まっている。

1. **テストが緑のまま潜伏している実害バグ・不整合**: フォーム入力のリセット条件（`BottleFormModal`）、ウィザード状態の意図しない初期化（`ReferencePriceEstimateModal`）、同期・復元後の画面アンマウント（`DataManagementView` / `SyncSection`）、Access 期限切れ時の SW キャッシュ全消去リスク（`public/sw.js`）、クロスレイヤー検証不整合。
2. **「触らずに足す」開発によるファイル肥大化と重複の連鎖**: `BottleFormModal.tsx`（1,691行・`useState` 40個）、`storage/db.ts`（1,538行）、`gas/Code.gs`（1,396行）、`App.tsx`（1,001行・`useState` 27個）をはじめ、モーダル殻（11箇所）、クリップボード処理（4箇所）、Gemini 3ステップ相談ウィザード（ドメイン＋UI まるごと 2 系統）が重複している。
3. **現行仕様の正本不在とドキュメントのドリフト**: 18 文書・6,174 行が積み上がり、`requirements.md`・`architecture.md` 等の主要文書が旧仕様（10 種類、相場推測禁止、ペアリング対象外）のまま放置されている一方、実装済みの 7 機能設計書が「実装前・レビュー待ち」表記のまま残っている。
4. **AI 開発コストと検証カバー範囲のミスマッチ**: `AGENTS.md` に終了済みの初期構築ルールや過度な多段レビュー儀式が残り、毎回 400〜670 行の設計書作成と 10 ファイル超のショットガン修正・200 箇所以上の日本語文面テストがコストを押し上げている。その一方で、CI では `dist/` が一度も検証されておらず、`gas/Code.gs` は ESLint 対象外、`public/sw.js` には `eslint-disable` 検査の抜け穴がある。

> **本レポートの構成**: 第 1〜3 部で洗い出し結果と根拠を網羅し、**第 4 部で「本当に今やるべき対応」と「やらなくてよいこと」を選別**している。

---

## 第 1 部：コードベース全体のリファクタリング候補（洗い出し）

### 1.1 顕在・潜在バグとデータ整合性リスク

| # | 事象と影響 | 根拠箇所 |
| :-: | :--- | :--- |
| B1 | **編集中フォームの全リセットバグ**: `useEffect` の依存配列に `photos` が含まれており、モーダル表示中に `photos` 参照が変わる（`refresh()` 等）と 30 項目以上の入力状態がすべて初期化される。 | `src/components/BottleFormModal.tsx:239-316` |
| B2 | **相場目安再推定ウィザードの途中リセットバグ**: `useEffect` が `[isOpen, target]` に依存しているが、呼び出し元の `App.tsx` が毎レンダーで `toReferencePriceEstimateTarget(...)` の新規オブジェクトを生成して渡しているため、モーダル表示中に親が再描画されると Step 1 に巻き戻る。 | `src/components/ReferencePriceEstimateModal.tsx:76-87`, `src/App.tsx:947` |
| B3 | **`refresh()` によるデータ管理・同期画面のアンマウント**: `useCollection` の `refresh()` が毎回 `setIsLoading(true)` を立て、`App.tsx` が `isLoading` 中にタブ本体を丸ごと「読み込み中...」へ差し替えるため、同期完了・バックアップ復元・サンプル投入直後に `DataManagementView` / `SyncSection` がアンマウントされ、完了バナーやアコーディオン展開状態が消失する。 | `src/storage/useCollection.ts:107-122`, `src/App.tsx:645-648, 815-827` |
| B4 | **Access 期限切れ時の Service Worker キャッシュ全消去リスク**: `install` イベントで Cloudflare Access のリダイレクト（302 / `opaqueredirect`）を受けると `cacheable === false` で何も保存されないが、例外を投げずに `self.skipWaiting()` を実行し、`activate` で旧バージョンの有効キャッシュを削除してしまう。結果としてオフライン起動シェルが空になる。また `CacheFirst` 側の `fetch()` に `try/catch` がなく未処理拒否になる。 | `public/sw.js:123-198` |
| B5 | **Gemini 取り込みとバックアップ検証の URL 基準不整合**: `geminiPrompt.ts` は `url.startsWith('http://') \|\| url.startsWith('https://')` しか見ないため `"https://"` や空白入り文字列を取り込めてしまうが、バックアップ書き出し時の `validation.ts` は `new URL()` ＋ `hostname.length > 0` を要求するため、取り込み成功後にバックアップ書き出しが失敗する状態を作り得る。 | `src/domain/geminiPrompt.ts:622`, `src/domain/validation.ts:268-275`, `scripts/verify-data.ts:120` |
| B6 | **GAS 写真メタの `0` フォールバックとクライアント検証の衝突**: `gas/Code.gs` は `width` / `height` / `byteSize` の欠損時に `0` を格納・返却するが、クライアントの `download_photos` 受信時は `validatePhotoRecord` で正の整数（`> 0`）を要求するため、欠損メタを持つ写真がダウンロード検証で失敗する。 | `gas/Code.gs:316-356, 1305-1307, 1374-1376`, `src/services/syncService.ts:621`, `src/domain/validation.ts:314-322` |
| B7 | **バックアップファイル名の日付が UTC 基準**: アプリ内の他箇所はローカル日付 `getTodayDateString()` を使うが、バックアップ書き出しのファイル名だけ `new Date().toISOString().slice(0, 10)` を使っており、JST 00:00〜08:59 に前日日付になる。 | `src/components/DataManagementView.tsx:81` |
| B8 | **IndexedDB トランザクション・クローズの境界不備**: ① `getDb()` 接続中に `closeDb()` が走ると `db.close()` した直後のクローズ済みハンドルをそのまま返却する。② `importBackupData()` の `catch` で `tx.abort()` を呼ばず放置している（他関数は明示 abort）。③ `deletePhoto()` が `photo.deleted = true` の論理削除を行っており、「ローカル `photos` ストアは物理削除のみ」とする不変条件に反する（本番コードからは未使用だが export 済み）。 | `src/storage/db.ts:103-111, 714-722, 1328-1333` |
| B9 | **`validation.ts` の型検証漏れ**: `abv` / `volumeMl` / `purchasePriceYen` に `Number.isFinite` チェックがなく（`NaN`/`Infinity` が通過）、`categoryAttributes`・`purchaseInfo` に `!Array.isArray` チェックがなく、`categoryAttributes` の値型や `userEditedFields` の要素型も未検証。また `createdAt`/`updatedAt` は正規表現のみで実在日時を検証していない。 | `src/domain/validation.ts:14, 91-96, 135-169, 238-240` |
| B10 | **GAS とクライアントの同期仕様ドリフト**: ① 同時刻タイブレーク時の `driveFileId` 解決がクライアント（ローカル優先）と GAS（サーバー優先）で逆転。② `gas/Code.gs` の `verifyPassphrase` は定数時間比較を謳うが、長さ不一致で早期リターンしている。③ `gas/Code.gs` の一部辞書が `Object.create(null)` ではなくプレーン `{}` を使っている。 | `src/domain/syncMerge.ts:109` vs `gas/Code.gs:1062`; `gas/Code.gs:194-209, 999-1052, 1353` |

---

### 1.2 肥大化モジュール（God Components / Monolithic Modules）

| ファイル | 行数 | 規模指標 | 混在している責務 |
| :--- | ---: | :--- | :--- |
| `src/components/BottleFormModal.tsx` | 1,691 | `useState` 40個・`as` 14箇所・子モーダル 4 個 | フォーム状態管理、`userEditedFields` 追跡、写真ドラフト CRUD、Gemini 単体/一括取込、流用＋写真クローン、重複検出、独自バリデーション＆DTO 構築、種類変更時の属性移行、4 画面分のネストモーダル制御 |
| `src/storage/db.ts` | 1,538 | export 関数 30+ | IDB 接続管理、ボトル CRUD、一括開封・本数調整トランザクション、写真 CRUD、Meta KV、同期コミット＆クロックスキュー補正、ストリーミングバックアップ書出・復元、サンプル投入・初期化 |
| `gas/Code.gs` | 1,396 | ES5 単一ファイル | HTTP ルーティング、認証・排他ロック、ペイロード検証・大量削除ガード、Sheets 非破壊書込・Drive 3値操作、4 アクションハンドラ（`handleSyncMetadata` 単体で 268 行） |
| `src/domain/geminiPrompt.ts` | 1,020 | 5 責務混在 | 種類別解説軸定義、相場目安ルール定数、プロンプト構築、`cropBox` 検証、単体/一括/自動 JSON 解析、`userEditedFields` 保護マージ |
| `src/App.tsx` | 1,001 | `useState` 27個・通知 state 6個 | ナビゲーション、検索・フィルタ導出（`useMemo` なし）、8 モーダル開閉とオブジェクトスナップショット保持、まとめて開封状態機械、本数調整後のシート表示予測、空端末復元、登録後タブ遷移（3箇所重複） |
| `src/domain/explanationCorrection.ts` | 924 | 6 責務混在 | SSRF/プライベート IP 検証、プロンプト生成、出典マージ、Gemini JSON 応答解析、差分適用、3 ステップ UI 状態機械 |
| `src/domain/bottleCountAdjustment.ts` | 841 | 5 責務混在 | 差分計算、個体情報量スコア＋4 種の比較器、対象上書きプール解決、追加テンプレート抽出、調整プラン構築 |
| `src/components/ExplanationCorrectionModal.tsx` | 840 | `useState` 10個 | 3 ステップウィザード、URL リスト編集、プロンプトプレビュー、コピー、JSON 貼付＆エラー表示、4 部構成＋出典の前後比較 |
| `src/components/BottleCountAdjustmentModal.tsx` | 832 | `useState` 9個 | ステッパー制御、削除モード＆2 種の日付入力、プレビュー生成、4 バケットの対象ボトル個別選択アコーディオン |
| `src/components/BottleDetailModal.tsx` | 703 | Props 17個 | 写真切替、インライン状態変更、在庫サマリ＋調整入口、属性表示、4 部解説・出典、購入価格／相場目安カード、削除確認 |
| `src/services/syncService.ts` | 688 | 主関数 375行 | 設定自動取得・再認証リトライ・サンプル/空端末ガード・クロックスキュー確認・4 フェーズ同期オーケストレーション・DL キャッシュ整合検証 |
| `src/domain/foodPairingPrompt.ts` | 671 | 4 責務混在 | UI 選択肢定数、在庫サマリ、ペアリング向けグループ化＆独自属性フォーマット、プロンプト生成 |

---

### 1.3 横断的なコード重複（コピペの連鎖）

1. **モーダル／シートの殻（11 箇所で直書き）**: 共通 `<ModalShell>` が存在せず、10 コンポーネント＋`DataManagementView.tsx:387-450` の復元ダイアログが毎回 `fixed inset-0`・レイアウトサイズ・ヘッダ・閉じるボタンを手書きしている。その結果、**全 11 モーダルとも Esc キー閉じ・背景クリック閉じ・背景スクロール固定・フォーカス制御が未実装**で、z-index も `z-50` と `z-[60]` が混在している。
2. **クリップボードコピー＋`execCommand` フォールバック（4 箇所）**: `ExplanationCorrectionModal.tsx:61-85`、`ReferencePriceEstimateModal.tsx:34-58`、`FoodPairingConsultModal.tsx:33-57` に同一実装が 3 コピーあり、`GeminiConsultSection.tsx:33-60` だけ別実装で `writeText` 失敗時にフォールバックせず `alert()` を出してしまう。
3. **Gemini 3 ステップ相談ウィザード（ドメイン＋UI まるごと 2 系統重複）**:
   - ドメイン層: `explanationCorrection.ts:545-661, 832-924` と `referencePriceEstimate.ts:176-293, 403-496` で、`normalizeErrorCode`・`buildGeminiReportedFailure`・JSON エンベロープ解析・3 ステップ状態機械（6 遷移関数）がほぼ同一構造で重複。
   - UI 層: `ExplanationCorrectionModal.tsx`（840行）と `ReferencePriceEstimateModal.tsx`（619行）で、3 ステップインジケータ、プロンプト展開・再コピー、JSON 貼付、`parseFailure` カード、フッターボタン配置が構造的に重複。
4. **相場目安カード表示（3 ファイル 4 箇所）**: `BottleDetailModal.tsx:575-683`、`ReferencePriceEstimateModal.tsx:429-511`（前後 2 箇所）、`GeminiBatchImportModal.tsx:482-525` で `estimationBasis === 'inferred'` 分岐・バッジ・根拠メモ表示を都度実装。
5. **閉じるボタン付き緑の完了通知バナー（8 箇所）**: `App.tsx:654-686`（2 箇所）、`BottleDetailModal.tsx:275-292, 470-487, 599-616`（3 箇所）、`BottleFormModal.tsx:1191-1206, 1364-1379`（2 箇所）、`GroupDetailSheet.tsx:123-140`（1 箇所）。
6. **日付入力＋ショートカットボタン（3 箇所）**（`BulkOpenConfirmModal.tsx:89-121`、`BottleCountAdjustmentModal.tsx:512-544, 593-624`）、**日時フォーマッタ（2 箇所）**（`SyncSection.tsx:79-88`、`DataManagementView.tsx:46-54`）、**4 部構成解説見出し（3 箇所）**（`BottleFormModal.tsx:1209-1272`、`BottleDetailModal.tsx:491-514`、`ExplanationCorrectionModal.tsx:46-51`）。
7. **ドメイン内の小ユーティリティ重複**:
   - `isRecord` プレーンオブジェクト判定（`explanationCorrection.ts:138`, `referencePriceEstimate.ts:88`, `gas/Code.gs:244`, 他インライン多数）
   - `isInStockBottle` 判定（`bottleCountAdjustment.ts:118`, `foodPairingPrompt.ts:103`, 他 `sortAndGroup.ts`・`searchAndFilter.ts`・`bottleUtils.ts` にインライン）
   - 代表写真 ID 解決（`photoUtils.ts:133` に `resolveEffectivePrimaryPhotoId` があるのに `bottleUtils.ts:201`, `sortAndGroup.ts:199`, `db.ts:871, 985` 等で再実装）
   - `pendingDeletedPhotos` 追記と写真クローン処理（`db.ts` 内で 2〜3 箇所ずつ重複）
   - **サンプルデータ検証の 3 重実装**: `src/domain/validation.ts`、`scripts/verify-data.ts:31-247`、`tests/setup.test.ts:110-210`。
8. **`public/sw.js` と `src/domain/pwaPolicy.ts` の完全二重管理**: `src/domain/pwaPolicy.ts:15-139` は本番コードから一切 import されておらず、`public/sw.js:6-93` に 4 関数を手動コピーしている。ビルド時・テスト時の同一性チェックもない。

---

### 1.4 責務越境・パフォーマンス・デッドコード・型安全性

- **UI へのドメインロジック漏出**:
  - `BottleFormModal.tsx`: バリデーション・状態別日付クリア・属性サニタイズ（`L663-795`）、`'ワイン' → 'スパークリングワイン'` 時の `userEditedFields` 移行（`L994-1016`）、写真クローン（`L601-616`）、URL 検証（`L632-639`）。
  - `BottleHistoryList.tsx:24-34`: 飲み切り／手放した一覧のソート順が `src/domain/sortAndGroup.ts` ではなくコンポーネント内にある。
  - `ReuseBottlePickerModal.tsx:26-47`: `filterBottles` を再利用せず独自検索しており、蔵元・産地などの `categoryAttributes` が検索対象から漏れている。
  - `App.tsx:311-371`: 本数調整後に `GroupDetailSheet` が残るかを UI 側で `filterBottles` を再実行してシミュレートしている。また登録後のタブ切替ロジックが 3 箇所（`L474-500, 516-525`）で重複。
  - `ExplanationCorrectionModal.tsx:53-59`: `canonicalizeUrlForMatch` がドメインではなく UI に置かれている。
- **状態管理・パフォーマンス負債**:
  - **全写真の毎回フルロード**: `useCollection.ts:111-114` が起動時および**あらゆる更新のたび**に `getAllPhotos(false)` で全写真の Base64 `dataUrl` を全件メモリへ読み直している（`AGENTS.md §6` の「一覧では代表写真のみを効率よく読むこと」と乖離）。`db.ts:790, 1206, 1354` や `syncService.ts:398` も `photos` 全件 `getAll()` を行う。
  - **`useMemo` 不在と古いスナップショット**: `useCollection.ts:258` の `bottles` と `App.tsx:141-215` の絞り込み・グループ化が未メモ化で毎描画再計算。また `selectedBottleForDetail` 等が ID ではなくオブジェクトスナップショットを保持しているため、他経路で `bottles` が更新されても詳細画面が自動追従しない。
  - **単一バンドル肥大化**: `App.tsx:38-47` が全 11 モーダルを同期 import しているため、`dist/assets/index-*.js` が **471.56 kB**（Vite の 500 kB チャンク警告の目前）に達している。
  - **未使用 IndexedDB インデックス**: `db.ts:83-85, 92` で定義した `by_category`, `by_status`, `by_updatedAt`（2 箇所）の計 4 インデックスは一度も参照されていない。
- **残骸・デッドコード・未定義 CSS クラス**:
  - `src/storage/syncService.ts`（1 行の re-export シム）: リポジトリ全体で import 元 0 件。
  - `src/components/Icons.tsx:19-23`（`DisposedIcon`）、`src/storage/useCollection.ts:128`（`addBottle`）、`src/domain/validation.ts:463`（`validateImportBottleJson`）、`src/storage/db.ts` の複数 export（`deletePhoto`, `hardDeleteBottle` 等）が本番 `src/` から未使用。
  - **存在しない Tailwind クラス（無効果）**: `tailwindcss-animate` 未導入のまま `animate-in`, `fade-in`, `slide-in-from-bottom-6` が 10 ファイル超に散在。さらに `hover:bg-stone-150`（`SearchBar.tsx:44`）、`py-0.2`（`Navigation.tsx:84`）、`no-scrollbar`（`SearchBar.tsx:121`）、`scrollbar-none`（`ReuseBottlePickerModal.tsx:119`）も未定義。
- **型アサーションの集中（`as` の多用）**:
  - `as any` は 0 件だが、`src/types/sake.ts:197` の Discriminated Union（`BottleRecord<C>`）を扱いにくくする形で、UI に 18 箇所（うち `BottleFormModal.tsx` に 14 箇所：`as BottleRecord`, `as CreateBottleInput`, `as CategoryAttributes` 等）、ドメイン・ストレージ層に約 48 箇所の `as` キャスト（`bottleUtils.ts:233, 277-284`, `validation.ts:284, 336`, `syncService.ts:183, 243`, `db.ts:280, 526, 731...` 等）が発生している。
- **ユーザー向け UI への英語・内部文言の漏れ**:
  - `GeminiConsultSection.tsx:251`: `skippedFields.join(', ')` により `description.summary` 等の英語フィールドキーがそのまま日本語メッセージ内に表示される。
  - `DataManagementView.tsx:382`: `ステップ4: クラウド同期・Access 保護対応版。` という開発段階ラベルが残存。
  - `ExplanationCorrectionModal.tsx:529`, `ReferencePriceEstimateModal.tsx:385`: 英語の `parseFailure.errorCode` がそのまま画面表示される。

---

### 1.5 バックエンド（`gas/Code.gs`・`functions/api/sync-config.ts`）固有の課題

- **`functions/api/sync-config.ts:270-284, 308-336`**: 設定不備・JWT 検証失敗時のエラー JSON に、不足している環境変数名（`SAKE_GAS_URL` 等）、`expectedIssuer`、`kid`、生の例外メッセージを含めて返却している（Cloudflare Access の内側とはいえ、エラー応答の情報露出は最小限に抑えるべき）。
- **`gas/Code.gs` の検証範囲の偏り**: `validateBottlePayload`（`L266-314`）は主要 9 項目のみ検査し、`categoryAttributes`・状態と日付の整合・`purchaseInfo`・`referencePrice`・`primaryPhotoId ∈ photoIds` は未検証。クライアント側も `syncService.ts:661-669` でリモート受信ボトルを `validateBottleRecord` に通さず保存している。
- **`gas/Code.gs` が ESLint / TypeScript の完全対象外**: `eslint.config.js:11` は `**/*.{ts,tsx,js}` のみで `.gs` を含まない。また `scripts/verify-data.ts:659-685` は `VALID_CATEGORIES` しか照合せず `VALID_STATUSES`（`gas/Code.gs:47`）は未照合。

---

## 第 2 部：ドキュメントとコードのドリフト（洗い出し）

### 2.1 データモデル・種類数・サンプル件数のドリフト

| ドリフト項目 | コードの実装（正） | 古い記述が残っているドキュメント |
| :--- | :--- | :--- |
| **種類数（10種 → 12種）** | `SAKE_CATEGORIES` は **12 種**（`スパークリングワイン`・`梅酒・果実酒` 追加済）：`src/types/sake.ts:6-19`, `src/domain/categories.ts:21-75`, `gas/Code.gs:33-46` | `docs/requirements.md:22,81,91-101`、`docs/architecture.md:22-25,35-45`、`docs/step1-design.md:20,29,62,80`、`docs/step2-design.md:33,49,51,102,110`、`docs/audit-fixes-design.md:86`、`docs/wide-layout-design.md:52,87,228`、`docs/category-hint-fix-design.md:61,64,102,222-225` |
| **ヴィンテージ対象種類** | ワイン＋スパークリングワインの **2 種**（`hasVintageYearCategory`：`src/domain/categories.ts:99-103`） | `docs/architecture.md:109`（「ヴィンテージ（ワインのみ。null は 'nv'）」） |
| **`ReferencePriceInfo` 型** | `estimationBasis?: 'market' \| 'inferred'` を追加済（`src/types/sake.ts:137-150`） | `docs/architecture.md:52`、`docs/step2-design.md:108`（`estimationBasis` 欠落） |
| **サンプルボトル件数** | **17 本**（`src/data/sampleData.ts`、PR #43 で拡充） | `docs/wide-layout-design.md:219`、`docs/bulk-open-design.md:426`、`docs/bottle-count-adjustment-design.md:650`、`docs/category-hint-fix-design.md:280`、`docs/reference-price-inference-design.md:125,636`（いずれも「14本」表記） |
| **リポジトリ構成図** | `src/domain/` 17 ファイル、`src/services/syncService.ts`、`gas/`、`functions/`、`public/` | `docs/step1-design.md:107-146`（Step 1 時点の古いツリーのまま）。また `src/storage/syncService.ts`（未使用シム）が `docs/step3-4-design.md:300`、`category-revision-design.md:49,319,400`、`reference-price-inference-design.md:44,521` に保護対象として残存 |

### 2.2 要件・スコープ・設計仕様の直接矛盾

1. **食事ペアリング相談の「対象外」記述**: `docs/requirements.md:11, 26-27` はペアリング相談を「対象外（必要になったら後付け）」としたまま未更新だが、実装ではヘッダ CTA `食事に合う酒を相談`＋`FoodPairingConsultModal`（`src/App.tsx:545-554`, `src/domain/foodPairingPrompt.ts`）が追加済み。
2. **相場目安の推測禁止記述**: `docs/requirements.md:62` および `docs/step2-design.md:96` は「同じ商品と確認できない場合は無理に推定せず空欄にする」と明記しているが、実装では根拠ベースの推測（`estimationBasis: 'inferred'`）と専用再推定モーダルを許可済み（`docs/reference-price-inference-design.md`）。
3. **登録プロンプトの `categoryHint`・種類別軸**: `docs/step2-design.md:28, 51-91` は登録相談時に `categoryHint` と種類別の解説軸を渡す仕様のままだが、`docs/category-hint-fix-design.md` で廃止され中立な 4 部ガイドに変更された（`step2-design.md` 側に改訂注記なし）。
4. **`docs/architecture.md` §5（画面構成）の大幅な欠落**: 実装済みの 7 大機能（ワイド画面レイアウト、Gemini 一括取り込み＋`cropBox`、まとめて開封、本数直接調整、URL 指定の説明修正、相場目安再推定、食事ペアリング相談）が一切記載されていない。
5. **PWA ポリシーのバンドル記述と実装の乖離**: `docs/pwa-design.md:144` は `src/domain/pwaPolicy.ts` を「ビルド時に `sw.js` へバンドル（または共有）する」と記載しているが、実態は `public/sw.js:6-93` への手動コピーであり、`vite.config.ts:12-82` は `CACHE_VERSION` と `PRECACHE_URLS` の文字列置換しか行っていない。
6. **ワイド画面コンテナ幅の差異**: `docs/wide-layout-design.md:70-71` は `max-w-6xl mx-auto` を指定しているが、実装（`src/App.tsx:533, 559`）は段階指定（`max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl`）。
7. **リンク切れ・基準の揺れ**:
   - `docs/requirements.md:4` がリポジトリに存在しない `sake-collection-requirements-review-summary.md` を参照。
   - コミット `58187f5` で `AGENTS.md §6` を根拠に `docs/category-revision-design.md` から実運用の保有本数表現を削除した経緯がある一方、`docs/food-pairing-consult-design.md:15, 22, 23, 124, 171-179, 532, 561, 563` には「実運用においてコレクションが 160 本超の規模になると」という記述が多数残っており、基準が一貫していない。

### 2.3 ステータス管理・運用ログ・`README.md` のドリフト

- **実装済みの 7 機能設計書がすべて「実装前・レビュー待ち」表記のまま**:
  - `docs/bulk-open-design.md:5`（`設計確定（実装前）`）
  - `docs/bottle-count-adjustment-design.md:5`、`docs/explanation-correction-design.md:5`、`docs/category-hint-fix-design.md:6`、`docs/category-revision-design.md:5`、`docs/reference-price-inference-design.md:5`、`docs/food-pairing-consult-design.md:5`（いずれも `設計案（実装前・レビュー待ち）`）
- **`docs/decisions-and-incidents.md` の更新停止**: 最終更新が 2026-11-19（PR #33、`DEC-001`〜`DEC-005`）で止まっており、PR #34〜#51 で行われた重要判断（12 種類改定と GAS 先行デプロイ、相場目安の推測許可、ペアリング相談のスコープ拡張、本数調整の設計判断等）が記録されていない。
- **`README.md` の整理不足**:
  - `README.md:12-30` が現行の正本・運用手順・過去の機能 PR 設計書 10 本を区別なくフラットに 19 行羅列している。
  - `README.md:34` が `npm run verify` の詳細参照先として `docs/step1-design.md` を指しているが、同書は固定 10 種類の記述のままで `verify-data.ts` の検査項目 #4〜#6（外部 LLM 禁止・秘密情報/先行アプリ分離・GAS 種類一致）を記載していない。

---

## 第 3 部：AI 開発コストを押し上げている要因（ルール妥当性 × コード準拠）

### 3.1 `AGENTS.md` ルール自体の棚卸し（妥当性評価）

`AGENTS.md`（75 行）は毎セッションのシステムコンテキストに読み込まれる重要文書である。各条項を「守るべき本質的ガードレール」「陳腐化した履歴ノイズ」「AI 開発コストを過剰に押し上げている儀式」に仕分けると次の通りになる。

| 箇所 | 評価 | 具体的な問題と根拠 |
| :--- | :--- | :--- |
| 前文（`L3-4`）、§1（`L8, L10`）、§3（`L22`）、§4（`L33`）、§5（`L37`）、§6（`L50`）、§8（`L66-67`） | **陳腐化（削除対象）** | 初期構築時の履歴・完了済み事項（「同期処理はステップ4まで入れない」「初期コミット後にブランチ保護設定」「実データ前にバックアップ用意」「ステップ0 初期コミットと Antigravity 承認設定」等）がそのまま残り、毎回トークンを消費しつつ現行状態を誤認させる。 |
| §1（ローカルファースト、外部 LLM 直呼び出し禁止、日本語 UI / 英語識別子）、§2（`npm run verify` exit 0、抑制コメント/any 禁止）、§6（公開リポのプライバシー・境界分離・`local-data/`・背景写り込み注意）、§7（先行アプリ非接触）、§8（`L68` 作業前ディレクトリ/ブランチ確認） | **妥当（維持すべき中核不変条件）** | 実際にデータ消失・情報漏洩・品質劣化を防いでおり、自動化（`verify:data` / `lint`）とも噛み合っている。ただし §2（`L16`）の参照先 `docs/step1-design.md` は古いため更新が必要。 |
| §3（`L22-24` テスト方針） | **方針は妥当だが運用に抜け道** | 「UI ソース文字列テストを条件にしない」は極めて妥当だが、実態では `src/domain/` 側のプロンプト生成・警告文に対する日本語部分一致アサーションが **200 箇所以上** 蓄積しており、文面を少し整えるだけでテストが壊れる同種のコストを生んでいる（後述 3.3）。 |
| §4（`L29, L32` チェックリスト固定・小修正でも全フェーズ必須） | **過剰コスト（見直し推奨）** | 「小さい修正でも計画フェーズを省略しない」＋「Argon 作成のチェックリストを Flash は変更不可」の運用が、機能追加のたびに **400〜670 行の設計書** を生み出し（直近 5 機能だけで 2,959 行）、軽微な修正でも `/plan` への差し戻し往復を誘発している。 |
| §5（`L37-43` 原則 2 者レビュー・多段仲介） | **過剰コスト（規模別ティア推奨）** | 毎 PR で ChatGPT＋Grok 両者レビュー（Grok はユーザー手動中継）→ Muse 1 件ずつコード検証・仕分け → ユーザー承認 → Flash 修正 → 再レビュー、という手順は、設計・セキュリティ変更には有効だが、軽微なリファクタや小バグ修正ではターン数・ユーザー負担・トークン消費が成果に見合わない。 |
| §7（`L57-61` モデル名・人格名のハードコード） | **硬直化（役割ベース化推奨）** | `Antigravity の Argon`・`Flash High`・`Muse` 等、特定モデル名・運用体制に固定されているため、モデル更新（例：上位モデルの導入）や単独エージェント完結の運用へ移行するたびにルール違反状態になる。 |

### 3.2 コード・検証基盤のルール準拠状況と「検証の穴」

**ルールにしっかり準拠できている点**:
- `eslint-disable` / `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `any`: 検査対象コード内は **0 件**。
- 外部 LLM API 直呼び出し・LLM SDK 依存: **0 件**。
- UI ソース文字列テスト（TSX テキスト検査）: **0 件**（全 21 テストファイルで `src/components/` の import なし）。
- Gemini 送信前の背景写り込み注意（`GeminiConsultSection.tsx:163-165`）および `local-data/` の `.gitignore`・Git 未追跡検査: **準拠**。

**ルールとの乖離・検証基盤の穴**:
1. **CI でビルド成果物（`dist/`）が一度も検証されていない（`AGENTS.md §2, §6` との乖離）**:
   - `package.json:10` の実行順が `verify:data → types → lint → test → verify:build` であり、`.github/workflows/verify.yml:26` はクリーンな環境で `npm run verify` を 1 回だけ実行するため、`verify:data` 実行時点で `dist/` が存在しない（`docs/pwa-design.md:305-306` に「ローカルでは 2 回回して確認」と苦肉の策が書かれている）。
   - さらに `scripts/verify-data.ts:544` の `verifyNoSecretsOrCrossAppIdentifiers` は `ignoredDirs` に `'dist'` を明示除外しているため、2 回回しても `dist/` への秘密情報・`VITE_GAS_`・先行アプリ識別子混入は一切検査されない。
2. **`public/sw.js` が禁止コメント・LLM 検査から漏れている**:
   - `eslint.config.js:23-39` 自体には `eslint-disable` 禁止ルールがなく、`scripts/verify-data.ts:254-260` のテキスト走査に依存しているが、対象ディレクトリに `public/` が含まれていないため、`public/sw.js` に `eslint-disable` を書いても `npm run verify` が通る。`verifyNoDirectLlmApi`（`L445`）も `public/` と `scripts/` を対象外にしている。
3. **`gas/Code.gs` が ESLint・TypeScript の対象外**:
   - `eslint.config.js:11` は `**/*.{ts,tsx,js}` のみ、`tsconfig.json:20` も `gas/` を含まない。
4. **`AGENTS.md §6` の「一覧では代表写真のみを効率よく読むこと」が未達**:
   - 1.4 節のとおり、`useCollection.ts:113` は毎回全写真の `dataUrl` を一括読み込みしている。

### 3.3 コンテキスト膨張・ショットガン手術・脆いテストによるコスト

1. **「現行仕様」を把握するための読込コストが肥大化**:
   - 18 個の設計書（計 6,174 行）に現行仕様と過去仕様が混在しているため、AI が新機能を設計・実装する前に複数の古い文書を読み比べ、コードで裏取りする無駄なターン・トークンが毎回発生する。
2. **変更局所性の低さ（ショットガン手術）**:
   - **種類（`SakeCategory`）や属性を 1 つ追加するだけ**で **11〜13 ファイル** の同期修正が必要（`src/types/sake.ts`、`src/domain/categories.ts`、`geminiPrompt.ts` 内の手書き属性一覧 `L148-159`、`foodPairingPrompt.ts` のハードコード `switch` `L204-217`、`sampleData.ts`、`gas/Code.gs`、`Badge.tsx`、`BottleFormModal.tsx` の `key === 'vintageYear'` 4 箇所等）。
   - **ボトル項目を 1 つ追加するだけ**で **8〜12 ファイル**（`sake.ts`、`validation.ts`、`verify-data.ts`、`tests/setup.test.ts`、`bottleUtils.ts`、`bottleCountAdjustment.ts`、`geminiPrompt.ts`、`sampleData.ts` の 17 個のインラインオブジェクト、`BottleFormModal.tsx` 内の 7 箇所、`BottleDetailModal.tsx` 等）に波及する。
   - 特に `verify-data.ts`（`L31-247`）と `tests/setup.test.ts`（`L110-210`）が `validation.ts` を再利用せず同じ検証を手書きしているため、モデル変更のたびに検証コードを 3 箇所直す羽目になっている。
3. **日本語文面への過剰なテスト結合（約 224 件の `toContain`）**:
   - 同期・ストレージ・状態遷移・本数調整のテストは不変条件を検証する高品質なスイートだが、プロンプト・警告文系 6 ファイル（`tests/geminiImport.test.ts`: 56 件、`tests/foodPairingPrompt.test.ts`: 53 件、`tests/explanationCorrection.test.ts`: 42 件、`tests/geminiBatchImport.test.ts`: 25 件、`tests/validation.test.ts`: 25 件、`tests/referencePriceEstimate.test.ts`: 23 件）が、日本語プロンプト文面やエラー文章の細かいフレーズに強く結合している。プロンプト改善のたびにテスト修正が大量発生する構造になっている。

---

## 第 4 部：全体見直しと選別（本当に必要な対応 vs やらなくてよいこと）

第 1〜3 部で洗い出した項目は多岐にわたるが、本アプリは**本人専用のローカルファースト PWA**であり、すべてを大規模リファクタリングするのは過剰投資になる。ここでは「①実害バグ・データ/セキュリティ保護」「②今後の AI 開発コスト削減（トークン・ターン・手戻りの低減）」「③作業量に対する投資対効果（ROI）」の 3 軸で厳しく選別した。

---

### 優先度 A：最優先で対応すべきもの（4 パッケージ）

#### A-1. 実害バグ・データ整合性・SW キャッシュ保護の修正（最優先・小〜中規模 1 PR）
放置すると日常利用やオフライン復帰・バックアップ時に直接困る不具合のみをピンポイントで潰す。

- [ ] `src/components/BottleFormModal.tsx:316` — `useEffect` 依存から `photos` を外し（またはモーダルオープン時 1 回初期化に限定し）、入力中のフォームリセットを防止する。
- [ ] `src/components/ReferencePriceEstimateModal.tsx:76-87` ＋ `src/App.tsx:947` — `target` 参照変化でウィザードが初期化されないよう、モーダルオープン時の遷移またはキー（`target.id` 等）ベースに修正する。
- [ ] `src/storage/useCollection.ts:107-122` ＋ `src/App.tsx:645-648` — 初回ロード（`isInitialLoading`）と更新後の再取得（バックグラウンド更新）を分離し、`refresh()` で `DataManagementView` / `SyncSection` がアンマウントされないようにする。
- [ ] `public/sw.js:145-198` — `install` で必須アセット（`/` 等）がキャッシュ不能（Access リダイレクト等）だった場合は `skipWaiting()` や旧キャッシュ削除に進まず失敗（または既存キャッシュ維持）させ、`CacheFirst` にもオフライン例外ハンドリングを追加する。あわせて `tests/pwaPolicy.test.ts` 等で `src/domain/pwaPolicy.ts` と `public/sw.js` の挙動一致を検証する（またはビルド時生成に統一する）。
- [ ] クロスレイヤー検証の小修正 4 点:
  1. `src/domain/geminiPrompt.ts:622` の出典 URL 検証を `src/domain/validation.ts:268-275` と共通化（`new URL` ＋ `http:/https:` ＋ `hostname`）。
  2. `src/components/DataManagementView.tsx:81` のバックアップファイル名日付を `getTodayDateString()` に統一。
  3. `gas/Code.gs:316-356, 1305-1307, 1374-1376` の `width`/`height`/`byteSize` の `0` フォールバックと `validatePhotoRecord` の不整合を解消（あわせて `gas/Code.gs:194-209` の長さ比較早期リターン修正、`L999-1052, 1353` の `Object.create(null)` 統一、`functions/api/sync-config.ts:270-336` のエラー応答からの内部詳細削除も同時に実施）。
  4. `src/storage/db.ts:103-111`（`closeDb()` 競合時のハンドル返却）、`L1328`（`importBackupData` の `tx.abort()` 追加）、`L714-722`（不変条件に反する未使用 `deletePhoto` の削除）。

#### A-2. `AGENTS.md` の軽量化・現行化（AI 開発コスト削減の最大レバレッジ・1 PR）
毎回の AI 開発の「起動コストと往復コスト」を構造的に下げる。

- [ ] 完了済みの初期構築・ステップ 0 関連の記述（§1 のステップ4制限、§4 のブランチ保護未設定、§6 のバックアップ未実装、§8 のステップ0手順など）を削除する。
- [ ] §4・§5 のプロセスを変更規模で **2〜3 ティアに分離**する（例：①軽微修正・バグ修正・文言修正＝設計書不要・PR 本文の簡潔な説明＋`npm run verify`＋片方またはセルフチェックで可、②通常機能追加・リファクタ＝簡潔な設計メモ＋1〜2者レビュー、③データモデル／同期／セキュリティ変更＝従来通り厳格な設計＋2者レビュー）。
- [ ] §7 の固定モデル名・人格名（`Argon` / `Flash High` / `Muse`）を「設計／実装／検証・マージ」の**役割ベース**に改め、モデル進化やワークフロー改善のたびに陳腐化しない形にする。
- [ ] §3 に「プロンプト文面や日本語エラー文の完全一致アサーションは増やさず、構造・不変条件・エラーコードをテストする」方針を追記する。
- [ ] §2 の検証コマンド内訳の参照先を最新の正本（`docs/architecture.md` または `README.md`）へ更新する。

#### A-3. ドキュメントの「現行正本」明確化と履歴アーカイブ化（1 PR）
6,174 行を全部メンテし続けるのではなく、**「AI が最初に読む現行正本（2〜3 文書）」だけを最新化し、過去設計書は履歴として封印する**。

- [ ] `docs/architecture.md` を「現行システムの正本（As-Is）」として更新する（12 種類、`hasVintageYearCategory`、`ReferencePriceInfo.estimationBasis`、現行の画面・モーダル構成、現行リポジトリ構成、標準検証コマンドの最新 6 項目）。
- [ ] `docs/requirements.md` の現行仕様と矛盾する 3 箇所のみ更新する（10種→12種、相場目安の根拠ベース推測許可、ペアリング相談の対象範囲追加＋存在しない `sake-collection-requirements-review-summary.md` 参照の整理）。
- [ ] 実装済みの 7 機能設計書（`bulk-open` 〜 `food-pairing-consult`）と旧ステップ設計書（`step1`〜`step3-4`, `wide-layout`, `category-hint-fix` 等）の冒頭ステータスを **`実装済（履歴記録・現行仕様は docs/architecture.md を参照）`** に統一する（本文の過去記述は書き直さない）。
- [ ] `docs/decisions-and-incidents.md` に PR #34〜#51 の主要判断（12 種改定、推測相場許可、ペアリング相談追加、本数調整方針など）を `DEC-006` 以降として簡潔に追記する。
- [ ] `README.md` のドキュメント一覧を「①現行正本（必読）／②運用・判断ログ／③機能設計アーカイブ（履歴）」の 3 グループに整理し、`docs/food-pairing-consult-design.md` の実運用本数表記（`160 本超`）の扱いも公開リポ方針（`AGENTS.md §6`）に沿って統一する。

#### A-4. 標準検証（`npm run verify`）の穴塞ぎと 3 重検証の一本化（1 PR）
自動チェックの信頼性を上げつつ、今後のモデル変更時の修正箇所を減らす。

- [ ] `package.json:10` の `verify` 実行順を見直し、`verify:build` 完了後に `dist/` に対する混入検査（許可外画像・JSON・秘匿情報・`VITE_GAS_`・先行アプリ識別子）が CI 上で確実に 1 回の実行で走るようにする（`scripts/verify-data.ts:544` の `dist` 除外を解除し、`verify:data` をビルド前／ビルド後チェックに分割するか、`verify:dist` ステップを末尾に置く）。
- [ ] `scripts/verify-data.ts:254-260, 445` の走査対象に `public/` を追加し、`public/sw.js` における `eslint-disable` および LLM 直呼び出しの抜け穴を塞ぐ。あわせて `verifyGasValidCategoriesAlignment`（`L659-685`）に `VALID_STATUSES` 照合も足す。
- [ ] `scripts/verify-data.ts:45-244` および `tests/setup.test.ts:110-210` で重複しているボトル・写真のフィールド検証を、`src/domain/validation.ts`（`validateBackupData` / `validateBottleRecord` / `validatePhotoRecord`）の呼び出しに一本化する（あわせて `validation.ts` の `Number.isFinite`・`!Array.isArray`・実在日時チェックの抜けも補修）。

---

### 優先度 B：次の機能追加に備えて計画的に進めるもの（4 パッケージ）

#### B-1. 共通 UI プリミティブ抽出とデッドコード・未定義 CSS 掃除（1 PR）
次にモーダルや通知を 1 つ足す前にやっておくと、今後の UI 実装量と不具合率が一気に下がる。

- [ ] `src/utils/clipboard.ts` に `copyTextToClipboard` を共通化し、4 箇所の重複と `GeminiConsultSection.tsx:58` の `alert()` を解消する。
- [ ] 共通 `<ModalShell>`（Esc キー・背景スクロール固定・z-index レイヤー定義）、`<DismissibleBanner>`（8 箇所の通知バナー）、`<ReferencePriceCard>`（4 箇所）、`formatDateTime` / `formatYen` を抽出する。
- [ ] 未使用の残骸を削除する：`src/storage/syncService.ts`（1 行シム）、`DisposedIcon`（`Icons.tsx:19-23`）、`addBottle`（`useCollection.ts:128`）、`validateImportBottleJson`（`validation.ts:463`）、未定義 Tailwind クラス群（`animate-in`, `fade-in`, `slide-in-from-bottom-6`, `stone-150`, `py-0.2`, `no-scrollbar`, `scrollbar-none`）、`DataManagementView.tsx:382` の旧「ステップ4」文言、`GeminiConsultSection.tsx:251` の英語フィールドキー直出し。

#### B-2. `BottleFormModal.tsx`（1,691行）と `App.tsx`（1,001行）の段階的分割（1〜2 PR）
もっとも AI の編集負荷・バグ混入リスクが高い 2 ファイルを解体する。

- [ ] `BottleFormModal.tsx` からバリデーション・ペイロード正規化・カテゴリ変更時の `userEditedFields` 移行・写真クローンを `src/domain/` へ抽出し、`categories.ts` に属性メタデータ（`inputType: 'number' | 'text'` 等）を持たせて `vintageYear` 特殊分岐（4 箇所）を集約する。フォーム UI 自体はセクション別サブコンポーネント（基本情報・属性・解説・価格）に分割する。
- [ ] `App.tsx` のモーダル対象をオブジェクトスナップショットから ID 参照（`selectedBottleId` 等）へ変更して最新 `bottles` から導出する。`useCollection.ts:258` の `bottles` と `App.tsx` の絞り込み・グループ化を `useMemo` 化し、重複する登録後タブ遷移（3 箇所）を関数化する。
- [ ] 起動時に不要なモーダル群（`BottleFormModal`, `FoodPairingConsultModal`, `ExplanationCorrectionModal`, `ReferencePriceEstimateModal`, `BottleCountAdjustmentModal`, `GeminiBatchImportModal` 等）を `React.lazy`＋`Suspense` でコード分割し、471.56 kB の単一 JS バンドルを縮小する。

#### B-3. Gemini 3 ステップ相談ウィザードの共通化（ドメイン＋UI・1 PR）
- [ ] `explanationCorrection.ts` と `referencePriceEstimate.ts` で重複している「Gemini JSON エンベロープ解析（`gemini_reported` エラー処理）」と「3 ステップ状態機械」を共通ドメインモジュール（例：`src/domain/geminiStepFlow.ts`）へ抽出する。
- [ ] `ExplanationCorrectionModal.tsx` と `ReferencePriceEstimateModal.tsx` の共通ウィザード枠（ステップ表示・プロンプト展開/再コピー・JSON 貼付・エラー表示）を共通コンポーネント化する。
- [ ] あわせて `geminiPrompt.ts:148-159` の手書き種類別属性一覧を `CATEGORY_ATTRIBUTE_LABELS` 等からの自動生成に寄せ、種類・属性追加時の修正箇所を減らす。

#### B-4. 写真読み込み最適化と `src/storage/db.ts`（1,538行）の分割（1〜2 PR）
コレクション本数・写真枚数が今後さらに増えた際のスマホ OOM・動作遅延を予防する。

- [ ] `useCollection.ts:113` の全写真フルロード（`getAllPhotos(false)`）を見直し、一覧表示では代表写真のみ保持・詳細/編集画面では対象ボトルの写真のみ取得する構造へ移行する（`AGENTS.md §6` の設計要件を充足）。
- [ ] `src/storage/db.ts` を責務単位（例：`dbConnection.ts`, `bottleStore.ts`, `photoStore.ts`, `backupStorage.ts`, `syncStorage.ts`）に分割し、内部で重複している `pendingDeletedPhotos` 追記や写真クローン処理を共通化する。

---

### やらなくてよいこと・今回は見送る項目（7 項目）

洗い出した中には「正論だが、個人専用アプリ＋AI 開発の文脈ではコストに見合わない」ものも含まれる。以下は明示的にスコープ外とする。

| 見送り項目 | 見送る理由 |
| :--- | :--- |
| **1. `gas/Code.gs` の TypeScript 化・バンドル基盤導入** | すでに `node:vm` ハーネス（`tests/gasBackend.test.ts`, `tests/syncService.test.ts`）で本番コードそのまま 50 件超のテストが通っている。GAS 用ビルド基盤を増やすとデプロイ・AI 保守の複雑度が跳ね上がる。局所修正（A-1）と必要に応じた `.gs` 向け軽量 lint 追加だけで十分。 |
| **2. 状態管理・フォーム・バリデーション系外部ライブラリ導入**（Zustand / React Hook Form / Zod 等） | ランタイム依存 3 パッケージの軽量構成は本リポジトリの強み。`useReducer` と既存純粋関数で十分に整理でき、依存増はバンドル肥大とアップデート負債を招くだけ。 |
| **3. 既存テストの日本語文面一致アサーションの全面書き直し** | 200 箇所以上を一括で書き直すと工数が大きい割に直近の不具合解消には直結しない。A-2 で方針を定めた上で、「今後プロンプト等を変更して落ちた箇所から順次、構造・不変条件検証へ置き換える」漸進方針が最も高 ROI。 |
| **4. 過去 10 本の機能設計書の本文メンテナンス** | 6,174 行の過去文書を最新仕様へ逐一追従させること自体が AI コストの温床。A-3 のとおり「現行正本は `architecture.md`」と定め、過去設計書はヘッダに履歴バナーを貼るだけでよい。 |
| **5. IndexedDB 未使用インデックス削除のための `DB_VERSION` 昇格** | 数百本規模では未使用インデックス 4 本の実害はなく、わざわざマイグレーションリスクを取る必要がない。将来本当にスキーマ変更が必要になった際にまとめて整理すればよい。 |
| **6. 全面的な WCAG アクセシビリティ対応・全 `window.confirm` の置き換え** | 本人専用アプリのため、`<ModalShell>` の Esc 対応や主要フォームの `<label htmlFor>` 付与など日常の使い勝手を上げる範囲に留め、過剰な ARIA 設計や確認ダイアログの全面作り直しは追わない。 |
| **7. マルチタブ同時同期ロック（Web Locks API）や `@cloudflare/workers-types` 導入** | 手動同期＋本人単一端末利用が前提のため発生確率が極めて低い。実運用で困らない限り不要。 |

---

### 推奨実行順（ロードマップ案）

1. **Step 1（土台の正常化 — 最優先）**: `A-2（AGENTS.md 現行化）` ＋ `A-3（ドキュメント正本化・アーカイブ明示）`
   - 先にルールと正本を整えることで、以降すべての修正・リファクタ PR の AI コスト（設計書作成・レビュー往復・コンテキスト読込）を即座に削減できる。
2. **Step 2（品質・安全網の補修 — 最優先）**: `A-1（実害バグ 5 系統＋SW/検証不整合の修正）` → `A-4（verify の dist/・public/ 穴塞ぎ＋検証一本化）`
   - 実害バグを先に潰し、その後の構造リファクタを安全に行える検証網を完成させる。
3. **Step 3（UI・ドメインの重複解消 — 次期機能追加の前後に順次）**: `B-1（共通 UI プリミティブ＋デッドコード削除）` → `B-2（BottleFormModal / App 分割＋lazy load）` → `B-3（Gemini 3ステップ共通化）` → `B-4（写真読み込み最適化＋db.ts 分割）`
   - すべて一度にやる必要はない。たとえば次に新しい Gemini 相談機能を作る直前に `B-3` を、フォーム改修の直前に `B-2` を差し込む「機会主義的リファクタリング」でも十分効果が出る。

# 全体監査 優先度 B パッケージ（B-1〜B-4）リファクタリング設計書

- **作成日**: 2026-12-02（統合改訂版）
- **ステータス**: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）
- **対象ベースライン**: `main`（`2a37823`、A-1〜A-4 および PR #56 反映済み）
  - 標準検証ベースライン: `npm run verify` exit 0（6 ステップ: `verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）
- **参照元監査レポート**: [docs/codebase-audit-2026-11-29.md](codebase-audit-2026-11-29.md)（第 4 部・優先度 B）
- **現行仕様の正本**: [docs/architecture.md](../architecture.md) / [AGENTS.md](../../AGENTS.md)

> [!NOTE]
> 本設計の全 6 PR（PR #57〜#62）は実装・マージ済みです。各節のチェックリストは導入設計当時の計画記録であり、現行仕様の正本は [docs/architecture.md](../architecture.md) を参照してください。

---

## 0. 設計の前提・不変条件・スコープ外

本設計は、全体監査で「優先度 B」に分類された 4 パッケージ（B-1〜B-4）の構造リファクタリングを対象とする。各パッケージの目的を達成する**最も単純な構成**を採り、将来の拡張のためだけの過剰な抽象化や効果を説明できない分割は入れない。

### 0.1 絶対に維持すべき不変条件（変更禁止）

1. **データ形式・スキーマ**: `BottleRecord` / `PhotoRecord` / `BackupData` / `PhotoSyncMeta` / `MetaRecord` の型構造と JSON 表現、`SAKE_CATEGORIES`（固定 12 種・順序）、`BOTTLE_STATUSES`（4 状態）、`userEditedFields` のキー規約。
2. **保存先・IndexedDB スキーマと保存の意味論**:
   - `DB_NAME = 'sake-collection-db'`, `DB_VERSION = 1`、`bottles` / `photos` / `meta` の 3 ストアと既存インデックス（`DB_VERSION` は昇格させない）。
   - 単一トランザクションによる原子性、失敗時のロールバック（`tx.abort()`）。
   - ボトル論理削除時の紐づく写真の即時物理削除＋Drive 同期済み写真の `pendingDeletedPhotos` 退避。
   - バックアップ書き出しの省メモリカーソル走査＋自己検証、バックアップ復元時の `updatedAt` 昇格と復元後クロックスキュー補正。
3. **同期プロトコル・GAS・認証境界**: `gas/Code.gs`・`functions/api/sync-config.ts`・`src/services/syncService.ts`・4 フェーズ同期プロトコル（`ping` / `sync_metadata` / `upload_photo` / `download_photos`）は変更しない。
4. **外部から見た振る舞い**: 画面構成、操作フロー、タップ領域（`min-h-touch` / 44px 以上）、日本語 UI、購入価格と相場目安の完全分離、Gemini 相談プロンプトの正確性ルール・背景写り込み注意・外部 LLM API 直接呼び出し禁止、PWA オフライン起動。
   - A-1 で修正済みの初期化保護（`BottleFormModal` の `activeInitKey`＋ref による編集中リセット防止、`ReferencePriceEstimateModal` の `latestTargetRef` による `isOpen` トリガ初期化）を壊さない。
5. **依存構成と品質検証ゲート**:
   - 新規の外部ライブラリは導入しない（ランタイム依存は `react`・`react-dom`・`idb` の 3 パッケージを維持）。
   - 各 PR 単位で `npm run verify`（6 ステップ）が exit 0 であること。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 明示的 `any` はゼロを維持する。
   - 恒常テストはロジック（ドメイン・ユーティリティ・ストレージ）のみを対象とし、UI ソース文字列テストは追加しない。プロンプト・警告文テストでも日本語文面の完全一致アサーションは増やさず、構造・不変条件・エラーコードを検証する。

### 0.2 スコープ外（明示的除外）

- 監査レポートの優先度 A（A-1〜A-4、実施済み）および「やらなくてよいこと」7 項目（`gas/Code.gs` の TS 化、状態管理/フォーム系ライブラリ導入、既存文面テストの一括書き直し、過去設計書の本文メンテ、未使用 IDB インデックス削除のための `DB_VERSION` 昇格、全面 WCAG 対応・全 `window.confirm` 置換、Web Locks API / `@cloudflare/workers-types` 導入）。
- **B-2b での `React.lazy` によるコード分割**: 本アプリは `vite.config.ts`（`sakePwaPrecachePlugin`）で全チャンクを SW プリキャッシュする個人専用 PWA であり、チャンク分割による実益が小さい割に `<Suspense>` フォールバック等の複雑さが増えるため実施しない。
- **`ReuseBottlePickerModal.tsx` の検索条件変更**: 現行は銘柄名・購入場所・感想メモを対象としており、`filterBottles` とは検索仕様が異なる。変更すると外部から見た検索結果が変わるためスコープ外とする。
- **`src/services/syncService.ts` の Phase 1（`getAllPhotos()`）変更**: 手動同期実行時のみの処理であり、同期ロジックへの無用な変更リスクを避けるため B-4 の対象外とする。

### 0.3 監査時点（PR #51）から現行（PR #56）までの差分裏取り

`HEAD`（`2a37823`）時点で A-1〜A-4 および PR #56 がマージ済みのため、以下の現行実態を基準とする：

| 対象ファイル | 監査時点（PR #51） | 現行実態（PR #56） | 本設計への反映 |
| :--- | :--- | :--- | :--- |
| `src/components/BottleFormModal.tsx` | 1,691 行（初期化バグあり） | **1,701 行**（`activeInitKey`＋ref 保護済み） | B-2a で `activeInitKey` 初期化条件を維持 |
| `src/components/ReferencePriceEstimateModal.tsx` | 619 行（`target` 参照リセット） | **622 行**（`latestTargetRef` 導入済み） | B-3 で `isOpen` トリガ初期化を維持 |
| `src/storage/useCollection.ts` | 279 行（毎回 `isLoading=true`） | **302 行**（`isLoading` / `isRefreshing` 分離済み） | B-1 で `addBottle` 削除、B-2b で `bottles` メモ化、B-4b で代表写真限定ロード |
| `src/storage/db.ts` | 1,538 行（`deletePhoto` 残存） | **1,531 行**（`deletePhoto` 削除・`tx.abort()` 等修正済み） | B-1 で未使用 `hardDeleteBottle` / `clearPendingDeletedPhotos` を整理、B-4a で 5 モジュール分割 |
| `src/domain/validation.ts` | 482 行（`validateImportBottleJson` `L463`） | **547 行**（`validateImportBottleJson` `L537-547`） | B-1 で関数と対応テストブロックを削除 |
| `src/components/BottleCard.tsx` | 164 行 | **172 行**（PR #56 で相場目安 1 行サマリー追加） | B-1 で `formatYen` のみ共有（`ReferencePriceDisplay` には混ぜない） |

---

## 1. PR の切り方・実施順序・依存関係

B-1〜B-4 は **全 6 PR** に分割して段階的に進める。肥大化したファイル群（`BottleFormModal.tsx` 1,701 行・`App.tsx` 1,002 行・`db.ts` 1,531 行）を 1 PR にまとめるとレビューと回帰切り分けが破綻するため、B-2 と B-4 は責務境界で 2 PR ずつに切る。

```mermaid
flowchart LR
  B1["PR 1: B-1\n共通 UI プリミティブ +\nデッドコード・CSS 掃除"]
  B2a["PR 2: B-2a\nBottleFormModal 分割 +\nフォームドメイン抽出"]
  B2b["PR 3: B-2b\nApp.tsx 整理・ID 参照化 +\nメモ化・フック分離"]
  B3["PR 4: B-3\nGemini 3 ステップ共通化 +\n属性一覧自動生成"]
  B4a["PR 5: B-4a\nsrc/storage/db.ts 分割 +\nTX ヘルパー共通化"]
  B4b["PR 6: B-4b\n写真読み込み最適化\n（代表写真 + オンデマンド）"]

  B1 --> B2a
  B1 --> B2b
  B2a --> B2b
  B1 --> B3
  B2a --> B3
  B1 -. "未使用 export\n事前整理" .-> B4a
  B2a --> B4b
  B2b --> B4b
  B4a --> B4b
```

| 順序 | PR | 対象パッケージ | 主な変更範囲 | 依存関係 | 推奨ゲート（AGENTS.md §4） |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | **PR 1** | **B-1** | `src/utils/` 新設、UI プリミティブ 3 個、11 モーダル適用、デッドコード・未定義 CSS 掃除 | なし | **中**（データ・保存・同期不変） |
| 2 | **PR 2** | **B-2a** | `src/domain/categories.ts` 拡張、`src/domain/bottleForm.ts` 新設、`BottleFormModal.tsx`＋4 セクション分割 | B-1（`ModalShell`, `DismissibleBanner`） | **中** |
| 3 | **PR 3** | **B-2b** | `useCollection.ts` メモ化、`App.tsx` ID 参照化・`useMemo`・フック/バナー分離、`sortAndGroup.ts` / `bottleCountAdjustment.ts` 抽出 | B-1, B-2a（`App.tsx`↔`BottleFormModal` 接点の競合回避） | **中** |
| 4 | **PR 4** | **B-3** | `src/domain/geminiStepFlow.ts`、`GeminiWizardModal.tsx`、両ウィザード置換、`geminiPrompt.ts` 属性自動生成 | B-1（`clipboard`, `ModalShell`, `ReferencePriceDisplay`）, B-2a（`CATEGORY_ATTRIBUTE_DEFS`） | **中** |
| 5 | **PR 5** | **B-4a** | `src/storage/` を 5 モジュールへ分割＋`db.ts` 互換バレル＋TX 共通ヘルパー＋`getPhotosByIds`/`countPhotos` 追加 | 実質独立（B-1 で未使用 export を整理済みなら衝突ゼロ） | **重**（同期・バックアップ・IDB トランザクション移動を含むため安全側で 2 者レビュー推奨） |
| 6 | **PR 6** | **B-4b** | `useCollection.ts` 代表写真限定ロード＋差分キャッシュ、`useBottlePhotos`、詳細/編集/流用/データ管理の更新 | B-4a（必須）, B-2a, B-2b（`App.tsx`/`BottleFormModal` 構成確定後で手戻り防止） | **中**（同期・復元ファイルは完全非接触＋写真整合の回帰テスト必須） |

### 分割理由と運用の要点

- **B-2 を 2 PR に分ける理由**: `BottleFormModal` の解体（B-2a）と `App.tsx` の状態整理（B-2b）は接点が `BottleFormModalProps` のみで責務が独立しており、分けることでレビューとデグレ切り分けが容易になる。
- **B-4 を 2 PR に分ける理由**: 先に B-4a で `db.ts` を同期・バックアップ・ボトル・写真へ物理分離し既存テスト無修正通過を確認した上で B-4b を進めることで、**「B-4b が同期・復元ファイル（`syncStorage.ts` / `backupStorage.ts` / `syncService.ts`）に一切触れていないこと」を git diff 上ゼロ差分で保証**できる。
- **機会主義的実行も可能**: B-1 を最初に通しておけば、`B-2a → B-2b`、`B-3`（B-2a 後）、`B-4a → B-4b` は機能追加の前後で独立したタイミングに差し込める。

---

## 2. B-1: 共通 UI プリミティブ抽出とデッドコード・未定義 CSS 掃除（PR 1）

### 2.1 対象範囲

1. **クリップボード・フォーマット共通化（`src/utils/`）**
   - `copyTextToClipboard` の 4 箇所重複解消（`ExplanationCorrectionModal`, `ReferencePriceEstimateModal`, `FoodPairingConsultModal`, `GeminiConsultSection`）と、`GeminiConsultSection.tsx:58` の `alert()`・フォールバック不備の解消（失敗時はインライン警告表示へ統一）。
   - `formatDateTime`（`DataManagementView`, `SyncSection` の 2 箇所重複＋無効日付 `Number.isNaN(d.getTime())` ガード補修）と `formatYen`（`BottleCard`, `BottleDetailModal`, `ReferencePriceEstimateModal`, `GeminiBatchImportModal` の `'ja-JP'` ロケール統一）。
   - `DESCRIPTION_SECTION_DEFS`（4 部解説見出し定義：3 画面の重複ラベルを共有）および `formatBottleFieldLabel(fieldKey, category?)` の抽出により、`GeminiConsultSection.tsx:251` で英語キー（`description.summary` 等）が直出しされている問題を日本語ラベルへ変換する。`BottleFormModal` から現在の `category` を `GeminiConsultSection` へ渡すことで、種類により意味が異なる属性キー（例: `brewery`＝日本酒/焼酎は「蔵元」・ビールは「醸造所」、`ingredients`＝焼酎は「原材料」・ウォッカは「原料」）も正確に日本語化する（ドメイン返り値の `skippedFields` 自体は英語キーのまま維持し既存テスト互換を保つ）。
2. **共通 UI プリミティブ 3 個の抽出（既存 `Badge.tsx` / `Icons.tsx` と同じ `src/components/` 直下に配置）**
   - `ModalShell`: 全 11 モーダル／シート（`BottleFormModal`, `BottleDetailModal`, `GroupDetailSheet`, `BulkOpenConfirmModal`, `ReuseBottlePickerModal`, `GeminiBatchImportModal`, `FoodPairingConsultModal`, `ExplanationCorrectionModal`, `ReferencePriceEstimateModal`, `BottleCountAdjustmentModal`, `DataManagementView` の復元確認ダイアログ）の外殻統一。
   - `DismissibleBanner`: 閉じるボタン付き通知バナー 8 箇所（`App`×2, `BottleDetailModal`×3, `BottleFormModal`×2, `GroupDetailSheet`×1）および `DataManagementView` のステータスバナーの統一。
   - `ReferencePriceDisplay`: 相場目安表示 4 箇所（`BottleDetailModal`, `ReferencePriceEstimateModal` 前後 2 箇所, `GeminiBatchImportModal`）の `estimationBasis === 'inferred'` 分岐・バッジ・根拠メモ表示の統一。※`BottleCard.tsx`（PR #56）の一覧 1 行サマリーは構造が異なるため混ぜず、`formatYen` のみ共有する。
3. **デッドコード・未定義 CSS・残骸文言の掃除**
   - 削除対象（リポジトリ全体で本番・テスト参照 0 件を確認済み、実装時にも `grep` で再確認）:
     - `src/storage/syncService.ts`（1 行 re-export シム）
     - `src/components/Icons.tsx` の `DisposedIcon`
     - `src/storage/useCollection.ts` の `addBottle`（および不要になる `createNewBottle` / `CreateBottleInput` の import）
     - `src/domain/validation.ts` の `validateImportBottleJson`（`tests/validation.test.ts` の対応ブロックも削除）
     - `src/storage/db.ts` の `hardDeleteBottle` および `clearPendingDeletedPhotos`
   - 未定義 Tailwind クラスの整理:
     - `tailwindcss-animate` 未導入で無効果の `animate-in`, `fade-in`, `slide-in-from-bottom-6`（およびそれのみと組になった `duration-200`）を全該当ファイルから削除。
     - `SearchBar.tsx:44` の `hover:bg-stone-150` → `hover:bg-stone-200/70`。
     - `Navigation.tsx:84` の `py-0.2` → `py-0.5`。
     - `src/index.css` に `@layer utilities` で `.no-scrollbar` を定義し、`SearchBar.tsx:121`（`no-scrollbar`）と `ReuseBottlePickerModal.tsx:119`（`scrollbar-none`）を `.no-scrollbar` に統一。
   - 開発段階ラベルの整理:
     - `DataManagementView.tsx:383` の `ステップ4: クラウド同期・Access 保護対応版。` → `クラウド同期（Google Drive / Sheets）・Access 保護に対応しています。`

### 2.2 分割・抽出後のファイル構成と具体的利点

```text
src/
├── index.css                             # [更新] .no-scrollbar ユーティリティ定義を追加
├── utils/                                # [新設] ブラウザ・表示フォーマット系ユーティリティ
│   ├── clipboard.ts                      # [新設] copyTextToClipboard(text): Promise<boolean>
│   └── format.ts                         # [新設] formatDateTime, formatYen, formatBottleFieldLabel, DESCRIPTION_SECTION_DEFS
├── components/
│   ├── ModalShell.tsx                    # [新設] 共通モーダル/シート殻（Esc・スクロール固定・zLayer 管理）
│   ├── DismissibleBanner.tsx             # [新設] 閉じるボタン付き通知バナー
│   ├── ReferencePriceDisplay.tsx         # [新設] 相場目安表示（card / compact バリアント）
│   ├── Icons.tsx                         # [更新] DisposedIcon 削除
│   └── ...（既存 11 モーダル・DataManagementView・SyncSection・GeminiConsultSection・SearchBar・Navigation・BottleCard を更新）
├── domain/validation.ts                  # [更新] validateImportBottleJson 削除
└── storage/
    ├── db.ts                             # [更新] hardDeleteBottle, clearPendingDeletedPhotos 削除
    ├── useCollection.ts                  # [更新] addBottle 削除
    └── syncService.ts                    # [削除] 未使用 1 行シム
```

#### 分割・抽出ごとの具体的利点と最小インターフェース設計

| 新設・変更対象 | 最小インターフェース / 設計要点 | 具体的な利点 |
| :--- | :--- | :--- |
| `src/utils/clipboard.ts` | `copyTextToClipboard(text: string): Promise<boolean>`（Clipboard API → 失敗時 `textarea` + `execCommand('copy')` フォールバック、例外を投げない） | 4 箇所の重複を 1 箇所へ集約。`GeminiConsultSection` のフォールバック欠落と `alert()` を同時に解消。 |
| `src/utils/format.ts` | `formatDateTime(iso: string): string`、`formatYen(amount: number): string`、`DESCRIPTION_SECTION_DEFS`、`formatBottleFieldLabel(key: string, category?: SakeCategory): string` | 2 箇所の日時整形・複数箇所の金額表記・3 画面の 4 部解説見出しを統一。手編集保護メッセージからの英語キー直出しを種類別ラベル付きで防止。 |
| `src/components/ModalShell.tsx` | Props: `isOpen`, `onClose`, `ariaLabel` / `ariaLabelledBy`, `zLayer?: 'base' \| 'nested'`（`z-50` / `z-[60]`）, `variant?: 'dialog' \| 'sheet'`, `panelClassName`, `closeDisabled?: boolean`（既定 `false`）。モジュール内スタック（`symbol[]` 約 15 行）で**最前面モーダルのみ Esc で閉じ、全閉時のみ `document.body.style.overflow` を復帰**。※背景クリック閉じは誤タップによる編集中データ喪失防止と既存操作性維持のため実装しない。 | 11 箇所の手書き `fixed inset-0` を一掃。ネストモーダル開閉時の Esc 誤爆と背面スクロール復帰漏れを防ぎ、`ReuseBottlePickerModal` / `GeminiBatchImportModal` も `zLayer="nested"` で重なり順を明示化できる。 |
| `src/components/DismissibleBanner.tsx` | Props: `message`, `onDismiss?`, `dismissAriaLabel?`, `tone?: 'success' \| 'error'`（既定 `'success'`）, `className?` | 8+1 箇所の通知バナーの見た目・44px タップ領域・`aria-label` を一元化。 |
| `src/components/ReferencePriceDisplay.tsx` | Props: `referencePrice: ReferencePriceInfo \| null`, `variant?: 'card' \| 'compact'`, `tone?: 'amber' \| 'stone'`, `emptyText?: string`（ヘッダや操作ボタンは呼び出し側に残し、価格・根拠バッジ・取得日・推測根拠ボックスの表示ロジックのみを担当） | 4 箇所の `estimationBasis === 'inferred'` 分岐と文言を 1 箇所へ集約し、Props 肥大化も避ける。 |

> [!NOTE]
> `DateQuickSelect`（日付ショートカット）は利用箇所が少なく表示差があるため、過剰抽象化を避けて B-1 には含めない。また、英語 `parseFailure.errorCode` バッジの整理は B-3 の共通失敗カード抽出時にまとめて行い二重変更を避ける。

### 2.3 振る舞い担保・テスト方針

- **既存テストの扱い**: `tests/validation.test.ts` の `validateImportBottleJson` テストブロックのみ削除（他 21 ファイル・全ロジックテストは無変更で全通過）。
- **追加する回帰テスト**:
  - `tests/format.test.ts`（新設）: `formatDateTime`（正常 ISO・不正文字列で `NaN` が出ないこと）、`formatYen`（0・3 桁・4 桁以上）、`formatBottleFieldLabel`（全基本項目・全 12 種類の全 `categoryAttributes.*`・`description.*`・`sources`・`referencePrice` の日本語変換、特に `brewery` が日本酒=「蔵元」・ビール=「醸造所」、`ingredients` が焼酎=「原材料」・ウォッカ=「原料」になること、未知キーのフォールバック）。
  - `tests/clipboard.test.ts`（新設）: `navigator.clipboard.writeText` 成功経路、拒否時の `execCommand('copy')` フォールバック経路、両方利用不可時に例外を投げず `false` を返すこと。
- **手動確認ポイント**: ネストモーダル（詳細→説明修正、フォーム→相場再推定）表示中に Esc を 1 回押すと上のモーダルのみ閉じて背面スクロール固定が維持され、もう 1 回で下のモーダルも閉じてスクロールが復帰すること。送信中（`closeDisabled`）に Esc で閉じないこと。

### 2.4 B-1 完了条件

- [ ] `src/utils/clipboard.ts`・`src/utils/format.ts`・`ModalShell`・`DismissibleBanner`・`ReferencePriceDisplay` が導入され、対象箇所がすべて置換されている。
- [ ] `GeminiConsultSection` から `alert()` と英語フィールドキー直出しが消え、`currentCategory` に応じた日本語ラベルが表示される。
- [ ] 列挙したデッドコード 6 点（`src/storage/syncService.ts`, `DisposedIcon`, `addBottle`, `validateImportBottleJson`, `hardDeleteBottle`, `clearPendingDeletedPhotos`）および未定義 Tailwind クラス・旧「ステップ4」文言がすべて解消されている。
- [ ] `tests/format.test.ts`・`tests/clipboard.test.ts` が追加され、`npm run verify`（6 ステップ）が exit 0。

---

## 3. B-2: `BottleFormModal.tsx` と `App.tsx` の段階的分割（PR 2・PR 3）

### 3.1 PR 2（B-2a）: `BottleFormModal.tsx` のドメイン抽出とセクション分割

#### 対象範囲

1. **`src/domain/categories.ts` の属性メタデータ化**:
   - `CategoryAttributeFieldDef`（`key`, `label`, `inputType: 'text' | 'number'`, `promptHint?: string`）を導入し、`CATEGORY_ATTRIBUTE_DEFS` を単一正本とする。
   - 既存の `CATEGORY_ATTRIBUTE_LABELS` は `CATEGORY_ATTRIBUTE_DEFS` から自動導出し、既存 import・テスト互換を 100% 維持する。
   - `sanitizeCategoryAttributes(category, rawAttributes)` および `migrateUserEditedFieldsOnCategoryChange(prevCategory, nextCategory, prevFields, nextAttributes)` を追加し、`BottleFormModal.tsx` 内の `key === 'vintageYear'` 特殊分岐 4 箇所とカテゴリ変更時の `userEditedFields` 移行（ワイン→スパークリング時の `wineType` → `sparklingType` 保護引き継ぎ含む）を集約する。
2. **`src/domain/bottleForm.ts` の新設（フォーム状態・検証・変換の純粋ドメイン化）**:
   - `BottleFormValues` 型を定義し、`BottleFormModal.tsx` の 28 個の入力フィールド `useState` を単一の `useState<BottleFormValues>` へ統合する（`useReducer` の Action/switch ボイラープレートや外部フォームライブラリは導入しない）。
   - 純粋関数を抽出:
     - `createInitialBottleFormValues(bottle?: BottleRecord | null): BottleFormValues`
     - `changeFormCategory(values, userEditedFields, nextCategory)`（属性移行＋`userEditedFields` 移行を一括適用）
     - `applyGeminiPayloadToFormValues(values, userEditedFields, payload)`（`mergeGeminiPayloadIntoBottle` 連携）
     - `applyReuseDraftToFormValues(sourceBottle, options)`（`createReuseDraftFromBottle` 連携）＋ `clonePhotosForBottle(sourcePhotos, photosToClone, targetBottleId, nowIso)`
     - `applyExplanationCorrectionToFormValues(values, userEditedFields, proposal)` / `applyReferencePriceToFormValues(values, userEditedFields, proposal)`（子モーダル確定時の反映と `userEditedFields` 追加を純粋関数化）
     - `buildExplanationCorrectionTargetFromForm(values)` / `buildReferencePriceEstimateTargetFromForm(values)`
     - `validateSourceUrlInput(rawUrl): { valid: true; url: string } | { valid: false; error: string }`（`validation.ts` の `isValidHttpUrl` を使用し、`BottleFormModal.tsx:646` の簡易 `startsWith` チェックを正本検証へ統一）
     - `validateAndBuildBottleSubmission(values, context): { ok: true; payload: CreateBottleInput | BottleRecord } | { ok: false; error: string }`（必須名・実在日付・数値範囲・状態別日付クリア・属性サニタイズ・解説/相場構築・DTO 生成を一元化）
3. **`BottleFormModal.tsx` の UI セクション分割**:
   - フォーム入力部を視覚的カード単位の 4 サブコンポーネントへ分割し、`BottleFormModal.tsx` 本体は状態管理・重複警告・写真/Gemini セクション・送信・子モーダル接続に専念させる（1,701 行 → 約 320 行）。
   - **重要不変条件**: `activeInitKey = isOpen ? (initialBottle?.id ?? '__create__') : null` と `latestInitialBottleRef` / `latestPhotosRef` による初期化条件（親参照変化で入力中フォームがリセットされないこと）をそのまま維持する。

#### 分割後のファイル構成と具体的利点

```text
src/
├── domain/
│   ├── categories.ts                         # [更新] CATEGORY_ATTRIBUTE_DEFS, sanitizeCategoryAttributes, migrateUserEditedFieldsOnCategoryChange
│   └── bottleForm.ts                         # [新設] BottleFormValues と検証・変換・流用・子モーダル反映の純粋関数群
└── components/
    ├── BottleFormModal.tsx                   # [縮小] 1,701 行 → 約 320 行（useState 40 個 → 約 10 個）
    └── bottle-form/                          # [新設] BottleFormModal 専用セクション群
        ├── BasicInfoSection.tsx              # 基本スペック（銘柄名・種類・状態・容量・度数）＋状態連動日付
        ├── CategoryAttributesSection.tsx     # CATEGORY_ATTRIBUTE_DEFS 駆動の種類別追加属性
        ├── DescriptionSourcesSection.tsx     # 4 部構成解説（DESCRIPTION_SECTION_DEFS 参照）＋出典 URL＋説明修正導線
        └── PricingAndNoteSection.tsx         # 相場目安＋購入情報＋感想メモ・また買いたい・登録本数
```

| 分割・抽出対象 | 具体的な利点 |
| :--- | :--- |
| `CATEGORY_ATTRIBUTE_DEFS`（`categories.ts`） | `BottleFormModal` 内の `key === 'vintageYear'` 分岐 4 箇所を解消。さらに B-3 の `geminiPrompt.ts` 属性一覧自動生成の単一正本としてそのまま再利用できる。 |
| `src/domain/bottleForm.ts` | フォーム検証・状態別日付クリア・DTO 構築・カテゴリ変更移行・子モーダル反映・写真クローンを React から切り離して Vitest で直接テスト可能にする。`BottleFormModal.tsx` の `useState` を 40 個→約 10 個、`as` キャスト（14 箇所）を境界へ集約できる。 |
| `src/components/bottle-form/` 4 ファイル | 1 ファイルあたり 100〜220 行に収まり、フォームの一部改修時に 1,700 行全体を読まずに局所編集できる。 |

---

### 3.2 PR 3（B-2b）: `App.tsx` の整理（ID 参照化・`useMemo`・凝集状態の分離）

※§0.2 のとおり、`React.lazy` によるコード分割は行わず、状態管理の健全化・再計算抑制・責務分離に絞る。

#### 対象範囲

1. **`useCollection.ts` のメモ化**:
   - `bottles = useMemo(() => allBottles.filter((b) => !b.deleted), [allBottles])` に変更し、無関係な再描画での配列再生成を止める。
2. **`App.tsx` のモーダル対象を ID / キー参照へ統一**:
   - 保持している 5 個のオブジェクトスナップショット state を ID / キー参照へ置換し、最新の `bottles` から `useMemo` で導出する：
     - `selectedGroupForSheet` → `selectedGroupKeyForSheet: string | null`
     - `selectedBottleForDetail` → `selectedBottleIdForDetail: string | null`
     - `bottleForExplanationCorrection` → `explanationCorrectionBottleId: string | null`
     - `bottleForReferencePriceEstimate` → `referencePriceEstimateBottleId: string | null`
     - `editingBottle` → `editingBottleId: string | null`
   - これにより、詳細画面の「また買いたい」・状態変更・説明修正・相場再推定・編集保存後の手動 `setSelectedBottleForDetail(updated)` 同期（5 箇所）を廃止し、他経路（同期・本数調整）で更新されても詳細画面が常に最新値へ自動追従する。
   - **境界条件の担保**: 本数調整で詳細表示中ボトルが論理削除された場合は `bottlesById.get(id)` が `undefined` となり自動で閉じる。`finished`/`disposed` へ移った場合は従来どおり明示的に `setSelectedBottleIdForDetail(null)` を実行して画面遷移を維持する。
3. **検索・グループ化・相談ターゲットの `useMemo` 化とドメイン／ローカル状態分離**:
   - `inventoryBottles` / `finishedBottles` / `disposedBottles` / 各種 `filtered*` / `inventoryGroups` / `effectiveSelectedBottleIds` / `selectedBottlesForPreview` / 相談ターゲットを `useMemo` 化。
   - 登録後のタブ遷移ロジック（`App.tsx:474-500, 516-525` の 3 箇所重複）を単一ヘルパー `navigateAfterRegister(bottle)` へ統一。
   - 本数調整後の `GroupDetailSheet` 継続表示判定（`App.tsx:311-371`）を純粋関数 `resolvePostCountAdjustmentView(...)` として `src/domain/bottleCountAdjustment.ts` へ抽出。
   - `BottleHistoryList.tsx:24-34` の履歴ソートを `src/domain/sortAndGroup.ts` の `sortHistoryBottles(bottles, type)` へ移設（一覧の並び順ロジックをドメイン層へ一元化）。
   - `App.tsx` 内で他状態と独立して凝集している 2 塊を分離：
     - `src/components/EmptyCollectionBanner.tsx`（空端末時のクラウド復元 3 state + UI、約 95 行）
     - `src/hooks/useBulkOpenSelection.ts`（まとめて開封選択モードの 5 state + 6 ハンドラ、約 110 行）

#### 分割後のファイル構成と具体的利点

```text
src/
├── App.tsx                                   # [縮小] 1,002 行 → 約 480 行（useState 27 個 → 約 11 個）
├── hooks/
│   └── useBulkOpenSelection.ts               # [新設] まとめて開封選択モードの状態とハンドラ
├── components/
│   ├── EmptyCollectionBanner.tsx             # [新設] 空端末時の初期案内＋クラウド復元
│   └── BottleHistoryList.tsx                 # [更新] ソートを sortHistoryBottles に委譲
├── domain/
│   ├── sortAndGroup.ts                       # [更新] sortHistoryBottles 追加
│   └── bottleCountAdjustment.ts              # [更新] resolvePostCountAdjustmentView 追加
└── storage/useCollection.ts                  # [更新] bottles の useMemo 化
```

| 分割・抽出対象 | 具体的な利点 |
| :--- | :--- |
| ID 参照化＋`useMemo` | 古いオブジェクトスナップショット乖離バグと手動同期コードを根絶し、毎レンダーの全件フィルタ・グループ化再計算を止める。 |
| `useBulkOpenSelection.ts`・`EmptyCollectionBanner.tsx` | 互いに独立した 2 つの状態機械（選択モード 5 state・空端末復元 3 state）を切り離し、`App.tsx` の `useState` を 27 個→約 11 個へ削減する。 |
| `sortHistoryBottles`・`resolvePostCountAdjustmentView` | UI に漏出していた並び順と調整後画面判定を純粋ドメイン関数へ移し、恒常テストで担保する。 |

### 3.3 振る舞い担保・テスト方針（B-2a / B-2b）

- **既存テストの扱い**: 全既存テストは無変更で全通過すること。
- **追加する回帰テスト**:
  - **PR 2（B-2a）**: `tests/bottleForm.test.ts`（新設）
    - `CATEGORY_ATTRIBUTE_DEFS` と `CATEGORY_ATTRIBUTE_LABELS` の 12 種類全一致・数値型属性判定（`vintageYear`）。
    - `sanitizeCategoryAttributes`（許可外キー除去・数値変換・空値除外）。
    - `changeFormCategory` / `migrateUserEditedFieldsOnCategoryChange`（ワイン→スパークリング時の `wineType` → `sparklingType` 値および `userEditedFields` 引き継ぎ、無効属性キー除去、`category` 付与）。
    - `applyGeminiPayloadToFormValues`（手編集保護と未編集反映）、`applyReuseDraftToFormValues`＋`clonePhotosForBottle`（購入情報・メモ・`userEditedFields` リセット、状態 `'unopened'`、`copyPhotos` 時の新 UUID・`driveFileId: null`）。
    - `applyExplanationCorrectionToFormValues` / `applyReferencePriceToFormValues`（対象フィールド更新と追加される `userEditedFields` キー不変）。
    - `validateAndBuildBottleSubmission`（銘柄名必須、不正カレンダー日付拒否、状態別日付クリア、範囲外数値拒否、購入価格と相場目安の独立構築、`estimationBasis` の価格空時クリア）。
    - `validateSourceUrlInput`（`"https://"` や空白含み URL を拒否）。
  - **PR 3（B-2b）**:
    - `tests/sortAndGroup.test.ts` に `sortHistoryBottles`（飲み切り日/手放した日降順、未設定時 `updatedAt` フォールバック、入力非破壊）を追加。
    - `tests/bottleCountAdjustment.test.ts` に `resolvePostCountAdjustmentView`（調整後シート継続／閉じる／詳細ボトル削除・履歴移動時の通知遷移先）を追加。

### 3.4 B-2 完了条件

- **PR 2（B-2a）**:
  - [ ] `BottleFormModal.tsx` に `key === 'vintageYear'` の直接分岐および `startsWith('http://')` 簡易 URL チェックが残っていない。
  - [ ] フォーム検証・変換・カテゴリ移行・子モーダル反映が `src/domain/bottleForm.ts` / `categories.ts` へ抽出され、`tests/bottleForm.test.ts` が追加されている。
  - [ ] `BottleFormModal.tsx` が 4 セクションコンポーネントへ分割され、`activeInitKey` 初期化条件と `userEditedFields` 挙動が不変であり、`npm run verify` が exit 0。
- **PR 3（B-2b）**:
  - [ ] `App.tsx` のモーダル対象 5 種がすべて ID / キー参照＋最新 `bottles` からの導出になっている。
  - [ ] `useCollection.ts` の `bottles` と `App.tsx` の絞り込み・グループ化が `useMemo` 化され、登録後タブ遷移（3 箇所）が単一ヘルパーへ集約されている。
  - [ ] `sortHistoryBottles`・`resolvePostCountAdjustmentView` がドメインへ抽出され単体テストが追加されている。
  - [ ] `useBulkOpenSelection.ts`・`EmptyCollectionBanner.tsx` が分離され、`npm run verify` が exit 0。

---

## 4. B-3: Gemini 3 ステップ相談ウィザードの共通化（ドメイン＋UI・PR 4）

### 4.1 対象範囲

1. **ドメイン層の共通化（`src/domain/geminiStepFlow.ts`）**:
   - `explanationCorrection.ts`（L545-661）と `referencePriceEstimate.ts`（L176-293）で重複している **JSON エンベロープ解析**（空入力チェック → `extractJsonFromText` → `JSON.parse` → `isRecord` → fail-closed な `status: "error"` / `errorCode` / `error` 検出 → エラーコード正規化＋メタデータ解決 → 未対応 `status` 拒否）を `parseGeminiResponseEnvelope(...)` として共通化する。
   - 両ファイルで重複している **3 ステップ状態機械**（Step 1→2 遷移時・Step 2→1 戻り時の旧 JSON/失敗/提案クリア、JSON 入力変更時の `parseFailure` クリア、検証結果反映、Step 3→2 戻り）をジェネリックな純粋遷移関数群として共通化する。
   - `ExplanationCorrectionModal.tsx:53-59` の `canonicalizeUrlForMatch` を `explanationCorrection.ts` へ移動し、UI から URL 解析ロジックを排除する。
2. **UI 層の共通化（`src/components/GeminiWizardModal.tsx`）**:
   - `ExplanationCorrectionModal.tsx`（840 行）と `ReferencePriceEstimateModal.tsx`（622 行）の共通 3 ステップ枠（`ModalShell zLayer="nested"`、ヘッダ＋3 ステップインジケータ、Step 2 のコピー完了/失敗バナー・プロンプト再コピー＆折りたたみプレビュー・安心ガイド・JSON 入力欄・失敗カード、各ステップのフッターボタン構成、クリップボードコピー＋3 秒タイマーのアンマウント時クリーンアップ）を 1 コンポーネントへ抽出する。
   - `ReferencePriceEstimateModal` の `latestTargetRef` による `isOpen` トリガ初期化（A-1 修正）を確実に維持する。
   - 失敗カードの英語 `errorCode` 生表示を画面上から除去し（日本語の `title`・`reasons`・`hint` に統一。ドメイン型の `errorCode` は保持し既存テスト互換を維持）、`AGENTS.md §1` の日本語 UI 原則を徹底する。
3. **`src/domain/geminiPrompt.ts` の種類別属性一覧の自動生成**:
   - `geminiPrompt.ts:148-159` の手書き 12 種類属性一覧を、B-2a で整備した `SAKE_CATEGORIES` と `CATEGORY_ATTRIBUTE_DEFS` から自動生成する関数（`buildCategoryAttributesPromptGuide()`）へ置き換える。

### 4.2 分割・抽出後のファイル構成と具体的利点

```text
src/
├── domain/
│   ├── geminiStepFlow.ts                     # [新設] 共通 JSON エンベロープ解析 + 3 ステップ汎用状態遷移 + isRecord
│   ├── explanationCorrection.ts              # [縮小] 924 行 → 約 720 行（URL 検証・解説プロンプト・出典統合・差分計算に集中）
│   ├── referencePriceEstimate.ts             # [縮小] 496 行 → 約 310 行（相場プロンプト・金額検証に集中）
│   └── geminiPrompt.ts                       # [更新] 属性ガイド行を CATEGORY_ATTRIBUTE_DEFS から動的生成
└── components/
    ├── GeminiWizardModal.tsx                 # [新設] 3 ステップ Gemini 相談モーダル共通枠（約 260 行）
    ├── ExplanationCorrectionModal.tsx        # [縮小] 840 行 → 約 360 行（Step 1 URL 入力・Step 3 解説/出典比較のみ）
    └── ReferencePriceEstimateModal.tsx       # [縮小] 622 行 → 約 210 行（Step 1 対象サマリ・Step 3 価格比較のみ）
```

#### 最小インターフェース設計の要点

- **`src/domain/geminiStepFlow.ts`**:
  - `parseGeminiResponseEnvelope<TCode extends string>(rawInput, config)` → `{ ok: true; data: Record<string, unknown> } | { ok: false; failure: GeminiEnvelopeFailure<TCode> }`
  - `GeminiStepFlowBase<TStep1 extends string, TFailure, TProposal>` と 5 つの純粋遷移関数（`advanceStepFlowToPasteJson`, `returnStepFlowToFirstStep`, `updateStepFlowJsonText`, `applyStepFlowValidationResult`, `returnStepFlowToPasteJson`）。
  - `explanationCorrection.ts` および `referencePriceEstimate.ts` の既存公開関数・型シグネチャはすべてそのまま維持し、内部実装を `geminiStepFlow.ts` へ委譲する。
- **`src/components/GeminiWizardModal.tsx`**:
  - 差し込みスロットは「Step 1 本体」「Step 2 上部コンテキスト（任意：説明修正の指定 URL 一覧用）」「Step 3 本体」の 3 箇所のみに限定し、過剰な設定オブジェクトを避ける。

| 分割・抽出対象 | 具体的な利点 |
| :--- | :--- |
| `src/domain/geminiStepFlow.ts` | fail-closed な明示エラー優先ルールと「戻った時に古い JSON/提案を消す」安全不変条件を 1 箇所で保守でき、2 系統間のドリフトを根絶できる。 |
| `src/components/GeminiWizardModal.tsx` | 2 モーダル合計約 1,460 行を約 830 行（共通枠込み）へ削減。コピー失敗時の手動プレビュー自動展開や送信中ガード、タイマークリーンアップが確実に揃う。 |
| `geminiPrompt.ts` 属性ガイド自動生成 | 新しい種類や属性を `categories.ts` に追加した際、登録プロンプト側の書き忘れを構造的に防げる。 |

### 4.3 振る舞い担保・テスト方針

- **既存テストの扱い**:
  - `tests/explanationCorrection.test.ts`・`tests/referencePriceEstimate.test.ts`・`tests/geminiImport.test.ts` は**無変更で全通過**すること。
- **追加する回帰テスト**:
  - `tests/geminiStepFlow.test.ts`（新設）:
    - エンベロープ解析: 空文字・不正 JSON・非オブジェクト（配列/null/数値）・`status: "error"` と成功ペイロード併存時の fail-closed 優先・未知 `errorCode` のフォールバック・`reason` > `message` > `error` > `defaultReason` の優先順・不正 `status` 拒否。
    - 3 ステップ状態遷移: Step 1→2 および Step 2→1 戻りでの旧 `jsonText`/`parseFailure`/`proposal` クリア、JSON 編集時の `parseFailure` クリア、検証失敗時に Step 2 へ留まること、検証成功時に Step 3 へ進み Step 3→2 戻りで `jsonText` を保持すること。
  - `tests/geminiImport.test.ts`: `buildCategoryAttributesPromptGuide()` の結果に全 12 種および `CATEGORY_ATTRIBUTE_DEFS` の全キーが過不足なく含まれることを確認。

### 4.4 B-3 完了条件

- [ ] `explanationCorrection.ts` と `referencePriceEstimate.ts` のエンベロープ解析・3 ステップ遷移が `geminiStepFlow.ts` へ集約され、公開 API の後方互換が維持されている。
- [ ] `ExplanationCorrectionModal.tsx` と `ReferencePriceEstimateModal.tsx` が `GeminiWizardModal` を利用し、`canonicalizeUrlForMatch` がドメイン側へ移動し、`ReferencePriceEstimateModal` の `isOpen` トリガ初期化が維持されている。
- [ ] 両モーダルの失敗カードから英語の内部 `errorCode` 生表示が取り除かれている。
- [ ] `geminiPrompt.ts` の種類別属性ガイドが `CATEGORY_ATTRIBUTE_DEFS` から自動生成されている。
- [ ] `tests/geminiStepFlow.test.ts` が追加され、既存テスト無変更で `npm run verify`（6 ステップ）が exit 0。

---

## 5. B-4: 写真読み込み最適化と `src/storage/db.ts` の分割（PR 5・PR 6）

### 5.1 PR 5（B-4a）: `src/storage/db.ts`（1,531 行）の責務分割と内部重複の共通化

#### 対象範囲

1. **`src/storage/db.ts` を 5 つの責務モジュールへ分割＋互換バレル維持**:
   - `dbConnection.ts`: DB スキーマ・シングルトン接続管理・汎用 Meta KV・トランザクション安全中止ヘルパー `abortTransactionSafely(tx)`（現在 4 箇所で重複している `tx.abort()`＋`tx.done.catch(() => {})` を一本化）。
   - `photoStore.ts`: 写真 CRUD、新規 `getPhotosByIds` / `countPhotos`（B-4b の土台）、トランザクション内共通ヘルパー（`appendPendingDeletedPhotosInTx`, `purgeBottlePhotosInTx`, `buildClonedPhotoRecord`）。
   - `bottleStore.ts`: ボトル CRUD・一括開封・本数調整・写真付き保存/一括保存・論理削除。
   - `syncStorage.ts`: 同期コミット・クロックスキュー補正・`pendingDeletedPhotos`・同期設定・DL キャッシュ。
   - `backupStorage.ts`: バックアップ書出/省メモリ Blob 書出・復元・サンプル投入・全クリア。
   - `db.ts`: 既存呼び出し元・全 5 テストファイルの互換を保つ re-export バレル（約 60 行）。
   - **依存方向を一方向（非循環）に固定**: `dbConnection.ts` ← `photoStore.ts` ← `{ bottleStore.ts, syncStorage.ts, backupStorage.ts }` ← `db.ts`（注：後続の PR #66 自動同期導入に伴い、`photoStore.ts` が `syncStorage.ts` の `markSyncDirtyInTx` のみを参照する一方向・非循環構造へ更新）。
2. **内部重複の解消（アルゴリズム・トランザクション意味論は一切変更しない）**:
   - `pendingDeletedPhotos` 追記ロジック（`purgeBottlePhotosInTx` / `saveBottleWithPhotos`）を `appendPendingDeletedPhotosInTx` に一本化。
   - クローン用 `PhotoRecord` 生成（`applyBottleCountAdjustmentInDb` / `saveBottlesBatchWithPhotos`）を `buildClonedPhotoRecord` に一本化。
   - 代表写真 ID 再計算（`commitSyncResultToDb` / `normalizeBottleForExport`）を既存 `resolveEffectivePrimaryPhotoId`（`src/domain/photoUtils.ts`）呼び出しへ統一。
   - **同期・バックアップのアルゴリズム保護**: `commitSyncResultToDb` / `importBackupData` / `bumpLocalRecordsUpdatedAt` のトランザクション内読み書きアルゴリズム自体は B-4a では変更しない（純粋な物理分割＋重複ヘルパー統一に留め、同期・復元への回帰リスクを最小化する）。
3. **B-4b 向けの省メモリ読み取り API 追加（`photoStore.ts`＋`db.ts` re-export）**:
   - `getPhotosByIds(photoIds: readonly string[], includeDeleted?: boolean): Promise<PhotoRecord[]>`: 単一 `readonly` トランザクション内で重複排除した指定 ID のみ `store.get(id)` で取得（指定順維持）。
   - `countPhotos(): Promise<number>`: ローカル `photos` ストアは物理削除のみの不変条件に基づき `db.count('photos')` で `dataUrl` を 1 バイトも読まずに総枚数を返却。

#### 分割後のファイル構成と具体的利点

```text
src/storage/
├── db.ts                   # [縮小] 1,531 行 → 約 60 行（既存 import 互換の re-export バレル）
├── dbConnection.ts         # [新設] 約 145 行（DB_NAME, DB_VERSION, Schema, getDb, closeDb, getMeta, setMeta, abortTransactionSafely）
├── photoStore.ts           # [新設] 約 220 行（写真 CRUD, getPhotosByIds, countPhotos, 共通 TX ヘルパー）
├── bottleStore.ts          # [新設] 約 400 行（ボトル CRUD, 一括開封, 本数調整, 写真付き保存/バッチ保存, 削除）
├── syncStorage.ts          # [新設] 約 290 行（commitSyncResultToDb, bumpLocalRecordsUpdatedAt, 同期設定/キャッシュ）
├── backupStorage.ts        # [新設] 約 340 行（exportBackupData/Blob, importBackupData, loadSampleData, clearDatabase）
└── useCollection.ts        # [B-4b で更新]
```

| 分割・抽出対象 | 具体的な利点 |
| :--- | :--- |
| 5 モジュール分割＋`db.ts` 互換バレル | 1,531 行のモノリスを 145〜400 行の責務単位へ分離しつつ、既存 5 テストファイルと `syncService.ts` の import を壊さない。 |
| `abortTransactionSafely` / `appendPendingDeletedPhotosInTx` / `buildClonedPhotoRecord` | トランザクション安全中止・Drive ゴミ箱同期退避・写真クローンの不変条件を単一実装へ集約し、実装漏れによるデータ不整合を防ぐ。 |
| `getPhotosByIds` / `countPhotos` | B-4b で同期・バックアップファイルに一切触れずに写真読み込み最適化を実装できる土台を提供する。 |

---

### 5.2 PR 6（B-4b）: 写真読み込み最適化（一覧は代表写真のみ、詳細・編集・流用はオンデマンド取得）

#### 対象範囲と全利用箇所の棚卸し

現在 `useCollection.ts:123` は起動時および全更新のたびに `getAllPhotos(false)` で全写真の Base64 `dataUrl` を全件メモリへ読み込んでいる。これを `AGENTS.md §6` の要件どおり**「一覧では代表写真のみを効率よく読み、詳細・編集・流用では対象ボトルの写真のみオンデマンド取得する」**構造へ移行する。

| 画面・経路 | 必要な写真データ | B-4b 後の取得方式 |
| :--- | :--- | :--- |
| `BottleGrid` / `BottleCard`（家にある酒） | グループ代表写真 1 枚（`group.primaryPhotoId`） | `useCollection` の `primaryPhotoMap` から O(1) 同期参照 |
| `BottleHistoryList`（飲んだ記録／手放した酒） | 各履歴ボトルの代表写真 1 枚 | `useCollection` の `primaryPhotoMap` から O(1) 同期参照 |
| `DataManagementView`（統計・復元確認） | 総登録写真枚数のみ（`dataUrl` 不要） | `useCollection` の `photoCount`（`countPhotos()` 由来、0 バイト取得） |
| `BottleDetailModal`（ボトル詳細） | 対象ボトルの `photoIds` 全枚（1〜10 枚） | `useBottlePhotos(bottle, primaryPhotoMap)`：**`bottle.photoIds` がすべて `primaryPhotoMap` に揃っていれば I/O 0 回（0〜1 枚ボトルは即時表示）**。未含があれば代表写真を即表示しつつ `getPhotosByIds(bottle.photoIds, false)` で裏ロード（チラつきゼロ・`cancelled` 競合防止） |
| `BottleFormModal`（既存ボトル編集） | 編集対象ボトルの `photoIds` 全枚 | `initialBottle.photoIds` がすべて `primaryPhotoMap` に揃っていれば同期初期化（I/O 0 回）。未含があれば `getPhotosByIds(initialBottle.photoIds, false)` で非同期取得し、**取得中の `isLoadingExistingPhotos` 期間は写真操作・保存ボタンを無効化して 2 枚目以降の欠落保存を 100% 防止** |
| `BottleFormModal`（既存銘柄流用 `copyPhotos: true`） | 流用元ボトルの `photoIds` 全枚 | `sourceBottle.photoIds` がすべて `primaryPhotoMap` に揃っていれば同期クローン。未含があれば `isProcessingPhotos = true` として `await getPhotosByIds(sourceBottle.photoIds, false)` で全枚取得してから `clonePhotosForBottle` を実行 |
| `ReuseBottlePickerModal`（流用候補一覧） | 全有効ボトルの代表写真サムネイル | `primaryPhotoMap` に未含の代表写真（同一グループ 2 本目以降が別写真を持つ場合）があれば、モーダルオープン時に不足 ID のみ `getPhotosByIds(missingIds, false)` で補完 |
| 同期・バックアップ（`syncService.ts`, `syncStorage.ts`, `backupStorage.ts`） | 全写真 | **一切変更しない（git diff 上ゼロ差分）** |

#### `useCollection.ts` の代表写真限定ロード＋差分キャッシュ設計

1. **一覧代表写真 ID 集合の算出と不変一致の保証**:
   - `src/domain/sortAndGroup.ts:199-214` のグループ代表写真選択を `resolveEffectivePrimaryPhotoId(b.photoIds, b.primaryPhotoId)` へ統一する。
   - `src/domain/photoUtils.ts` に純粋関数 `collectListPrimaryPhotoIds(bottles: readonly BottleRecord[]): string[]` を追加：
     - 在庫ボトル（`unopened` / `opened`）は `groupBottlesForDisplay(inventoryBottles)` の各 `group.primaryPhotoId` のみ収集（同一銘柄 5 本のグループなら複製写真 5 枚ではなく**代表 1 枚のみ**）。
     - 履歴ボトル（`finished` / `disposed`）は各ボトルの `resolveEffectivePrimaryPhotoId(b.photoIds, b.primaryPhotoId)` を収集。
     - 重複を除外して返す。
2. **差分読み込み＋キャッシュ無効化ルール**:
   - `useCollection` 内に `photoCacheRef = useRef<Map<string, PhotoRecord>>(new Map())` を保持。
   - `refresh({ reloadPhotos?: boolean })`:
     - `allBottles = await getAllBottles(true)` と `photoCount = await countPhotos()` を並列取得し、`requiredIds = collectListPrimaryPhotoIds(activeBottles)` を算出。
     - `reloadPhotos === true` 時はキャッシュを破棄して `requiredIds` 全件を `getPhotosByIds` で再取得。
     - `reloadPhotos === false` 時はキャッシュ未保持の `missingIds` のみ `getPhotosByIds(missingIds, false)` で取得し、`requiredIds` 外の不要エントリを破棄してメモリを解放する。
   - **操作ごとの `reloadPhotos` 指定（キャッシュ不整合ゼロ）**:
     - `false`（写真バイナリを変更しない操作）: `updateBottle`, `changeBottleStatus`, `bulkOpenBottles`, `deleteBottle`（状態変更でグループ代表写真 ID が切り替わっても、未保持 ID は自動で取得される）。
     - `true`（写真追加・置換・複製・復元・同期）: 初回ロード、`saveBottleAndPhotos`, `saveBottlesBatch`, `adjustBottleCounts`, `importBackup`, `resetWithSampleData`, `clearAll`、外部呼び出しの `refresh()`（`onSyncComplete` 含む）。
3. **公開インターフェースの変更**:
   - `useCollection` の返却値を `primaryPhotoMap: ReadonlyMap<string, PhotoRecord>` と `photoCount: number` に明確化（全写真配列との誤認を防ぎ、一覧コンポーネントでの毎レンダー `new Map(...)` 再生成も廃止する）。

#### 分割後のファイル構成と具体的利点

```text
src/
├── domain/
│   ├── photoUtils.ts                     # [更新] collectListPrimaryPhotoIds 追加
│   └── sortAndGroup.ts                   # [更新] グループ代表写真選択を resolveEffectivePrimaryPhotoId へ統一
├── storage/
│   ├── useCollection.ts                  # [更新] 代表写真限定ロード・差分キャッシュ・primaryPhotoMap・photoCount
│   └── useBottlePhotos.ts                # [新設] 単一ボトルの全写真オンデマンド取得フック（約 55 行・0〜1 枚高速パス＆キャンセル制御付き）
└── components/
    ├── BottleGrid.tsx / BottleHistoryList.tsx   # [更新] primaryPhotoMap 参照へ変更
    ├── BottleDetailModal.tsx                    # [更新] useBottlePhotos で全写真ギャラリー表示
    ├── BottleFormModal.tsx                      # [更新] 編集時の全写真オンデマンド取得（読込中保護付き）＋流用時の全写真クローン
    ├── ReuseBottlePickerModal.tsx               # [更新] 不足サムネイルのみオープン時補完
    └── DataManagementView.tsx                   # [更新] photos.length → photoCount
```

> **非接触ファイル（B-4b で変更しないことを明示）**: `src/services/syncService.ts`、`src/storage/syncStorage.ts`、`src/storage/backupStorage.ts`、`gas/Code.gs`、`functions/api/sync-config.ts`。

### 5.3 振る舞い担保・テスト方針（B-4a / B-4b）

- **既存テストの扱い**:
  - **PR 5（B-4a）**: `tests/storage.test.ts`・`tests/photoAndBatchStorage.test.ts`・`tests/registrationFlow.test.ts`・`tests/syncMerge.test.ts`・`tests/syncService.test.ts` を含む全既存テストが**無変更で全通過**すること。
  - **PR 6（B-4b）**: 全既存テストが無変更で全通過すること。
- **追加する回帰テスト**:
  - **PR 5（B-4a）**: `tests/storage.test.ts` に追加:
    - `getPhotosByIds`（空配列、存在 ID＋欠損 ID 混在、重複 ID 排除、指定順維持、`includeDeleted: false` での除外）。
    - `countPhotos`（0 件・追加後・ボトル削除による物理削除後・バックアップ復元後・クリア後の件数一致）。
    - `appendPendingDeletedPhotosInTx` / `buildClonedPhotoRecord` の境界挙動（既存テストで未カバー箇所があれば追記）。
  - **PR 6（B-4b）**:
    - `tests/photoAndBatchStorage.test.ts` に追加:
      - `collectListPrimaryPhotoIds`（複数枚写真ボトルから代表 1 枚のみ抽出、同一銘柄複数本グループからグループ代表 1 枚のみ抽出、`primaryPhotoId` 欠落時の先頭フォールバック、論理削除ボトル除外、履歴ボトルの代表写真抽出）。
      - 複数枚写真ボトルの編集・流用シナリオ（`getPhotosByIds(source.photoIds)` 経由で 2 枚目以降も含めて複製保存でき、`validateBackupData` の双方向整合が通ること）。
    - `tests/sortAndGroup.test.ts` に追加:
      - `groupBottlesForDisplay` が選ぶ全グループの `primaryPhotoId` が、`collectListPrimaryPhotoIds(bottles)` の結果集合に必ず含まれる不変条件テスト。
- **実機 / ブラウザ確認ポイント（PR 6 マージ前）**:
  1. 写真を 2 枚以上持つボトルがある状態で一覧表示し、代表写真が正常表示されること。
  2. 詳細モーダルで 1 枚目〜全枚数の切替と表示ができること。
  3. 編集モーダルで 2 枚目以降がすべて表示され、追加・差し替え・削除・代表切替・保存が正常に完了し、詳細・一覧・バックアップ書き出しに整合反映されること。
  4. 写真を 2 枚以上持つボトルを「既存銘柄から流用（写真も引き継ぐ ON）」で新規登録し、2 枚目以降も独立コピーされること。
  5. データ管理画面の「登録写真 X 枚」およびバックアップ復元確認モーダルの枚数が総写真枚数と一致すること。
  6. クラウド同期・バックアップ書き出し／復元が従来どおり正常動作すること。

### 5.4 B-4 完了条件

- **PR 5（B-4a）**:
  - [ ] `src/storage/db.ts` が 5 モジュール（`dbConnection.ts`, `photoStore.ts`, `bottleStore.ts`, `syncStorage.ts`, `backupStorage.ts`）へ分割され、`db.ts` 互換バレル経由で既存全呼び出し元・テストが無変更のまま通過する。
  - [ ] `abortTransactionSafely`・`appendPendingDeletedPhotosInTx`・`buildClonedPhotoRecord`・`resolveEffectivePrimaryPhotoId` で内部重複が解消され、`DB_VERSION = 1`・同期コミット・バックアップ書出/復元のアルゴリズムが不変である。
  - [ ] `getPhotosByIds`・`countPhotos` とその単体テストが追加され、`npm run verify`（6 ステップ）が exit 0。
- **PR 6（B-4b）**:
  - [ ] `collectListPrimaryPhotoIds` が実装され、`sortAndGroup.ts` の代表写真解決統一および「全グループ代表写真 ∈ `collectListPrimaryPhotoIds`」の不変条件テストが追加されている。
  - [ ] `useCollection.ts` が `getAllPhotos` を呼ばず、一覧代表写真のみ `getPhotosByIds` で差分取得し、写真件数は `countPhotos()` で取得している。
  - [ ] `BottleDetailModal`・`BottleFormModal`（編集・流用）・`ReuseBottlePickerModal`・`DataManagementView` が 0〜1 枚高速パスと複数枚オンデマンド取得（読込中保護付き）・総枚数表示を正しく処理している。
  - [ ] `src/services/syncService.ts`・`src/storage/syncStorage.ts`・`src/storage/backupStorage.ts` に一切の変更がない（git diff 上ゼロ差分）。
  - [ ] `npm run verify`（6 ステップ）が exit 0。

---

## 6. 各 PR 本文に添付する「設計条件チェックリスト」共通項目

`AGENTS.md §4` に従い、PR 1〜6 の各 PR 本文には以下の共通不変条件＋当該パッケージ固有の完了条件をチェックリスト形式で記載する：

1. **データ形式・同期・GAS 不変**: `src/types/sake.ts` の永続化データ構造、`gas/Code.gs`、`functions/api/sync-config.ts`、`DB_VERSION = 1` に破壊的変更がないこと。
2. **外部振る舞い不変**: 画面操作・保存結果・購入価格と相場目安の分離・背景写り込み注意・外部 LLM API 直接呼び出し禁止を維持していること。
3. **検証完全通過**: `npm run verify`（全 6 ステップ）が exit 0 であり、抑制コメント・明示的 `any`・新規外部依存・秘密情報・実データの混入がないこと。
4. **ドキュメント追従**: B-1〜B-4 完了時（または各 PR 完了時）、必要に応じて [docs/architecture.md](../architecture.md) §6 のリポジトリ構成図を最小限に最新化すること。

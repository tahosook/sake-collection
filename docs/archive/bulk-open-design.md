# sake-collection 一覧からのまとめて開封 機能設計書

作成日: 2026-11-29
作成者: Argon (Antigravity)
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）
参照文書: [AGENTS.md](../../AGENTS.md) ／ [architecture.md](../architecture.md) ／ [step1-design.md](step1-design.md) ／ [wide-layout-design.md](wide-layout-design.md)

---

## 1. 目的・完了条件・不変条件

### 目的
「いま家にある酒」一覧の流れの中で複数の瓶を選択し、まとめて「開封済み（`opened`）」に変更できるようにする。現状は詳細画面（`BottleDetailModal`）から1本ずつ状態変更するしかなく、まとめ買い後の棚卸しや複数本を開けた際の記録に手間がかかる課題を解消する。

### 完了条件
1. 一覧画面（「いま家にある酒」）の流れの中で複数本を1本単位で選択し、一括で「開封済み」に変更できること。
2. 変更は1本単位のレコード（`status`, `openedDate`, `finishedDate`, `disposedDate`, `updatedAt`）に正しく反映され、既存の同期（LWW）で他端末へ広がること。
3. データ形式（`BottleRecord` スキーマ）と同期方式（GAS / Drive / LWW マージ）は一切変えないこと。
4. 既存の1本ずつの状態変更の流れ（詳細モーダルからの状態変更・日付編集・未開封への取り消し）を壊さないこと。
5. 標準検証コマンド `npm run verify`（data / types / lint / test / build）が exit 0 で通ること。

### 変えてはいけないこと（不変条件）
- **`BottleRecord` / `PhotoRecord` / `BackupData` のスキーマ完全不変**（`src/types/sake.ts` は変更しない）。
- **同期プロトコル・LWW マージ・GAS・Cloudflare Functions 完全不変**（`src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `functions/*` は変更しない）。
- **一覧の並び順・グループ化規則・検索絞り込み規則は完全不変**（`src/domain/sortAndGroup.ts`, `src/domain/searchAndFilter.ts` は変更しない）。
- **開封日数の表示位置は詳細画面・グループ詳細シートに限定し、一覧カード（`BottleCard`）には表示しない**。
- **サムネイルの `object-[50%_90%]` および `aspect-[3/4]` は完全不変**。
- **既存の1本ずつの状態変更 UI（`BottleDetailModal`）は完全不変**。
- **画面文言は日本語、コード識別子は英語**。`@ts-ignore` / `eslint-disable` / 安易な `any` を入れない。

---

## 2. 主要設計決定事項

### 2.1 対象にできる状態の範囲
- **対象は「未開封（`status === 'unopened'`）かつ未削除（`!deleted`）」のボトルのみ**とする。
- **理由**:
  1. 「いま家にある酒」一覧には `unopened` と `opened` のみが表示される。すでに `opened` のボトルを選択可能にすると、過去に記録した `openedDate` を意図せず上書きする事故や、「変更されないのに選択件数に含まれる」混乱を招く。
  2. `finished`（飲み切り）や `disposed`（手放した）は履歴タブの管轄であり、誤操作で戻すリスクを避ける。
  3. すでに開封済みのボトルの開封日修正や状態取り消しは、既存の詳細画面（1本単位）の責務とする。
- **二重防御**:
  - UI 上で未開封以外のボトルを選択不可とするだけでなく、ドメイン関数（`prepareBulkOpenBottles`）および DB トランザクション（`bulkOpenBottlesInDb`）でも `!bottle.deleted && bottle.status === 'unopened'` を必ず再検査する。
  - 対象外ボトル（既開封・飲み切り・手放した・削除済み・未存在 ID）が混入してもエラーで全体を止めずスキップし、**対象外レコードの内容・`updatedAt` には一切触れない**（他端末編集の不要な上書き防止）。

### 2.2 開封日の扱い
- **既定値は当日（`getTodayDateString()`＝ローカル暦日の `YYYY-MM-DD`）とし、実行前の確認モーダル上で一括指定の日付を変更・空欄化できる方式**を採用する。
- **仕様詳細**:
  - 確認モーダルを開いた時点の初期値は当日（`YYYY-MM-DD`）。今日開けた複数本なら日付を触らずそのまま実行できる。
  - 昨日開けた分をまとめて記録したい場合は `<input type="date">` で日付を変更でき、選択した全ボトルに同じ `openedDate` が設定される。
  - 以前から開けていて正確な開封日が不明な棚卸し用途では、入力欄を空欄にする（「日付を空欄にする」ボタンまたはクリア操作）ことで `openedDate: null` として開封済みにできる（既存の `BottleRecord` スキーマおよび `transitionBottleStatus` の正規仕様に準拠）。
  - 日付入力が空欄でない場合は `isValidCalendarDate()` で実在する暦日か検証し、不正な文字列なら実行ボタンを無効化してエラーを表示する。
  - 1本ごとに異なる開封日を個別設定する機能はスコープ外とする（個別調整は既存の詳細モーダルで行う）。

### 2.3 選択モードへの入り方・出方とフィルタ連動
- **入り方（明示ボタン方式）**:
  - 「いま家にある酒」タブ（`activeTab === 'inventory'`）の上部件数行（現在 `表示中: X本（Y銘柄）` を表示している行）の右端に、明示的なボタン **「まとめて開封」** を配置する（`min-h-touch` 確保）。
  - 在庫（`inventoryBottles`）に未開封ボトルが **1本以上ある場合のみ表示** する（未開封が 0 本のときは非表示）。
  - 長押し（ロングプレス）は iOS Safari / PWA のコンテキストメニュー競合や PC での発見性低下を招くため採用しない。
- **開始時の状態フィルタ補正**:
  - ユーザーが `SearchBar` で「開封済みのみ（`inventoryStatusFilter === 'opened'`）」に絞り込んだ状態で「まとめて開封」を押した場合は、対象ボトルが見えない状態を避けるため、元のフィルタ値を記憶した上で一時的に `'unopened'` へ自動切替する。
  - `'all'` または `'unopened'` の場合は現在のフィルタ表示を維持する。
- **選択モード中の検索・絞り込みと選択状態の維持**:
  - 選択モード中も `SearchBar`（検索キーワード・種類チップ・状態フィルタ）はそのまま操作できる。
  - **選択済み集合（`selectedBottleIds: Set<string>`）は検索・種類・状態フィルタを切り替えても維持する**。これにより「日本酒から2本選択 → ワインに切り替えて1本選択 → 合計3本をまとめて開封」が可能になる。
  - 選択モードバナー内に **「表示中の未開封を全選択」** と **「選択をすべて解除」** の補助操作を置く。前者は現在絞り込まれている `filteredInventoryBottles` 内の未開封ボトルのみを選択に追加し、後者は絞り込み外を含む選択全体をクリアする。
- **出方（終了・自動解除）**:
  1. 選択モードバナーまたは下部アクションバーの **「キャンセル」** ボタン押下 → 選択を破棄して通常モードへ戻る（開始時に自動切替した状態フィルタがあり、モード中にユーザーが手動変更していなければ復元）。
  2. 一括開封の実行完了時 → 選択モード終了・選択クリア・通常モード復帰・一覧上部に完了通知バナーを表示。
  3. 万一のタブ切替・新規登録モーダル起動時 → 選択モードを自動終了し、選択状態をクリアする。
  4. 選択モード中はボトムナビ（`Navigation`）の代わりに下部固定アクションバー（`BulkOpenActionBar`）を表示し、誤タップによるタブ遷移やフォーカスの裏抜けを防ぐ。

### 2.4 一覧のグループ表示（同銘柄まとめ）における1本単位の選択ルール
在庫一覧（`BottleGrid`）の各カードは `BottleGroup`（同銘柄・同容量・ワイン同ヴィンテージのまとめ表示）である。グループ内訳の 4 パターンごとに挙動を一意に定義する。

| パターン | グループ内訳 | 選択モード中の `BottleCard` 見た目 | 選択モード中のカードタップ挙動 |
| :--- | :--- | :--- | :--- |
| **A. 単一・未開封** | 全1本（未開封 1） | 選択可能。右上（`top-2 right-2`）にチェック丸アイコン。選択時はカード枠をエメラルド強調（`ring-2 ring-emerald-600 border-emerald-600`）＋写真に薄いオーバーレイ | **1タップでその1本（`bottle.id`）の選択をトグル**（シートは開かない） |
| **B. すべて開封済み** | 全1本以上（未開封 0・開封済み 1以上） | **選択不可**（`disabled`・`opacity-50`・`cursor-not-allowed`）。チェック UI は表示しない | タップ無効 |
| **C. 複数本・未開封1本（混在）** | 全2本以上（未開封 1・開封済み 1以上） | 選択可能。右上のバッジを選択状況表示（未選択: `未開封1本`／選択済: `1/1選択`＋チェック）に切替。下部ラベルを `未開封1本（タップして選択）`（選択時は `1本を選択中`）に変更 | **`GroupDetailSheet` を選択モードで開く**（どの個体が未開封か確認してチェック可能） |
| **D. 複数本・未開封2本以上** | 全2本以上（未開封 2以上・開封済み 0以上） | 選択可能。右上のバッジを選択状況表示（未選択: `未開封N本`／選択あり: `M/N選択`＋チェック＋エメラルド枠強調）。下部ラベルを `未開封N本（タップして選択）`（選択あり時は `N本中 M本を選択中`）に変更 | **`GroupDetailSheet` を選択モードで開く**（1本単位で個別に選択／解除） |

#### なぜパターン C でも `GroupDetailSheet` を開くのか
1. 通常モードの「1本＝直接操作、2本以上＝シート展開して個体確認」というメンタルモデルと完全に一致する。
2. 混在グループ（例：サンプルデータの「純米大吟醸 鳳凰」2本＝開封済み1本＋未開封1本）でカードを直接トグルすると「2本とも選択されたのか、1本だけなのか」が誤認されやすい。シートで `#1 開封済み（対象外）` と `#2 未開封（購入日・価格・メモ付き）` を確認してから選べる方が安全で、1本＝1レコード原則とも整合する。
3. なお、状態フィルタで「未開封のみ」に絞り込んだ場合、混在グループの未開封1本は単一カード（パターン A）として表示されるため、1タップで選択することも自然に可能。

#### `GroupDetailSheet` 選択モード仕様
- `selectionMode?: boolean`（既定 `false`）で通常モードと分岐する。`false` のときは既存 UI・挙動と 100% 同一。
- `selectionMode === true` のとき：
  - サブ説明文：「開封済みにする個体を選択してください（未開封のみ選択できます）」
  - 未開封が 2 本以上ある場合、リスト上部にグループ内一括トグル行を表示：
    - 左：`未開封 N本中 M本を選択中`
    - 右：`未開封をすべて選択` / `この銘柄の選択を解除` ボタン（`toggleGroupUnopenedSelection`）
  - 各個体行（既存の `compareBottles` 順を維持）：
    - `status === 'unopened'` の行：左端にチェックアイコン、`aria-pressed={isSelected}`、選択時はエメラルド枠＆淡い背景。行タップで `onToggleBottle(bottle)` を呼び出し、選択状態をリアルタイム更新。購入日・購入価格・メモは現行通り表示する。
    - `status === 'opened'` の行：`disabled`・`opacity-55`・`cursor-not-allowed`、右端に「開封済み（対象外）」と表示しチェック不可とする。
  - フッターボタン：文言を「完了」とし、タップでシートを閉じて一覧へ戻る（選択結果は親の `selectedBottleIds` に即時反映済み）。

### 2.5 実行前の確認の出し方（`BulkOpenConfirmModal`）
`window.confirm()` ではなく、対象一覧と開封日を同時に確認できる専用モーダル（`BulkOpenConfirmModal`）を出す。

- **モーダル幅・構造**：`w-full max-w-md sm:max-w-lg rounded-3xl max-h-[85dvh] flex flex-col`（`wide-layout-design.md` の確認ダイアログ方針に準拠）。`role="dialog"` / `aria-modal="true"` / `aria-label="まとめて開封の確認"`。
- **表示内容**：
  1. **ヘッダー**：タイトル「まとめて開封済みへ変更」、件数案内「選択した **N本** を「開封済み」に変更します。」、閉じるボタン。
  2. **開封日指定エリア**：
     - `<input type="date">`（初期値は当日 `getTodayDateString()`）
     - クイックボタン：「今日にする」「日付を空欄にする」
     - 適用プレビュー文言：
       - 日付あり：`すべての対象に開封日「YYYY-MM-DD」を設定します（後から1本ずつ変更できます）。`
       - 空欄：`開封日は未設定（空欄）として「開封済み」に変更します。`
     - バリデーションエラー時は赤枠メッセージを表示し、実行ボタンを無効化。
  3. **対象ボトル一覧（スクロール領域）**：
     - `resolveSelectedBottlesForPreview` により既存 `compareBottles` 順で一覧表示。
     - 各行に銘柄名・種類バッジ・容量・ワインヴィンテージ年、および個体識別用補助情報（購入日・購入価格・メモのいずれかがあれば表示）を記載。
  4. **エラー表示（失敗時）**：DB 保存失敗時はモーダル内にエラーメッセージを表示し、選択状態を維持する。
  5. **フッター**：
     - 「戻る」ボタン：確認モーダルのみ閉じ、**選択モードおよび選択状態はそのまま維持**（選び直しが容易）。
     - 「N本を開封済みにする」主ボタン（エメラルド色）：押下中は `isSubmitting` で二重実行を防止し「変更中...」表示。
- **完了フィードバック**：
  - 成功時は確認モーダルを閉じて選択モードを終了し、「いま家にある酒」一覧上部に軽量な完了通知バナー（例：`3本を開封済みに変更しました（開封日: 2026-11-29）` または `（開封日: 未設定）`＋閉じるボタン）を表示する。
  - 変更されたボトルは既存の `compareGroups` / `compareBottles` ルールにより自動的に開封済み側（一覧上位）へ再配置される。

### 2.6 体験フロー図

```mermaid
flowchart TD
    List["いま家にある酒一覧（通常モード）"] -->|"「まとめて開封」ボタン（未開封1本以上）"| EnterSelect["選択モード開始"]
    EnterSelect --> FilterCheck{"状態フィルタが<br/>「開封済みのみ」?"}
    FilterCheck -->|Yes| SwitchUnopened["一時的に「未開封のみ」へ切替"]
    FilterCheck -->|No| SelectLoop["選択モード中の一覧表示"]
    SwitchUnopened --> SelectLoop

    SelectLoop -->|"単一・未開封カードをタップ"| ToggleSingle["その1本を選択/解除トグル"]
    ToggleSingle --> SelectLoop

    SelectLoop -->|"複数本（未開封あり）カードをタップ"| OpenSheet["GroupDetailSheet（選択モード）"]
    OpenSheet -->|"未開封個体を個別選択 / 未開封全選択"| ToggleInGroup["1本単位で選択状態を更新"]
    ToggleInGroup --> OpenSheet
    OpenSheet -->|"完了"| SelectLoop

    SelectLoop -->|"検索・種類・状態フィルタ変更"| FilterKeep["選択集合を維持したまま再絞り込み"]
    FilterKeep --> SelectLoop

    SelectLoop -->|"「キャンセル」"| ExitCancel["選択破棄・通常モードへ戻る"]

    SelectLoop -->|"下部バー「N本を開封済みにする」"| ConfirmModal["BulkOpenConfirmModal（確認＋開封日指定）"]
    ConfirmModal -->|"「戻る」"| SelectLoop
    ConfirmModal -->|"「N本を開封済みにする」実行"| TxSave["bulkOpenBottlesInDb（単一IDBトランザクション）"]
    TxSave --> Refresh["useCollection.refresh()"]
    Refresh --> Done["選択モード終了＋完了通知表示<br/>（既存LWW同期で他端末へ自動伝播対象に）"]
```

---

## 3. アーキテクチャ・データ永続化・同期との整合性

### 3.1 ドメイン純粋関数設計（新規：`src/domain/bulkOpen.ts`）
一括開封に関する判定・選択操作・日付検証・状態遷移のロジックは、既存の `src/domain/bottleUtils.ts`（`transitionBottleStatus`）および `src/domain/validation.ts`（`isValidCalendarDate`）を再利用しつつ、新規モジュール `src/domain/bulkOpen.ts` に純粋関数として集約する。

```ts
export interface BulkOpenDateValidationResult {
  valid: boolean;
  /** 正規化済み日付（YYYY-MM-DD または null）。valid === false のときは null */
  normalizedDate: string | null;
  error?: string;
}

export interface BulkOpenResult {
  /** 実際に unopened -> opened へ遷移したボトルレコード一覧 */
  updatedBottles: BottleRecord[];
  /** 未存在 ID・既開封・飲み切り・手放した・削除済みとしてスキップした ID 一覧 */
  skippedIds: string[];
}

export interface GroupSelectionSummary {
  totalCount: number;
  unopenedCount: number;
  selectedCount: number;
  isSelectable: boolean;
  isAllUnopenedSelected: boolean;
}
```

#### 提供関数仕様
1. `isBottleBulkOpenEligible(bottle: BottleRecord): boolean`
   - `!bottle.deleted && bottle.status === 'unopened'` を返す。
2. `validateBulkOpenedDate(rawInput: string | null | undefined): BulkOpenDateValidationResult`
   - `rawInput === null || rawInput === undefined || rawInput.trim() === ''` → `{ valid: true, normalizedDate: null }`。
   - `isValidCalendarDate(trimmed)` が `true` → `{ valid: true, normalizedDate: trimmed }`。
   - それ以外 → `{ valid: false, normalizedDate: null, error: '有効な日付（YYYY-MM-DD）を入力してください。' }`。
3. `sanitizeSelectedBottleIds(selectedIds: ReadonlySet<string>, bottles: readonly BottleRecord[]): Set<string>`
   - `bottles` 内に存在し、かつ `isBottleBulkOpenEligible` が `true` の ID のみを残した新しい `Set<string>` を返す。
4. `getGroupSelectionSummary(group: BottleGroup, selectedIds: ReadonlySet<string>): GroupSelectionSummary`
   - グループ内の `totalCount`, `unopenedCount`, `selectedCount`, `isSelectable`（`unopenedCount > 0`）, `isAllUnopenedSelected`（`unopenedCount > 0 && selectedCount === unopenedCount`）を返す。
5. `toggleBottleSelection(selectedIds: ReadonlySet<string>, bottle: BottleRecord): Set<string>`
   - 対象外ボトルなら元と同一内容の新 `Set` を返す。対象ボトルなら追加または削除した新 `Set` を返す（イミュータブル）。
6. `toggleGroupUnopenedSelection(selectedIds: ReadonlySet<string>, group: BottleGroup): Set<string>`
   - グループ内の未開封ボトルがすべて選択済みならそれらを除外、1本でも未選択があればグループ内の未開封ボトルをすべて追加した新 `Set` を返す。
7. `selectAllEligibleBottles(selectedIds: ReadonlySet<string>, visibleBottles: readonly BottleRecord[]): Set<string>`
   - `visibleBottles` のうち `isBottleBulkOpenEligible` な ID をすべて `selectedIds` に追加した新 `Set` を返す。
8. `resolveSelectedBottlesForPreview(bottles: readonly BottleRecord[], selectedIds: ReadonlySet<string>): BottleRecord[]`
   - `selectedIds` に含まれ、かつ `isBottleBulkOpenEligible` なボトルを抽出し、`compareBottles` 順でソートして返す。
9. `prepareBulkOpenBottles(bottles: readonly BottleRecord[], targetIds: Iterable<string>, options?: { openedDate?: string | null; nowIso?: string }): BulkOpenResult`
   - `options?.openedDate` が文字列の場合は `isValidCalendarDate` で検証し、不正日付なら `Error` を送出する（境界防御）。
   - `targetIds` は重複排除（先着順維持）して処理する。
   - 各 ID について `bottles` から検索し、`isBottleBulkOpenEligible` を満たすもののみ `transitionBottleStatus(bottle, 'opened', { dateOverride: options?.openedDate, nowIso })` で新レコードを生成して `updatedBottles` に格納する。
     - `options?.openedDate === undefined` のときは当日自動設定。
     - `options?.openedDate === null` のときは `openedDate: null`。
     - `options?.openedDate` が `'YYYY-MM-DD'` のときはその日付。
     - `finishedDate: null`, `disposedDate: null`, `updatedAt: nowIso` が保証される。
   - 未存在 ID または対象外状態の ID は `skippedIds` に格納し、元レコードを変更しない。

### 3.2 ストレージ・フック設計（`src/storage/db.ts`, `src/storage/useCollection.ts`）
- **`src/storage/db.ts` への追加：`bulkOpenBottlesInDb`**
  ```ts
  export async function bulkOpenBottlesInDb(
    bottleIds: string[],
    options: {
      openedDate?: string | null;
      nowIso?: string;
    } = {}
  ): Promise<BulkOpenResult>
  ```
  - **単一 IndexedDB トランザクション（`db.transaction('bottles', 'readwrite')`）** で以下を原子的に実行する：
    1. 日付オプションの事前検証（不正日付はトランザクション開始前に例外送出）。
    2. 重複排除した `bottleIds` に対応する最新レコードを `bottleStore.get(id)` で読み出す（TOCTOU 防止）。
    3. `prepareBulkOpenBottles(fetchedBottles, uniqueIds, options)` を実行し、`updatedBottles` と `skippedIds` を算出。
    4. `updatedBottles` の全件を同一トランザクション内で `bottleStore.put(bottle)` する。
    5. `await tx.done` でコミット完了後、`BulkOpenResult` を返す。
  - 対象が 0 件（すべてスキップ）の場合は `put` を1回も実行せずそのまま返す。
  - 既存の `saveBottle`, `saveBottles`, `deleteBottle` 等は一切変更しない。

- **`src/storage/useCollection.ts` への追加：`bulkOpenBottles`**
  - `UseCollectionReturn` に以下を追加：
    ```ts
    bulkOpenBottles: (
      bottleIds: string[],
      openedDate?: string | null
    ) => Promise<BulkOpenResult>;
    ```
  - 内部で `bulkOpenBottlesInDb(bottleIds, { openedDate })` を呼び出し、`result.updatedBottles.length > 0` のときに `await refresh()` を実行して `result` を返す。
  - 既存の `changeBottleStatus`（1本単位）は一切変更しない。

### 3.3 既存同期・バックアップ・既存フローとの整合性
- **LWW 同期による他端末伝播**：
  - 更新された各ボトルのみ `status: 'opened'`, `openedDate`, 新しい `updatedAt`（ISO 8601 UTC）が書き込まれるため、次回同期（`executeFullSync` Phase 1 `sync_metadata`）で自動的にサーバー・他端末へ伝播する。
  - 対象外・未選択ボトルの `updatedAt` は書き換えないため、他端末での別ボトル変更を誤って潰さない。
  - 同期処理と並行してローカルで一括開封が実行された場合も、既存の `commitSyncResultToDb` による S2（同期中ローカル編集保護）が `updatedAt` 変化を検知してローカル版を保護する。
- **写真整合性**：`photoIds`, `primaryPhotoId`, `photos` ストアには一切触れない。
- **バックアップ検証**：遷移後の全レコードが `validateBottleRecord`（`status === 'opened'`, `openedDate` は有効日付または `null`, `finishedDate === null`, `disposedDate === null`, `updatedAt` は ISO 8601 UTC）を完全に満たす。

---

## 4. 変更対象ファイルと UI 実装仕様

### 4.1 変更対象ファイル一覧

| 種別 | ファイルパス | 役割・変更概要 |
| :--- | :--- | :--- |
| 新規（設計書） | `docs/bulk-open-design.md` | 本設計書 |
| 変更（文書） | `README.md` | ドキュメント一覧へ本設計書へのリンク追記（PR 1 で実施） |
| 新規（ドメイン） | `src/domain/bulkOpen.ts` | 選択可否判定・日付検証・選択集合操作・一括開封純粋関数 |
| 変更（ストレージ） | `src/storage/db.ts` | `bulkOpenBottlesInDb`（単一トランザクション原子的更新）を追加 |
| 変更（フック） | `src/storage/useCollection.ts` | `bulkOpenBottles` メソッドを追加 |
| 新規（テスト） | `tests/bulkOpen.test.ts` | ドメインロジックの恒常テスト |
| 変更（テスト） | `tests/storage.test.ts` | `bulkOpenBottlesInDb` の永続化・原子性・スキーマ検証・同期マージ整合テストを追記 |
| 新規（UI） | `src/components/BulkOpenActionBar.tsx` | 選択モード時の下部固定アクションバー（ワイド幅追随） |
| 新規（UI） | `src/components/BulkOpenConfirmModal.tsx` | 実行前確認＋一括開封日指定モーダル |
| 変更（UI） | `src/components/BottleCard.tsx` | 選択モード時のチェック／選択数バッジ表示・既開封不可表示（通常モード完全不変） |
| 変更（UI） | `src/components/BottleGrid.tsx` | 選択モード props（`selectionMode`, `selectedBottleIds`）の透過 |
| 変更（UI） | `src/components/GroupDetailSheet.tsx` | 選択モード時の1本単位チェックリスト・未開封全選択トグル（通常モード完全不変） |
| 変更（UI） | `src/App.tsx` | 選択モード状態管理・入口ボタン・モードバー・フィルタ補正・確認モーダル・完了通知・下部バー切替の統合 |

### 4.2 明示的に変更しないファイル（不変領域）
- `src/types/sake.ts`
- `src/domain/bottleUtils.ts` / `src/domain/sortAndGroup.ts` / `src/domain/searchAndFilter.ts` / `src/domain/syncMerge.ts` / `src/domain/validation.ts`
- `src/services/syncService.ts` / `gas/*` / `functions/*`
- `src/components/BottleDetailModal.tsx` / `src/components/BottleFormModal.tsx` / `src/components/BottleHistoryList.tsx` / `src/components/SearchBar.tsx` / `src/components/Navigation.tsx` / `src/components/DataManagementView.tsx`

### 4.3 各 UI コンポーネントの設計詳細

1. **`src/components/BottleCard.tsx`**
   - 追加 props（すべて省略可能で通常モードの呼び出し互換を維持）：
     - `selectionMode?: boolean`（既定 `false`）
     - `selectionSummary?: GroupSelectionSummary`
   - `selectionMode === false` のときは現行 JSX・クラスと完全一致。
   - `selectionMode === true` のとき：
     - `!selectionSummary.isSelectable`（すべて開封済み）：`disabled={true}`, `opacity-50 cursor-not-allowed`, アクティブ拡大なし。
     - `group.bottles.length === 1`（単一・未開封）：
       - `aria-pressed={selectionSummary.selectedCount > 0}`
       - 右上（`top-2 right-2`）に 24×24px チェック丸インジケータ（選択済み＝`bg-emerald-600 text-white`＋`CheckIcon`、未選択＝`bg-white/90 border-2 border-stone-400`）。
       - 選択時は外枠 `ring-2 ring-emerald-600 border-emerald-600`。
     - `group.bottles.length >= 2`（複数本・未開封あり）：
       - 右上バッジを選択状況ピルに切替（選択あり＝`bg-emerald-600 text-white` で `${selectedCount}/${unopenedCount}選択`、未選択＝`bg-white/95 text-stone-700 border border-stone-300` で `未開封${unopenedCount}本`）。
       - 下部補助テキスト：`selectedCount > 0` なら `未開封${unopenedCount}本中 ${selectedCount}本を選択中`、未選択なら `未開封${unopenedCount}本（タップして選択）`。
       - 選択あり時は外枠 `ring-2 ring-emerald-600 border-emerald-600`。
   - **厳守**：`aspect-[3/4]` と `object-cover object-[50%_90%]` は変更しない。

2. **`src/components/BottleGrid.tsx`**
   - 追加 props（省略可能）：
     - `selectionMode?: boolean`
     - `selectedBottleIds?: ReadonlySet<string>`
   - 各 `group` について `selectionMode` が `true` のとき `getGroupSelectionSummary(group, selectedBottleIds)` を算出して `BottleCard` に渡す。グリッド列数（`grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5`）は不変。

3. **`src/components/GroupDetailSheet.tsx`**
   - 追加 props（省略可能）：
     - `selectionMode?: boolean`
     - `selectedBottleIds?: ReadonlySet<string>`
     - `onToggleBottle?: (bottle: BottleRecord) => void`
     - `onToggleAllUnopened?: (group: BottleGroup) => void`
   - `selectionMode === false` のときは現行と完全一致。
   - `selectionMode === true` のとき：
     - `getGroupSelectionSummary(group, selectedBottleIds)` を用いてヘッダー補助行・各個体行のチェック状態を描画。
     - 未開封行のタップは `onToggleBottle(bottle)` を呼び、シートは閉じずに連続選択可能にする。
     - 既開封行は `disabled`・`opacity-55`・`開封済み（対象外）` 表示。
     - フッターは「完了」ボタン（`onClose`）。幅仕様（`max-w-lg md:max-w-xl`）は不変。

4. **`src/components/BulkOpenActionBar.tsx`（新規）**
   - `fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-stone-200 shadow-lg`
   - 内側コンテナは `Navigation.tsx` と同じ `max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3`。
   - 左側：選択本数表示（例：`3本選択中`／0本時は `未開封の瓶を選択`）＋「キャンセル」ボタン（`min-h-touch`）。
   - 右側：主ボタン「`N本を開封済みにする`」（`min-h-touch`, `disabled={selectedCount === 0}`）。

5. **`src/components/BulkOpenConfirmModal.tsx`（新規）**
   - Props: `isOpen`, `selectedBottles: BottleRecord[]`, `onClose`, `onConfirm: (openedDate: string | null) => Promise<void>`。
   - モーダルオープンごとに `openedDateInput` を `getTodayDateString()` で初期化し、`errorMessage` / `isSubmitting` をリセットする。
   - 「今日にする」「日付を空欄にする」ボタン、`validateBulkOpenedDate` による入力検証、対象ボトル一覧表示、二重送信ガードを実装。

6. **`src/App.tsx`**
   - 追加状態：
     - `isSelectionMode: boolean`
     - `selectedBottleIds: Set<string>`
     - `isBulkOpenConfirmOpen: boolean`
     - `previousStatusFilterBeforeSelection: BottleStatus | 'all' | null`（開始時のフィルタ一時保存用）
     - `bulkOpenNotice: string | null`（完了通知バナー用）
   - 選択中の整合性保証：`effectiveSelectedBottleIds = sanitizeSelectedBottleIds(selectedBottleIds, bottles)` をレンダー時に導出し、未存在 ID や既開封になった ID が UI や確認モーダルに絶対に残らないようにする。
   - `selectedGroupForSheet` の整合性：`selectedGroupKey: string | null` から `inventoryGroups.find((g) => g.groupKey === selectedGroupKey)` で解決（または既存通り `selectedGroupForSheet` を更新）し、常に最新のグループ表示を参照する。
   - 選択モード中のグループタップ（`handleSelectGroup`）：
     - `isSelectionMode` が `true` のとき：
       - `group.bottles.length === 1` なら `toggleBottleSelection` で即トグル（未開封のみ有効）。
       - `group.bottles.length >= 2` かつ未開封が 1 本以上なら `GroupDetailSheet` を選択モードで開く。
     - `isSelectionMode` が `false` のとき：現行と完全同一（1本なら `BottleDetailModal`、2本以上なら通常 `GroupDetailSheet`）。
   - 下部領域：`{isSelectionMode ? <BulkOpenActionBar ... /> : <Navigation ... />}` とし、選択モード終了時・タブ遷移時・新規登録起動時に選択状態を確実にクリーンアップする。

---

## 5. ドメインロジックおよびストレージの恒常テスト方針

`AGENTS.md` §3 に従い、恒常テストは **ドメインロジックと永続化・同期整合ロジック** を対象とし、UI のソース文字列テストは書かない（UI はコードレビューと実機／ブラウザ確認で担保する）。

### 5.1 新規テスト：`tests/bulkOpen.test.ts`
1. **`isBottleBulkOpenEligible`**
   - `unopened` かつ `deleted: false` のみ `true`。
   - `opened` / `finished` / `disposed`、および `unopened` でも `deleted: true` は `false`。
2. **`validateBulkOpenedDate`**
   - `null` / `undefined` / `""` / `"   "` → `valid: true, normalizedDate: null`。
   - 実在日付（例：`"2026-11-29"`, `"2024-02-29"`）→ `valid: true, normalizedDate` にトリム済み日付。
   - 実在しない日付（`"2026-02-30"`, `"2026-04-31"`）や不正書式（`"2026/11/29"`, `"invalid"`）→ `valid: false`。
3. **選択状態操作（`toggleBottleSelection` / `toggleGroupUnopenedSelection` / `selectAllEligibleBottles` / `sanitizeSelectedBottleIds` / `getGroupSelectionSummary`）**
   - 単一未開封の選択追加・解除（イミュータブル性確認）。
   - 既開封・削除済みボトルをトグルしても集合が変化しないこと。
   - 複数本混在グループ（開封済み1＋未開封2）で `getGroupSelectionSummary` が `totalCount: 3, unopenedCount: 2, selectedCount, isSelectable: true` を正しく計算すること。
   - すべて開封済みのグループで `isSelectable: false` となること。
   - `toggleGroupUnopenedSelection` で未選択／部分選択時は未開封のみ全選択され、未開封が全選択済みのときはグループ内の選択のみ解除（他グループの選択は維持）されること。
   - `selectAllEligibleBottles` が絞り込み後の未開封のみを追加し、既存の他グループ選択を保持すること。
   - `sanitizeSelectedBottleIds` が未存在 ID・既開封・削除済み ID を除外すること。
4. **`prepareBulkOpenBottles`**
   - 複数の未開封ボトルを指定日付で一括開封でき、全件の `status === 'opened'`, `openedDate === 指定日`, `finishedDate === null`, `disposedDate === null`, `updatedAt === nowIso` となること。
   - `openedDate: null`（空欄）指定時、全件が `status === 'opened'`, `openedDate === null` で遷移し、`validateBottleRecord` を通ること。
   - `openedDate` 省略時、当日日付（`YYYY-MM-DD`）が設定されること。
   - 不正日付文字列（例：`"2026-02-30"`）を渡すと例外を投げること。
   - 対象 ID 配列に重複 ID・未存在 ID・既開封・飲み切り・手放した・削除済みボトルが混在した場合、未開封ボトルのみが1回ずつ更新され、対象外は `skippedIds` に分類され元レコード（`openedDate` や `updatedAt` 含む）が一切変更されないこと。
   - 同一銘柄の未開封2本のうち1本だけを指定した場合、指定した1本のみが `opened` になり、もう1本は `unopened` のまま残ること。
   - 元のボトル配列・オブジェクトが破壊されないこと（イミュータブル性）。
   - 更新後レコードがすべて `validateBottleRecord` をパスし、`purchaseInfo` / `referencePrice` / `photoIds` / `primaryPhotoId` / `tastingNote` / `userEditedFields` 等の他フィールドが完全保持されること。
5. **`resolveSelectedBottlesForPreview`**
   - 選択済み未開封ボトルのみが `compareBottles` 順で返ること。

### 5.2 追記テスト：`tests/storage.test.ts`
1. **`bulkOpenBottlesInDb` の原子的永続化**：
   - IndexedDB に保存済みの複数未開封ボトルを一括開封し、`getAllBottles(true)` で再取得した際に、対象ボトルのみ `status === 'opened'`, `openedDate`, `updatedAt` が更新され、未選択ボトル・既開封ボトルの `updatedAt` と値が不変であること。
2. **空欄日付（`openedDate: null`）とバックアップ整合性**：
   - `openedDate: null` で一括開封後に `exportBackupData()` および `validateBackupData()` が成功すること。
3. **不正日付時のロールバック／無変更**：
   - 不正日付を渡した場合に例外となり、DB 内の既存レコードが一切変更されないこと。
4. **既存 LWW 同期（`mergeBottleCollections`）との整合性**：
   - 一括開封で `updatedAt` が進んだローカルレコード群と、旧状態の他端末（リモート）レコード群を `mergeBottleCollections` でマージした際、一括開封したボトルのみ `opened`＋新 `openedDate` が勝ち、未変更ボトルはリモート側更新があればそれが尊重されること。

---

## 6. PR 分割案（全 2 PR）と設計条件チェックリスト

`AGENTS.md` §4 に従い、ロジック／永続化層と UI 層を 2 PR に分割する。各 PR は単独で `npm run verify` exit 0 を満たす。

| PR | ブランチ名 | 概要 | 主な対象ファイル |
| :-: | :--- | :--- | :--- |
| **PR 1** | `feat/bulk-open-domain-and-storage` | 設計書配置・ドメイン純粋関数・IndexedDB 原子的更新・`useCollection` 拡張・恒常テスト | `docs/bulk-open-design.md`, `README.md`, `src/domain/bulkOpen.ts`, `src/storage/db.ts`, `src/storage/useCollection.ts`, `tests/bulkOpen.test.ts`, `tests/storage.test.ts` |
| **PR 2** | `feat/bulk-open-ui` | 一覧選択モード・グループ個別選択・下部アクションバー・確認モーダル・完了通知の実装 | `src/components/BulkOpenActionBar.tsx`, `src/components/BulkOpenConfirmModal.tsx`, `src/components/BottleCard.tsx`, `src/components/BottleGrid.tsx`, `src/components/GroupDetailSheet.tsx`, `src/App.tsx` |

### PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「対応箇所」「検証方法」を記入して PR 本文に含めること。

#### PR 1 チェックリスト（`feat/bulk-open-domain-and-storage`）
- [ ] **未開封限定の二重防御**: `src/domain/bulkOpen.ts` および `bulkOpenBottlesInDb` が `!deleted && status === 'unopened'` のみを遷移対象とし、既開封・飲み切り・手放した・削除済み・未存在 ID はスキップして元レコードと `updatedAt` を一切変更しないこと
- [ ] **開封日の検証と正規化**: `validateBulkOpenedDate` および `prepareBulkOpenBottles` が当日自動設定・指定日（`isValidCalendarDate` 検証済み）・空欄（`null`）の 3 パターンを正しく処理し、不正日付を拒否すること
- [ ] **既存遷移ロジックの再利用とスキーマ不変**: `transitionBottleStatus` を再利用して `status` / `openedDate` / `finishedDate: null` / `disposedDate: null` / `updatedAt` を更新し、`src/types/sake.ts` および `src/domain/bottleUtils.ts` にスキーマ・挙動変更がないこと
- [ ] **単一トランザクション保存**: `src/storage/db.ts` の `bulkOpenBottlesInDb` が単一の IndexedDB `readwrite` トランザクション内で最新レコードを読み直してから一括 `put` していること
- [ ] **同期・既存1本変更の非破壊**: `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `useCollection.changeBottleStatus` に変更がなく、更新ボトルの `updatedAt` 更新により既存 LWW 同期で他端末へ伝播すること
- [ ] **恒常テスト網羅**: `tests/bulkOpen.test.ts` および `tests/storage.test.ts` に設計書 §5 の全ケースが実装され、全テストがパスすること
- [ ] **標準検証**: `npm run verify`（data / types / lint / test / build）が exit 0 であり、抑制コメントや安易な `any` が含まれないこと

#### PR 2 チェックリスト（`feat/bulk-open-ui`）
- [ ] **選択モードの入口・出口**: 「いま家にある酒」一覧の上部に未開封1本以上のときのみ「まとめて開封」ボタンが表示され、キャンセル・実行完了・他タブ切替で選択モードと選択状態が確実に解除されること
- [ ] **グループ表示と1本単位選択**: 単一未開封カードは1タップでトグル、すべて開封済みカードは選択不可、複数本（未開封あり）カードは `GroupDetailSheet`（選択モード）を開き1本単位で個別選択および「未開封をすべて選択 / 解除」ができること
- [ ] **検索・絞り込みとの連動**: 選択モード開始時に「開封済みのみ」フィルタだった場合のみ一時的に「未開封のみ」へ切り替わり、選択モード中の検索・種類切替で選択集合が維持され、表示中未開封の全選択／全解除ができること
- [ ] **実行前確認モーダルと開封日指定**: `BulkOpenConfirmModal` に対象ボトル一覧と開封日入力（初期値＝今日、「今日にする」「日付を空欄にする」補助ボタン付き）が表示され、「戻る」で選択状態を維持し、実行中は二重送信防止されること
- [ ] **完了反映と既存フロー不変**: 実行後に選択モードが終了し完了通知が表示され、開封済みボトルが既存並び順ルールで上位へ移動すること。通常モードの `BottleCard`・`GroupDetailSheet`・`BottleDetailModal` からの1本ずつ状態変更・`object-[50%_90%]`・ワイドレイアウト追随が壊れていないこと
- [ ] **非対象ファイル不変**: `src/types/sake.ts`, `src/components/BottleDetailModal.tsx`, `src/components/SearchBar.tsx`, `src/components/Navigation.tsx`, `src/services/syncService.ts` に変更がないこと
- [ ] **標準検証**: `npm run verify`（data / types / lint / test / build）が exit 0 であること

---

## 7. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータ（14本）を読み込んだ状態で以下を確認する（スマホ幅 390px および PC 幅 1280px の両方）。

1. **通常モードの非破壊確認**：
   - 単一ボトルタップ → `BottleDetailModal` → 1本ずつ「状態を変更する」が現行通り動作すること。
   - 複数本グループ（例：「純米大吟醸 鳳凰」2本）タップ → 通常 `GroupDetailSheet` → 個体詳細が現行通り動作すること。
2. **選択モード基本フロー**：
   - 「まとめて開封」ボタンから選択モードへ入り、単一未開封カードを 2 枚選択 → 下部バーに `2本選択中` が表示されること。
   - すでに開封済みの単一カードが半透明かつタップ不可であること。
3. **同銘柄まとめグループ内での1本単位選択**：
   - 混在グループ（「純米大吟醸 鳳凰」開封済み1＋未開封1）をタップ → `GroupDetailSheet` 選択モードで `#1 開封済み` が対象外、`#2 未開封` のみチェックできること。
   - 同一銘柄の未開封が2本以上あるグループ（サンプルに1本追加して作成）で、1本だけ選択・未開封全選択・解除ができること。
4. **フィルタ切替時の選択維持と自動補正**：
   - 「日本酒」で1本選択 → 「ウイスキー」に切り替えて1本選択 → 下部バーが `2本選択中` のまま維持されること。
   - 通常モードで「開封済みのみ」を選択した状態から「まとめて開封」を押すと、未開封が表示される状態に自動切替され、キャンセルで元に戻ること。
5. **確認モーダル・日付指定・実行後反映**：
   - 「N本を開封済みにする」→ 確認モーダルに対象ボトル一覧と当日日付が表示されること。
   - 「戻る」を押しても選択が維持されること。
   - 過去日付を指定して実行 → 対象ボトルが開封済みセクション（上位）へ移動し、詳細モーダルで指定した開封日と経過日数が正しく表示されること。
   - 「日付を空欄にする」で別ボトルを実行 → 開封済みになり、詳細モーダルで開封日未設定（経過日数非表示）になること。
6. **バックアップ・同期確認**：
   - 一括開封後にバックアップ書き出しがエラーなく完了すること。
   - 同期環境で同期実行後、別端末で一括開封したボトルのみが開封済み・指定開封日として反映されること。

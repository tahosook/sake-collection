# sake-collection 一覧カード（BottleCard）相場目安表示 設計書

作成日: 2026-12-02  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
開発ゲート区分: **中**（`AGENTS.md` §4：単一機能内に閉じ、データ形式・同期・保存先を変えず、承認済み表示仕様から実装が一意で、失敗してもデータ損失がない変更）  
参照正本: [AGENTS.md](../../AGENTS.md) ／ [全体設計書](../architecture.md) ／ [要件定義書](../requirements.md) ／ [ワイド画面レイアウト設計書](wide-layout-design.md) ／ [一覧からのまとめて開封 設計書](bulk-open-design.md)

---

## 1. 目的・承認済み表示仕様・不変条件

### 1.1 目的

現在、相場目安（`BottleRecord.referencePrice`）は詳細画面（`BottleDetailModal`）でしか確認できない。在庫一覧グリッド（`BottleGrid` / `BottleCard`）に相場目安を表示することで、手持ちコレクション全体の価格帯を一覧画面から俯瞰できるようにする。

### 1.2 承認済み表示仕様（正本・変更禁止）

以下を本機能の表示仕様の正本とし、実装時に変更しない。

1. **グループ内の価格設定済みの瓶がすべて同じ値**なら **`相場目安 ¥X`** を表示する。
2. **グループ内で値が異なる場合**は **`¥最小〜¥最大`** の範囲表示にする。
3. **価格が付いた瓶が1本もないグループ**には **何も表示しない**。

#### 細部・境界条件の定義（承認済み仕様の補完）

| ケース | グループ内ボトルの `referencePrice.estimatedPriceYen` 例 | 表示 | 補足 |
| :--- | :--- | :--- | :--- |
| 単一・価格あり | `[4000]` | `相場目安 ¥4,000` | 3 桁カンマ区切り、円記号は半角 `¥`（U+00A5） |
| 複数・全員同額 | `[4000, 4000]` | `相場目安 ¥4,000` | 価格設定済みの瓶がすべて同じ値 |
| 複数・値が異なる | `[3800, 4500]` / `[5000, 3200, 4000]` | `¥3,800〜¥4,500` / `¥3,200〜¥5,000` | 範囲区切りは全角波ダッシュ `〜`（U+301C）。接頭辞「相場目安 」は付けない |
| 複数・一部のみ価格あり（同額） | `[4000, null]` | `相場目安 ¥4,000` | 価格設定済みの瓶（`4000` のみ）がすべて同値 |
| 複数・一部のみ価格あり（異額） | `[3800, null, 4500]` | `¥3,800〜¥4,500` | 価格未設定の瓶は集計から除外し、設定済みの最小〜最大を採用 |
| 価格あり 0 本 | `[null]` / `[null, null]` / `[{ estimatedPriceYen: null, fetchedDate: '2026-10-01' }]` | （非表示） | DOM 要素自体を出力しない |
| 購入価格のみ入力あり | `purchasePriceYen: 3850`, `referencePrice: null` | （非表示） | **購入価格は絶対に参照・フォールバックしない** |
| 0 円が設定されている場合 | `[0]` | `相場目安 ¥0` | `validation.ts` / `geminiPrompt.ts` は 0 以上の有限数値を許容するため falsy 落ちさせない |

### 1.3 変えてはいけないこと（不変条件）

- **データ形式・同期・保存先は完全不変**：`src/types/sake.ts`、`src/domain/validation.ts`、`src/domain/syncMerge.ts`、`src/storage/*`、`src/services/*`、`gas/*`、`functions/*` には一切触れない。
- **購入価格と相場目安の分離**：`purchaseInfo.purchasePriceYen` を一覧の相場目安表示に混ぜたり、相場目安未設定時の代替値に使ったりしない。
- **既存の並び順・グループ化・絞り込み規則は完全不変**：`compareBottles`、`compareGroups`、`generateGroupKey`、`groupBottlesForDisplay` の出力および `BottleGroup` の既存フィールド定義・計算ロジックは変えない。
- **既存表示・選択モードの挙動を壊さない**：
  - 写真エリアの `aspect-[3/4]` と `object-[50%_90%]` は不変。
  - 左上の `StatusBadge`、右上の `GroupCountBadge` / 選択インジケータ、最下部の複数本・選択モード補助ラベルは不変。
  - タップ領域（`min-h-touch` = 44px 以上）、通常モード・選択モードのクリック挙動・`disabled`・`aria-pressed` は不変。
  - 開封日数は引き続き詳細画面・グループ詳細シートのみに表示し、`BottleCard` には表示しない。
- **品質検証規律**：`npm run verify`（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）が exit 0 であること。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 明示的 `any` は使用しない。

### 1.4 今回のスコープ外（明示的に含めないもの）

- `BottleCard` 上への根拠区分バッジ（`販売情報ベース` / `根拠から推測`）・取得日・補足メモの表示（詳細画面で確認する情報として分離維持）。
- `GroupDetailSheet`（同一銘柄シート）や `BottleHistoryList`（飲んだ記録／手放した一覧）への相場目安表示。
- 相場目安によるソートや価格帯フィルタの追加。
- `src/data/sampleData.ts` の変更（既存サンプルには単一価格あり・複数同額・価格なしがすでに揃っており、複数異額ケースは単体テストと手動確認で検証する）。

---

## 2. 表示ロジックを置く場所（domain 関数の要否と判断根拠）

### 2.1 結論

**`src/domain/sortAndGroup.ts` に独立した純粋関数 `summarizeGroupReferencePrice` を追加する**（`BottleGroup` インターフェースおよび `groupBottlesForDisplay` は変更しない）。UI 側（`src/components/BottleCard.tsx`）はその返り値（構造化サマリー）を受け取って表示文字列へ整形する。

### 2.2 選択肢の比較と判断根拠

| 案 | 概要 | 判定 | 判断根拠 |
| :--- | :--- | :---: | :--- |
| **案 A: `BottleCard.tsx` にインライン実装**（domain 関数なし） | コンポーネント内で直接 `group.bottles` を走査して集計・整形する | 不採用 | `AGENTS.md` §3 では恒常テストの対象をロジック層に限定し、UI ソース文字列テストを条件にしない。UI 内に集計ロジックを直書きすると、同額／異額／一部未設定／購入価格非混入／境界値などの重要な不変条件を Vitest で恒常検証できなくなる。また既存の導出ロジック（`calculateOpenedDays`, `getGroupSelectionSummary`）がすべて `src/domain/` に置かれている設計原則とも乖離する。 |
| **案 B: `BottleGroup` に `referencePriceSummary` フィールドを追加** | `groupBottlesForDisplay()` 内で計算し `BottleGroup` の必須プロパティに含める | 不採用 | 既存のグループ化結果型 `BottleGroup` の契約を変更することになり、影響範囲が `groupBottlesForDisplay` 全体へ広がる。表示専用の補助サマリーのためにコア型を肥大化させる必要がない。 |
| **案 C: `src/domain/sortAndGroup.ts` に独立した純粋関数を追加** | `summarizeGroupReferencePrice(bottles)` を純粋関数として追加し、`BottleCard.tsx` から呼び出す | **採用** | ① `tests/sortAndGroup.test.ts` で全エッジケースを直接・高速に恒常テストできる。② `BottleGroup` 型・`groupBottlesForDisplay`・`BottleGrid`・`App.tsx` に一切手を加えずに済む。③ `BottleCard.tsx` は既に `src/domain/sortAndGroup.ts` を import しているため依存グラフが増えない。④ 将来 `GroupDetailSheet` 等で同じ集計が必要になってもそのまま再利用できる。 |
| **案 D: 新規ファイル（例: `src/domain/groupReferencePrice.ts`）または `referencePriceEstimate.ts` に配置** | 別ファイルとして新設、または再推定モジュールに同居させる | 不採用 | 25 行程度の純粋関数 1 つのためにファイル新設は過剰分割。`referencePriceEstimate.ts` は Gemini 再推定フロー（プロンプト生成・JSON 検証・モーダル状態）専用であり関心が異なる。一覧グループに関する導出ロジックは `sortAndGroup.ts` が最も凝集度が高い。 |

### 2.3 ドメイン層と UI 層の責務分担

既存の `calculateOpenedDays`（`number | null` を返し UI が `開封から${days}日` を整形）および `getGroupSelectionSummary`（数値サマリーを返し UI が日本語ラベルを整形）と同じパターンを踏襲する。

- **ドメイン層（`src/domain/sortAndGroup.ts`）**：集計と分類のみを担当し、**構造化データ**を返す（日本語文面を持たない）。これにより `AGENTS.md` §3「日本語文面の完全一致アサーションは増やさず、構造・不変条件をテストする」と完全に整合する。
- **UI 層（`src/components/BottleCard.tsx`）**：構造化データを承認済み表示仕様どおりの日本語表記へ整形・描画する。

### 2.4 関数・型インターフェース設計

```ts
// src/domain/sortAndGroup.ts に追加

/**
 * グループ内の相場目安集計結果（表示用構造化サマリー）
 */
export type GroupReferencePriceSummary =
  | { kind: 'single'; priceYen: number }
  | { kind: 'range'; minPriceYen: number; maxPriceYen: number };

/**
 * ボトル群から相場目安（referencePrice.estimatedPriceYen）の集計サマリーを算出する純粋関数
 *
 * 仕様:
 * - 購入価格（purchaseInfo.purchasePriceYen）は一切参照しない。
 * - deleted === true のボトル、referencePrice が null、または estimatedPriceYen が
 *   0 以上の有限数値でないボトルは未設定として除外する。
 * - 有効な価格が 0 件なら null を返す。
 * - すべて同値なら { kind: 'single', priceYen } を返す。
 * - 異なる値が含まれるなら { kind: 'range', minPriceYen, maxPriceYen } を返す。
 */
export function summarizeGroupReferencePrice(
  bottles: readonly BottleRecord[]
): GroupReferencePriceSummary | null
```

#### 実装上のポイント

- **有効値判定**：`typeof price === 'number' && Number.isFinite(price) && price >= 0`。
- **削除済み防御**：`group.bottles` は `groupBottlesForDisplay` 側で `!b.deleted` が保証されているが、`bulkOpen.ts` の `isBottleBulkOpenEligible` と同様に `if (bottle.deleted) continue;` の防御ガードを入れる。
- **絞り込みとの整合**：`BottleCard` は `summarizeGroupReferencePrice(group.bottles)` を呼び出す。`group.bottles` は検索・状態・種類フィルタ適用後の配列であるため、表示されている個体群と相場目安が常に一致する（例：状態フィルタで「未開封のみ」に絞ったとき、画面に表示されない開封済み個体の価格は混ざらない）。
- **計算量**：グループ内本数 `k` に対して `O(k)`（単一走査で `min` / `max` を更新）。通常 `k` は 1〜数本のため、レンダーコストは無視できる。
- **UI 側フォーマット（`src/components/BottleCard.tsx`）**：
  - `summary === null` → 描画しない。
  - `summary.kind === 'single'` → `` `相場目安 ¥${summary.priceYen.toLocaleString('ja-JP')}` ``
  - `summary.kind === 'range'` → `` `¥${summary.minPriceYen.toLocaleString('ja-JP')}〜¥${summary.maxPriceYen.toLocaleString('ja-JP')}` ``
  - ※ 既存の価格表示（`BottleDetailModal.tsx` 等）は `.toLocaleString()` を使用しているが、`'ja-JP'` を明示しても日本語環境では同じ 3 桁カンマ区切りになり、端末ロケール差による表記揺れも防げる。

---

## 3. `BottleCard` のレイアウトへの影響（表示位置・既存要素との干渉）

### 3.1 現行 `BottleCard` の構造と幅の制約

`docs/wide-layout-design.md` §2.1 の通り、`BottleGrid` は画面幅に応じて 2〜5 列（`grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5`）で展開され、1 枚のカード幅は全幅帯で **166〜232px** に収まる。テキスト・属性エリアは `p-3`（左右計 24px）を持つため、**最狭のスマホ幅（375px）での内側有効幅は約 142px** である。

現行 `src/components/BottleCard.tsx` の構成は次の通り：

1. **写真エリア**（`relative aspect-[3/4]`、`object-[50%_90%]`）：
   - 左上（`top-2 left-2`）：`StatusBadge`
   - 右上（`top-2 right-2`）：通常時は `GroupCountBadge`（2本以上）、選択モード時はチェック丸または選択数バッジ
2. **テキスト・属性エリア**（`p-3 flex-1 flex flex-col justify-between space-y-1.5`）：
   - **上ブロック `<div>`**：
     - 属性行（`CategoryBadge` + `vintageYear` + `volumeMl`、`flex-wrap`）
     - 銘柄名 `<h3>`（`font-bold text-stone-900 text-sm leading-snug line-clamp-2`）
   - **下ブロック（条件付き補助ラベル）**：
     - 通常モード・2本以上：`全N本（タップして展開）`（`text-[11px] text-amber-700 font-medium`）
     - 選択モード・選択不可：`開封済み（対象外）`（`text-[11px] text-stone-400 font-medium`）
     - 選択モード・複数本選択可：`未開封N本（タップして選択）` / `未開封N本中 M本を選択中` 等（`text-[11px] text-emerald-700 font-medium`）

### 3.2 表示位置の検討と採用案

| 候補位置 | 判定 | 理由 |
| :--- | :---: | :--- |
| **写真エリア下部オーバーレイ** | 不採用 | `object-[50%_90%]` で瓶のラベル部分を下寄りに見せているため、下部オーバーレイは主役のラベルを隠す。選択時の `bg-emerald-500/10` や左上・右上バッジとも視覚的に競合する。 |
| **属性バッジ行（種類・年・容量の横）** | 不採用 | 内側幅 142px では既に「スパークリングワイン」「2018年」「750ml」で 2 行に折り返す。価格を混在させると属性チップとの区別がつきにくく折り返しが不規則になる。 |
| **テキストエリア内・上ブロックの `<h3>` 直下（下部補助ラベルの上）** | **採用** | 銘柄名と相場目安が「銘柄のメタ情報」として自然に結びつく。親の `flex-col justify-between` の 2 子要素構造（上＝銘柄情報、下＝補助ラベル）を壊さないため、隣カードの高さに引き伸ばされた場合でも相場目安がカード中央に浮く現象を防げる。 |

### 3.3 スタイル設計と既存要素との干渉確認

上ブロック内の `<h3>` 直下に、価格サマリーが存在するときのみ次の要素を配置する。

```tsx
{referencePriceSummary && (
  <p className="mt-1 text-[11px] leading-tight text-stone-600 font-medium tabular-nums">
    {referencePriceSummary.kind === 'single'
      ? `相場目安 ¥${referencePriceSummary.priceYen.toLocaleString('ja-JP')}`
      : `¥${referencePriceSummary.minPriceYen.toLocaleString('ja-JP')}〜¥${referencePriceSummary.maxPriceYen.toLocaleString('ja-JP')}`}
  </p>
)}
```

#### 既存要素との干渉・レイアウト影響チェック

1. **色・情報階層の分離**：
   - 銘柄名（`text-stone-900 font-bold text-sm`）を主役のまま維持し、相場目安は控えめな中立色（`text-stone-600 font-medium text-[11px]`）とする。
   - 詳細画面の相場目安ボックスは `amber` 系だが、`BottleCard` では最下部の複数本ラベル（`全N本（タップして展開）`）がすでに `text-amber-700` を使用しているため、相場目安を `text-stone-600` にすることで **複数本ラベル（`amber`）および選択モードラベル（`emerald` / `stone-400`）と色・役割が明確に分離**する。
2. **最狭カード幅（142px）での収まり**：
   - `11px` + `tabular-nums` の描画幅目安：
     - `相場目安 ¥4,000` ≒ 約 83px（1 行に余裕で収まる）
     - `相場目安 ¥128,000` ≒ 約 96px（1 行に収まる）
     - `¥3,800〜¥4,500` ≒ 約 85px（1 行に収まる）
     - `¥12,000〜¥150,000` ≒ 約 107px（1 行に収まる）
   - 意図的に `truncate` は付けない。通常の価格帯はすべて 1 行で収まり、万一 7 桁以上の範囲表示や OS の文字拡大設定時でも **金額の末尾が「…」で欠落せず安全に折り返す** 設計とする。
3. **カード高さ・行揃えへの影響**：
   - 価格ありカードは現行より約 18px（`mt-1` 4px + 1 行 約 14px）高くなるが、写真比率（`aspect-[3/4]`）には一切影響しない。
   - 価格ありカードと価格なしカードが同じ行に並んでも、`BottleGrid`（CSS Grid の既定 `items-stretch`）と `BottleCard` の `flex-1 flex flex-col justify-between` によりカード下端と最下部補助ラベルの底辺は綺麗に揃う。
   - 価格なしカードでは `<p>` 自体を出力しないため、現行と完全同一の DOM・高さを維持する。
4. **根拠区分（`estimationBasis`）を出さない理由**：
   - 狭いカード内に「販売情報ベース」「根拠から推測」バッジまで置くと縦幅増と視覚ノイズが大きくなる。承認済み表示仕様どおり一覧カードは価格（または範囲）のみとし、根拠区分・補足メモ・取得日は詳細画面で確認する役割分担を維持する。

---

## 4. 選択モード時の扱い

### 4.1 方針

**選択モード（`selectionMode === true`）でも、相場目安は通常モードと同じ位置・同じ仕様でそのまま表示する（非表示にしない）。**

### 4.2 判断根拠

1. **モード切替時のレイアウトシフト防止**：通常モードと選択モードで相場目安を出し入れすると、切替のたびに価格ありカードの縦幅が一斉に約 18px 伸縮し、画面がガタついて視線が外れる。常時表示とすることで切替時の縦位置が完全安定する。
2. **選択操作の実用性**：複数本の未開封から「今日開ける瓶」を選ぶ際、価格帯の目安が見えたままの方が選びやすい。
3. **視覚的・操作的な非干渉**：相場目安は上ブロック `<h3>` 直下の `text-stone-600` であり、右上の選択インジケータ（チェック丸・`M/N選択` バッジ）や最下部の補助ラベル（`text-emerald-700` / `text-stone-400`）とは位置も色も衝突しない。
4. **実装の簡潔さ**：`selectionMode` による余計な分岐を増やさずバグの温床を避けられる。

### 4.3 選択モード 4 パターン別の挙動確認

`docs/bulk-open-design.md` §2.4 の 4 パターンすべてで既存挙動が維持されることを確認する。

| パターン | グループ内訳 | 選択モード時の相場目安表示 | 既存の選択 UI・タップ挙動（完全不変） |
| :--- | :--- | :--- | :--- |
| **A. 単一・未開封** | 未開封 1 | `<h3>` 直下にそのまま表示 | 右上チェック丸・エメラルド枠強調・`aria-pressed`・1 タップでトグル |
| **B. すべて開封済み** | 未開封 0・開封済み 1 以上 | `<h3>` 直下に表示（ボタン全体の `opacity-50` に追従して自動的に薄く表示） | `disabled`・`cursor-not-allowed`・最下部に `開封済み（対象外）`・タップ無効 |
| **C. 複数本・未開封 1 本** | 未開封 1・開封済み 1 以上 | `<h3>` 直下に表示（最下部のエメラルド補助ラベルと分離） | 右上に `未開封1本` / `1/1選択`・タップで `GroupDetailSheet` を選択モードで開く |
| **D. 複数本・未開封 2 本以上** | 未開封 2 以上 | `<h3>` 直下に表示（最下部のエメラルド補助ラベルと分離） | 右上に `未開封N本` / `M/N選択`・タップで `GroupDetailSheet` を選択モードで開く |

※ 選択モード開始時に「開封済みのみ」フィルタが「未開封のみ」へ自動切替された場合も、`BottleGrid` には切替後フィルタ済みの `group.bottles` が渡されるため、相場目安は表示中の未開封ボトル群のみを対象として自動再計算される。

---

## 5. テスト方針

`AGENTS.md` §3 に厳密に従い、**恒常テストはドメインロジックのみ**を対象とする。**UI ソース文字列テスト（`BottleCard.tsx` のマークアップ文字列検査等）は作成せず、PR の完了条件にもしない。**

### 5.1 恒常テスト（Vitest：`tests/sortAndGroup.test.ts`）

`tests/sortAndGroup.test.ts` に `describe('summarizeGroupReferencePrice', ...)` を追加し、構造・不変条件ベースで以下を検証する。

1. **単一ボトル・価格あり**：`estimatedPriceYen: 4000` → `{ kind: 'single', priceYen: 4000 }`。
2. **複数ボトル・すべて同額**：`[4000, 4000]` → `{ kind: 'single', priceYen: 4000 }`。
3. **複数ボトル・値が異なる**：`[5000, 3200, 4000]` → `{ kind: 'range', minPriceYen: 3200, maxPriceYen: 5000 }`（入力順に依存しない最小・最大算出）。
4. **複数ボトル・一部のみ価格あり（同額）**：`[4000, null]` → `{ kind: 'single', priceYen: 4000 }`。
5. **複数ボトル・一部のみ価格あり（異額）**：`[4500, null, 3800, { estimatedPriceYen: null, fetchedDate: '2026-10-01' }]` → `{ kind: 'range', minPriceYen: 3800, maxPriceYen: 4500 }`。
6. **価格ありボトルが 0 本**：空配列 `[]`、全員 `referencePrice: null`、全員 `estimatedPriceYen: null` → いずれも `null`。
7. **購入価格と相場目安の分離（重要不変条件）**：
   - `purchasePriceYen: 3850` のみ設定（`referencePrice: null`）→ `null`。
   - `purchasePriceYen: 3850` と `estimatedPriceYen: 4000` の両方設定 → `{ kind: 'single', priceYen: 4000 }`（購入価格が混入しないこと）。
8. **境界値・防御的ガード**：
   - `estimatedPriceYen: 0` → `{ kind: 'single', priceYen: 0 }`。
   - `estimationBasis` が `'market'` / `'inferred'` / `undefined` で混在しても区別せず価格集計すること。
   - `deleted: true` のボトルは集計対象外になること。
   - `NaN` / `Infinity` / 負数が渡された場合も未設定として除外すること。
9. **`groupBottlesForDisplay` との連動**：
   - `SAMPLE_BOTTLES` の `groupBottlesForDisplay` 結果に対し、同額 2 本グループ（純米大吟醸 鳳凰）が `{ kind: 'single', priceYen: 4000 }`、価格未設定グループが `null` になること。
   - 状態絞り込み（例：未開封のみ）後の `group.bottles` に適用した場合、絞り込み後の個体群のみで集計されること。

### 5.2 コード確認・実機／ブラウザ目視確認（UI 品質担保）

実装 PR の受入確認で、以下をスマホ幅（2 列）および PC 幅（5 列）で目視確認する：

- 通常モードで、単一価格あり（`相場目安 ¥X`）・複数同額（`相場目安 ¥X`）・複数異額（`¥最小〜¥最大`）・価格なし（非表示）の 4 パターンが承認済み表示仕様どおりに表示されること。
- 複数本カードで「相場目安」と最下部の「全N本（タップして展開）」が上下・色ともに見分けやすく干渉しないこと。
- 選択モードへ切り替えた際にカード高さのガタつきがなく、A〜D の全 4 パターン（選択可／選択不可 `opacity-50`／複数本選択バッジ・補助ラベル）の見た目とタップ挙動が壊れていないこと。

### 5.3 標準検証コマンド

変更の完了条件として `npm run verify`（6 ステップすべて）の exit 0 を必須とする。

---

## 6. 実装の分割案（PR 単位）と設計条件チェックリスト

### 6.1 PR 分割案：**1 PR で完結（分割不要）**

| 項目 | 内容 |
| :--- | :--- |
| **推奨 PR 数** | **1 PR**（分割不要） |
| **ブランチ名案** | `feat/list-card-reference-price` |
| **ゲート区分** | **中**（`AGENTS.md` §4〜5：ChatGPT レビュー必須、再レビューは 1 回まで＋検証担当の独立検証で打ち止め可） |
| **対象ファイル** | 1. `src/domain/sortAndGroup.ts`（`GroupReferencePriceSummary` 型、`summarizeGroupReferencePrice` 関数追加）<br>2. `tests/sortAndGroup.test.ts`（恒常テスト追加）<br>3. `src/components/BottleCard.tsx`（相場目安の表示追加）<br>4. `docs/list-reference-price-design.md`（未マージの場合に同梱。マージ済みならステータス更新）<br>5. （必要に応じ）`README.md` の設計アーカイブ一覧・`docs/architecture.md` §5 の一覧説明への最小追記 |

#### 分割不要と判断した根拠

- 本番コードの変更は **2 ファイル・計約 45 行**（`sortAndGroup.ts` 約 30 行＋`BottleCard.tsx` 約 15 行）、テスト追加は **1 ファイル・約 100 行** と十分に小さく、1 PR で差分全体を一望する方がレビュー精度が高い。
- ドメイン関数だけ先に PR を切ると一時的に呼び出し元のない公開関数が残り、レビュー往復コストに対して分割の利益がない。
- 1 PR の単位で単独に `npm run verify` exit 0 を満たせる。
- 将来「グループ詳細シートや飲んだ記録への相場目安表示」「価格順ソート／絞り込み」等を行う場合は、本 PR には混ぜず別タスク・別 PR として切り出す。

---

### 6.2 PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装担当は下記のチェックリスト項目を独断で書き換えず、各項目に「対応箇所」「検証方法」（意図的に残した未対応／未決事項があればそれも）を明記して PR 本文に含めること。

- [ ] **承認済み表示仕様の厳守**: グループ内の価格設定済みの瓶がすべて同値なら `相場目安 ¥X`、異なる値なら `¥最小〜¥最大`、価格設定済みの瓶が 0 本なら非表示（DOM 未出力）になっていること
- [ ] **ドメイン純粋関数の配置と責務分離**: `src/domain/sortAndGroup.ts` に `summarizeGroupReferencePrice`（および `GroupReferencePriceSummary` 型）を追加し、`BottleGroup` インターフェースおよび `groupBottlesForDisplay` を変更していないこと
- [ ] **購入価格との完全分離**: `purchaseInfo.purchasePriceYen` を参照・フォールバックしていないこと
- [ ] **`BottleCard` のレイアウト整合**: 銘柄名 `<h3>` 直下（上ブロック内）に `mt-1 text-[11px] leading-tight text-stone-600 font-medium tabular-nums` 相当で配置し、写真エリア（`aspect-[3/4]` / `object-[50%_90%]`）・左上/右上バッジ・最下部補助ラベル（`text-amber-700` 等）・`min-h-touch`・2〜5 列レスポンシブに干渉しないこと
- [ ] **選択モードの挙動維持**: `selectionMode === true` でも相場目安が同じ位置に表示され（切替時レイアウトシフトなし）、単一トグル・選択不可（`disabled` / `opacity-50`）・複数本シート遷移・`aria-pressed` 等の既存挙動を一切壊していないこと
- [ ] **恒常テスト（ロジックのみ）**: `tests/sortAndGroup.test.ts` に単一・複数同額・複数異額・一部未設定・全未設定・購入価格非混入・0 円・`estimationBasis` 混在・`deleted`/非有限値ガード・`groupBottlesForDisplay` 連動のテストが追加されており、UI ソース文字列テストを含めていないこと
- [ ] **非対象ファイル不変**: `src/types/sake.ts`、`src/domain/validation.ts`、`src/domain/syncMerge.ts`、`src/storage/*`、`src/services/*`、`src/components/BottleGrid.tsx`、`src/components/GroupDetailSheet.tsx`、`src/components/BottleDetailModal.tsx`、`src/components/BottleHistoryList.tsx`、`src/App.tsx`、`gas/*`、`functions/*` に変更がないこと
- [ ] **標準検証**: `npm run verify`（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）が exit 0 であること

# 全体監査（2026-12-02）修正パッケージ 2 設計書（Gemini 相談プロンプトの軽量化とリトライ耐性）

- **作成日**: 2026-12-03
- **ステータス**: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）
- **対象ベースライン**: `main`（`a8780f3`、PR #72 マージ時点・第 1 パッケージ完了後）
- **参照元監査レポート**: [docs/codebase-audit-2026-12-02.md](codebase-audit-2026-12-02.md)（§3、PR #68）
- **参照正本**: [AGENTS.md](../../AGENTS.md) ／ [全体設計書](../architecture.md) ／ [要件定義書](../requirements.md)
- **開発ゲート区分（`AGENTS.md` §4）**: 全 3 PR とも **中**（取り込み JSON のデータ形式・同期プロトコル・保存先を変えず、失敗してもデータ損失がないため。ChatGPT レビュー必須・再レビュー 1 回まで）

---

## 0. 目的・対象範囲・絶対に維持すべき不変条件

### 0.1 目的と対象項目

2026-12-02 の全体監査レポート（PR #68）§3 で特定された Gemini 相談まわりのコスト・リトライ要因（Must 3 件・Should 3 件・Nit 1 件）および、プロンプト変更と同時に実施すべきテスト構造化（`C-Dev-S1`）を対象とし、**回答の正確さ・既存データ形式・互換性を一切損なわずに**、入力トークン削減（約 40〜65%）・出力トークン削減・不要な Web 検索／丸ごと再実行の抑止を実現する。

| 監査 ID | 重要度 | 概要 | 根拠箇所（`a8780f3`） | 割当 PR |
| :---: | :---: | :--- | :--- | :---: |
| **C-S2** | `Should` | JSON 抽出（本文 `[1]` 誤切り出し）と数値検証（`"15%"`/`"720ml"`/`"3,500"` 即エラー）による不要リトライ誘発 | `src/domain/geminiPrompt.ts:382-430, 527-561` | **PR 1** |
| **C-M2** | `Must` | `buildGeminiConsultationPrompt` の構造的肥大化（4,182 字）、編集モードでの配列出力矛盾、6 本一括時の出力膨張・7 本超過全損リスク | `src/domain/geminiPrompt.ts:102-202, 282-289, 443-449, 786-796`, `src/components/GeminiConsultSection.tsx:39-44, 75-82`, `src/components/GeminiBatchImportModal.tsx:243-250` | **PR 1** |
| **C-S3** | `Should` | 編集時の重い汎用相談セクション初期展開、複数枚写真前提の誘導、6 本以内事前案内の欠如 | `src/components/GeminiConsultSection.tsx:29, 148-191`, `src/components/PhotoManagerSection.tsx:64-66, 198`, `src/components/BottleFormModal.tsx:522-528` | **PR 1** |
| **C-M3** | `Must` | `explanationCorrection` で「流用禁止」の誤解説全文を毎回送信（トークン浪費＋アンカリング汚染）、既知 URL エコー要求、過剰 Web 検索、部分 `null` 即失敗 | `src/domain/explanationCorrection.ts:416-429, 441-442, 453-489, 495-560, 606-620` | **PR 2** |
| **C-S1** | `Should` | `referencePriceEstimate` の肥大化（1,641〜1,714 字）：無関係な `description` 禁止文混入、推定不可形式の二重定義、`fetchedDate` エコー | `src/domain/referencePriceEstimate.ts:116-177`, `src/domain/geminiPrompt.ts:102-109, 443-449` | **PR 2** |
| **C-M1** | `Must` | `foodPairingPrompt` で大規模在庫時に全未開封＋60 字味わい要約を上限なくダンプし 9k〜28k トークンへ膨張、行内重複・低寄与情報・出力上限未指定 | `src/domain/foodPairingPrompt.ts:24-25, 269-304, 349-361, 391-540, 632-654`, `src/components/FoodPairingConsultModal.tsx:408-426, 465-470` | **PR 3** |
| **C-N1** | `Nit` | `foodPairingPrompt` 固定テンプレート部（747 字）の重複文言 | `src/domain/foodPairingPrompt.ts:616-654` | **PR 3** |
| **C-Dev-S1** | `Should` | プロンプト日本語文面の部分一致アサーション（計 136 箇所）を、プロンプト変更に触れる範囲で構造・キー・不変条件ベースへ同時置き換え | `tests/{geminiImport,geminiBatchImport,explanationCorrection,referencePriceEstimate,foodPairingPrompt}.test.ts` | **PR 1〜3（各対象ファイルに同時適用）** |

### 0.2 絶対に維持すべき不変条件（変更禁止事項）

本パッケージの全 PR（PR 1〜PR 3）を通じて、以下を一切変更・弱体化してはならない。

1. **解説の正確さの原則は完全維持**:
   - ラベルの文字と信頼できる Web 情報（公式サイト・蔵元／蒸留所・正規輸入元・酒販店等）で裏付けが取れた事実のみを記述する原則を維持する。
   - 不確かな情報は推測で埋めず、属性値は `null`、解説文中は「不明」と明記する原則を維持する。
   - 宣伝文句・誇張禁止の事実ベース文体を維持する。
   - 出典（`sources`）保持を維持する。特に説明修正フローでは、ユーザーが渡した URL を `mergeSubmittedUrlsIntoSources` により必ず先頭に記録する保証を変えない。
2. **4 部構成と文字数目安の維持**:
   - `description` の 4 部構成（`summary`：①ひとことで／`tasteProfile`：②味わい／`background`：③背景／`servingSuggestion`：④飲み方）および 4 部合計 300〜500 字目安（不明点が多い場合は正確さ優先で短くてよい）を維持する。
   - 判定した種類以外の観点・用語を混ぜない原則（登録時）、および `CATEGORY_DESCRIPTION_AXES[category]` の 3 軸指示（説明修正時）を維持する。
3. **相場目安と購入価格の完全分離・プライバシー保護の維持**:
   - `referencePrice`（相場目安）と `purchaseInfo.purchasePriceYen`（購入価格）を完全に分離し続ける。
   - 相場目安のルール本体（税込整数・日本円のみ、容量違い混同禁止、優先 1 `"market"`、優先 2 `"inferred"`＋許可根拠 4 種 `(a)〜(d)`＋`note` 根拠明記、根拠なし時は無根拠推測禁止で `null`、推測価格を解説本文に書かない）を 1 つも削らない。
   - 説明修正・相場再推定・食事ペアリングの全プロンプトで、購入情報（価格・日付・場所）・感想メモ・（再推定時の）既存相場金額・（ペアリング時の）相場目安・背景・飲み方・出典・写真 ID・生 `openedDate` 文字列を一切含めないプライバシー＆アンカリング遮断を維持する。
   - 登録・編集相談 UI（`GeminiConsultSection`）における背景写り込み注意表示（`AGENTS.md` §6）をコピーボタン直上に維持する。
4. **取り込み JSON のデータ形式と後方互換性は完全維持**:
   - アプリが受け付ける JSON のフィールド名・型・意味（`GeminiImportPayload`、`SakeDescription`、`DescriptionSource`、`ReferencePriceInfo`、`cropBox`、`status: "ok" | "error"`、`errorCode`）を変えない。
   - **旧プロンプト由来の JSON 出力との 100% 後方互換**を維持する：
     - `cropBox`: オブジェクト形式 `{ ymin, xmin, ymax, xmax }` と配列形式 `[ymin, xmin, ymax, xmax]` の両方を受理。
     - `referencePrice.fetchedDate`: 明示指定された有効日付はそのまま採用、未指定（`undefined`/`null`）は当日日付で補完。
     - 相場再推定の失敗応答: `status: "error"`（`INSUFFICIENT_INFO` / `ESTIMATION_FAILED` / fail-closed）と `estimatedPriceYen: null`（`unestimable_null`）の両方を引き続き受理。
     - 説明修正の `sources`: 指定 URL が含まれていても・空配列でも・省略されても、従来どおり `submittedUrls` を先頭に重複排除して記録（タイトルがあれば引き継ぐ）。
5. **同期・保存・データ形式・外部 API ポリシーは完全不変**:
   - `src/types/sake.ts`、`src/domain/validation.ts`、`src/storage/*`、`src/services/*`、`src/hooks/*`、`gas/*`、`functions/*` は一切変更しない。
   - 外部 LLM API の直接呼び出し禁止（プロンプトコピー＋JSON 取り込み方式のみ）、ランタイム依存パッケージ追加禁止。
6. **検証とテスト方針の厳守**:
   - 各 PR ごとに `npm run verify`（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist`）が exit 0 であること。
   - `AGENTS.md` §3 に従い、UI ソース文字列テストは追加せず、プロンプト関連テストは日本語文面の完全一致アサーションを増やさず構造・キー・不変条件・エラーコード検証へ置き換える。

### 0.3 スコープ外（本パッケージに含めないもの）

- `C-Dev-N1`（履歴設計書の `docs/archive/` 分離）および監査レポート §2（ドキュメント正本同期）・§1 残項目（`R-S1` 等）。
- プロンプトの言語変更（英語化等）。画面・プロンプトとも日本語を維持し、意味を落とさず冗長性・重複・不要ペイロードのみを削減する。
- 食事ペアリングでの銘柄の無断足切り（上限件数で末尾銘柄を切り捨てる処理）。既存仕様どおり対象全銘柄を欠落なく含める前提を維持し、行単位の情報密度最適化と味わい要約の段階制御で圧縮する。

---

## 1. PR 分割案・実施順序・依存関係

対象項目を機能領域とファイル境界に沿って **全 3 PR** に分割する。変更ファイルの重複をゼロに保ち、共通パーサー・共通相場ルールを扱う PR 1 を先行させる。

```mermaid
flowchart LR
  PR1["PR 1（ゲート: 中）\nC-S2 + C-M2 + C-S3 + C-Dev-S1\nJSON抽出・数値正規化堅牢化\n登録/編集プロンプト軽量化＆UI導線"]
  PR2["PR 2（ゲート: 中）\nC-M3 + C-S1 + C-Dev-S1\nURL説明修正の誤解説送信廃止\n相場再推定プロンプト圧縮"]
  PR3["PR 3（ゲート: 中）\nC-M1 + C-N1 + C-Dev-S1\n食事ペアリング大規模在庫圧縮\n＆固定テンプレート整理"]

  PR1 -->|"共通ルール・抽出関数・fetchedDate補完を継承"| PR2
  PR1 -. "独立（ファイル非重複）" .-> PR3
```

| 順序 | PR | 対象項目 | 主な変更ファイル（予定） | 他 PR との依存・競合 | 推奨ゲート（`AGENTS.md` §4） |
| :-: | :--- | :--- | :--- | :--- | :---: |
| **1** | **PR 1** | `C-S2`, `C-M2`, `C-S3`（＋`C-Dev-S1` 部分） | `src/domain/geminiPrompt.ts`, `src/components/GeminiConsultSection.tsx`, `src/components/GeminiBatchImportModal.tsx`, `src/components/PhotoManagerSection.tsx`（任意・最小文言のみ）, `tests/geminiImport.test.ts`, `tests/geminiBatchImport.test.ts` | なし（先行実施） | **中** |
| **2** | **PR 2** | `C-M3`, `C-S1`（＋`C-Dev-S1` 部分） | `src/domain/explanationCorrection.ts`, `src/domain/referencePriceEstimate.ts`, `src/components/ExplanationCorrectionModal.tsx`（任意・最小）, `src/components/ReferencePriceEstimateModal.tsx`（任意・最小）, `tests/explanationCorrection.test.ts`, `tests/referencePriceEstimate.test.ts` | PR 1 の `REFERENCE_PRICE_PROMPT_RULES`・`extractJsonFromText`・`normalizeReferencePriceFields`・`parseEstimatedPriceYen` 改善を前提とする（ファイル競合なし） | **中** |
| **3** | **PR 3** | `C-M1`, `C-N1`（＋`C-Dev-S1` 部分） | `src/domain/foodPairingPrompt.ts`, `src/components/FoodPairingConsultModal.tsx`, `tests/foodPairingPrompt.test.ts` | PR 1・PR 2 と変更ファイル完全非重複 | **中** |

### 分割理由

1. **共通基盤（PR 1）→ 個別ウィザード（PR 2）の自然な依存順序**: `REFERENCE_PRICE_PROMPT_RULES`、`extractJsonFromText`、`parseEstimatedPriceYen`、`normalizeReferencePriceFields` はすべて `src/domain/geminiPrompt.ts` に集約され、`geminiStepFlow.ts`・`explanationCorrection.ts`・`referencePriceEstimate.ts` から共有されている。PR 1 で共通層を先に整えることで、PR 2 は純粋に 2 つの専用ウィザードのプロンプトとバリデーションのみに集中できる。
2. **PR 3（ペアリング相談）の完全独立**: `foodPairingPrompt.ts` と `FoodPairingConsultModal.tsx` は他フローとファイル共有がなく、大規模在庫圧縮のルール設計・行フォーマット変更・テスト構造化を独立してレビューできる。
3. **1 PR のレビュー負荷を最小化**: 各 PR は 2〜4 ソースファイル＋2 テストファイル以内に収まり、PR ごとに削減文字数・リトライ耐性・不変条件を明確に検証できる。

---

## 2. PR 1 詳細設計：共通パーサー堅牢化（`C-S2`）＋ 登録・編集相談プロンプト軽量化（`C-M2`）＋ UI 導線改善（`C-S3`）

### 2.1 `C-S2`: JSON 抽出の堅牢化と数値文字列の安全な正規化・警告救済

#### (1) `extractJsonFromText(rawText: string): string`（`src/domain/geminiPrompt.ts:382-412`）

**現状の課題**:
- コードブロックがない応答で本文に脚注 `[1]` があると、`firstBracket < firstBrace`（`L396`）により `[1] ... ]` を切り出して `JSON.parse` 失敗となる。
- 複数コードブロックを含む応答で先頭ブロックが JSON でない場合、後続の有効な `json` ブロックを拾えない。

**変更仕様**:
1. **コードフェンス候補の優先探索**:
   - `rawText.trim()` からすべてのフェンスブロック（```` ```(?:json)?\s*([\s\S]*?)\s*``` ````、グローバル走査）を抽出し、`json` ラベル付きとラベルなしに分類する。
   - まず `json` ラベル付きブロックの中で `JSON.parse` が成功する最初のブロックを返す。
   - なければ全ブロックの中で `JSON.parse` が成功する最初のブロックを返す。
   - すべてのフェンスブロックが構文不正な場合は、最初のフェンスブロックの中身をそのまま返す（呼び出し元の `JSON.parse` で従来どおり構文エラー）。
2. **フェンスなし応答からの括弧バランス探索（脚注 `[1]` 耐性）**:
   - フェンスがない場合、文字列を先頭からスキャンし、`{` または `[` を起点として**JSON 文字列リテラル（`"..."` および `\"` エスケープ）を考慮した括弧深さバランス走査**で対応する閉じ括弧 `}` / `]` までの候補スライスを取得する（性能保護のため最大候補試行回数に上限を設ける。例: 64 候補）。
   - 抽出した候補を `JSON.parse` で検証し、次の優先順で採用する：
     - **優先度 1（本体 JSON）**: プレーンオブジェクト（`typeof v === 'object' && v !== null && !Array.isArray(v)`）、または空配列・少なくとも 1 要素がプレーンオブジェクトである配列（`Array.isArray(v) && (v.length === 0 || v.some(isPlainObject))`）。
       - これにより、本文中の脚注 `[1]`・`[2]` や文字列タグ `["注"]` のようなプリミティブ配列は**優先度 1 から除外**され、後続の本体 `{ "name": ..., "sources": [...] }` や `[ { "name": ... } ]` を正確に抽出できる。
     - **優先度 2（フォールバック）**: 優先度 1 が 1 件も見つからない場合は、最初に見つかった構文妥当な候補を返し、それも見つからない場合（末尾途切れ等）は従来の `firstBracket` / `firstBrace` スライスを返して呼び出し元の構文エラーへ委ねる。
   - `src/domain/geminiStepFlow.ts:71` も `extractJsonFromText` を共有しているため、説明修正・相場再推定の両フローも自動的に同じ耐性を得る。

#### (2) 数値文字列の安全な正規化＋警告救済（`src/domain/geminiPrompt.ts:417-430, 527-561`）

**現状の課題**:
- `abv` に `"15%"` / `"15.0"`、`volumeMl` に `"720ml"` / `"720"`、`estimatedPriceYen` に `"3,500"` / `"¥3,500円"` が出力されただけで即ハードエラーとなり、抽出結果全体が破棄される。

**変更仕様（誤変換ゼロの厳格なホワイトリスト正規化）**:
- `null` / `undefined` → 従来どおり `null`（警告なし）。
- `typeof val === 'number'` → 従来どおり有限数・範囲チェック（警告なし）。
- **真偽値・オブジェクト・配列・NaN・Infinity** → **無条件でエラー拒否**（暗黙変換禁止）。
- `typeof val === 'string'` → 前後空白除去後、以下の厳格な正規表現に**完全一致**し、かつ数値範囲を満たす単一値のみを数値へ正規化し、**必ず 1 件の警告を追加**する。範囲表記（`"3000〜4000"`・`"15-16%"`）、曖昧表記（`"約3500円"`・`"不明"`）、外貨表記（`"$50"`）、換算を伴う別単位（`"0.72L"`・`"1.8L"`）、負数、範囲外、空文字は**すべてエラー拒否**とする：
  - **`abv`（度数）**: `/^(\d+(?:\.\d+)?)\s*(?:%|％|度)?$/` に一致し、`0 <= num <= 100` なら `num` を採用＋警告。
  - **`volumeMl`（容量）**: `/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:ml|ｍｌ)?$/i` に一致し、カンマ除去後の `Math.round(num) >= 1` なら丸め整数を採用＋警告。
  - **`estimatedPriceYen`（相場目安）**: `parseEstimatedPriceYen` を拡張し、戻り値型を `{ valid: true; value: number | null; warning?: string } | { valid: false; error: string }` とする（`warning` は任意のため既存呼び出しと後方互換）。`/^(?:[¥￥]\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:円)?$/` に一致し、カンマ除去後の `num >= 0` なら `Math.round(num)` を採用＋`warning` 返却。
    - `validateSingleGeminiItem`（`L555-560`）は `priceRes.warning` があれば `warnings` 配列へ追加する。
    - `parseAndValidateReferencePriceEstimateJson`（PR 2 側だが `parseEstimatedPriceYen` の型互換により PR 1 時点でも破壊しない。PR 2 で `priceRes.warning` を `proposal.warnings` へ合流させる）。
- **プロンプト側の明示**: `buildGeminiConsultationPrompt` に「数値項目（`abv`・`volumeMl`・`estimatedPriceYen`）は単位・カンマ・引用符なしの数値型または `null`」を 1 行で明記し、そもそも文字列数値が出にくいようにする。

### 2.2 `C-M2`: `buildGeminiConsultationPrompt` の軽量化・編集モード矛盾解消・一括出力圧縮と全損回避

#### (1) `REFERENCE_PRICE_PROMPT_RULES` の軽量化と `description` 禁止文の分離（`src/domain/geminiPrompt.ts:102-109`）

- 現行 868 字を、**意味・優先順位・4 つの許可根拠・null 条件を一切削らずに約 380〜450 字へ圧縮**する。
- 末尾の「解説本文（`description`）には書かないでください」を `REFERENCE_PRICE_PROMPT_RULES` から分離し、`buildGeminiConsultationPrompt` 側の原則へ統合する（これにより `referencePriceEstimate.ts` への無関係な文言混入も解消される）。
- 必須保持要素：
  - 税込目安の整数・日本円のみ（数値型または `null`）、容量（`volumeMl`）違い混同禁止
  - 優先 1（`"market"`）: 同一商品・同一容量の国内販売情報（酒販店・公式通販・国内 EC）
  - 優先 2（`"inferred"`）: 国内販売情報がない場合のみ、根拠 `(a)` メーカー希望小売価格（定価・税込換算）、`(b)` 同一銘柄の別容量換算、`(c)` 同生産者同格品または同格・同容量の類似銘柄の国内相場、`(d)` 海外公式・現地価格の国内税込換算 のいずれかがある場合に限り推測可。`note` に容量と根拠を 20〜40 字程度で明記
  - 推測禁止: 銘柄・格付け・容量が特定できず `(a)〜(d)` が成り立たない場合は `estimatedPriceYen: null`、`estimationBasis: null`（または省略）
- export 定数名 `REFERENCE_PRICE_PROMPT_RULES` は維持する。

#### (2) `buildGeminiConsultationPrompt` の `allowBatch?: boolean` 導入と重複整理（`src/domain/geminiPrompt.ts:128-202`）

- シグネチャ（既存 `{ todayDate?: string }` と完全後方互換）:
  ```ts
  export function buildGeminiConsultationPrompt(options: {
    todayDate?: string;
    allowBatch?: boolean;
  } = {}): string
  ```
- **デフォルト値**: `allowBatch = false`（単体登録・編集モード既定）。
  - `allowBatch === false`:
    - 複数本ルール・`cropBox` 指示（現行 409 字）を**一切含めない**。
    - 「必ず単一の JSON オブジェクト `{ ... }` のみ（配列にしない）を出力」と明示し、背景に他ボトルが写り込んでも配列出力で編集モード拒否・全損にならないようにする。
  - `allowBatch === true`（集合写真一括モード）:
    - 簡潔な複数本ルールを追加：左（または上）から最大 `MAX_GEMINI_BATCH_SIZE`（6）本までを JSON 配列 `[ {...}, ... ]` で出力（7 本以上写っている場合は手前・主要な 6 本のみ）。
    - `cropBox` は既存パーサーが受理済みの簡潔な 4 要素配列 `[ymin, xmin, ymax, xmax]`（0〜1000 整数、ボトル全体）で指定（オブジェクト形式もパーサーは引き続き受理）。
    - 出力途切れ防止のため「インデントなしのコンパクトな JSON（または最小空白）で出力可」と明記し、インデント空白の約 15%（約 410〜468 出力トークン）を削減する。
- **重複整理（4,182 字 → 単体約 1,900〜2,250 字 / 一括約 2,200〜2,550 字）**:
  1. **4 部解説の 3 重記載を 1 箇所へ集約**: 原則内に 4 部構成（①ひとことで ②味わい ③背景 ④飲み方、4 部合計 300〜500 字目安・不明点が多い場合は正確さ優先で短くてよい・判定した種類にふさわしい専門観点で他種類の用語を混ぜない）を簡潔にまとめ、見本 JSON の `description` 値は短いプレースホルダー（そのまま `parseAndValidateGeminiJson` に通る有効文字列）にする。
  2. **12 種類列挙の 2 重記載を解消**: `buildCategoryAttributesPromptGuide()` の行見出し（全 12 種が `SAKE_CATEGORIES` 順で出現）を 12 種類の唯一の定義一覧として参照させ、原則側では種類判定の中立原則と 3 分類ルール（発泡性ワイン→`スパークリングワイン`、梅酒・果実リキュール→`梅酒・果実酒`、テキーラ・ラム・紹興酒等→`その他`）のみを記載する。
     - ※`buildCategoryAttributesPromptGuide()` 自体は現行どおり `SAKE_CATEGORIES` 全 12 種と `CATEGORY_ATTRIBUTE_DEFS` 全キー・`promptHint ?? label` を出力する（行見出し形式 `- 日本酒: ...` を維持）。
  3. **JSON のみ・コメント禁止の重複統合**: 冒頭 1 箇所へ統合（挨拶・補足文・`/* */`・`//` 禁止、純粋な JSON コードブロック 1 つのみ）。
  4. **冒頭の写真表現の適正化**: 「添付した写真（ラベル等）」へ簡潔化し、複数枚必須と誤解されない表現にする。
  5. **`fetchedDate` エコー要求の削除**: 見本 JSON の `referencePrice` から `"fetchedDate": "${today}"` を削除する（次項の無警告補完と連動）。見本 JSON 全体が引き続き `extractJsonFromText` → `JSON.parse` → `parseAndValidateGeminiJson` を**警告 0 件で通過すること**をテストで保証する。

#### (3) `fetchedDate` 未指定時の無警告補完（`src/domain/geminiPrompt.ts:443-449`）

- `normalizeReferencePriceFields` における `fetchedDate` の扱いを次のように明確化する：
  - `typeof r['fetchedDate'] === 'string' && isValidCalendarDate(r['fetchedDate'].trim())`: そのまま採用（警告なし・既存互換）。
  - `r['fetchedDate'] === undefined || r['fetchedDate'] === null`（省略または `null`）: `estPrice !== null` の場合はアプリ既知の `today` で**警告なし**に補完する。
  - 上記以外（空文字・不正日付文字列 `"2026-99-99"`・非文字列 `12345` 等）: `estPrice !== null` の場合は `today` で補完し、**従来どおり警告を出力**する（破損データの可視性を維持）。

#### (4) 6 本超過配列の全損回避（`src/domain/geminiPrompt.ts:786-796`, `src/components/GeminiBatchImportModal.tsx`）

- **ドメイン層（`parseAndValidateGeminiBatchJson`）**:
  - `parsed.length > MAX_GEMINI_BATCH_SIZE` のとき、全体エラー（`globalErrors`）で全件破棄する代わりに、先頭 `MAX_GEMINI_BATCH_SIZE`（6）件をスライスして通常の個別 2 段階検証を行う。
  - `totalCount` は対象件数（`6`）、`items` は先頭 6 件、`globalErrors` は `[]`、`globalWarnings` に 1 件の警告（元の検出件数 `parsed.length` と先頭 6 本のみ取り込む旨・残りは別途取り込む案内）を格納する。
- **UI 層（`GeminiBatchImportModal.tsx`）**:
  - `batchResult.globalWarnings.length > 0` の場合、スクロールボディ上部（`submitError` の直下）に琥珀色（amber）の注意バナーで `globalWarnings` を表示し、7 本目以降が除外された事実をユーザーが確実に認識できるようにする。

### 2.3 `C-S3`: UI 導線と写真添付ヒントの改善

1. **`src/components/GeminiConsultSection.tsx`**:
   - **編集モード初期折りたたみ**:
     - `isOpen` の初期値を `useState<boolean>(!isEditing)` とし、`useEffect` で `isEditing` 変化時も `setIsOpen(!isEditing)`・`setAllowBatch(false)` へ同期する。
     - 編集モード（`isEditing === true`）時は、詳細画面・フォーム内に軽量の専用機能（「URLから説明を修正」「相場目安を再推定」）がある旨をヘッダー副題または展開時上部で 1 行案内する。
   - **新規登録モードの単体／複数一括切替**:
     - `!isEditing` のときのみ、コピーボタンの上部に「1本（標準）」/「複数本まとめて（最大6本）」の切替ボタン（`min-h-touch`、`aria-pressed` 付き）を表示する（初期値 `allowBatch = false`）。
     - `handleCopyPrompt` は `buildGeminiConsultationPrompt({ todayDate: today, allowBatch: !isEditing && allowBatch })` を呼び出す。
     - `isEditing === true` のときは切替非表示・常に `allowBatch: false`。
   - **写真添付＆上限の 1 行ガイド**:
     - 必須要件である背景写り込み注意表示（`L159-161`）はコピーボタン直上にそのまま維持する。
     - その近傍にモードに応じた短い 1 行ヒントを添える：
       - 単体モード時: 「まずは正面ラベル 1 枚で OK（読み取れない場合のみ裏ラベルを追加）」
       - 複数一括モード時: 「集合写真は 6 本以内を目安にしてください（7 本以上は先頭 6 本のみ取り込み対象）」
2. **`src/components/PhotoManagerSection.tsx`（最小・任意調整）**:
   - `L65`・`L198` はアプリ内保存用写真の説明だが、「ラベル正面など（必要に応じて裏ラベル・箱も追加可）」のように複数枚必須に見えない柔らかな表現へ整える（写真上限 3 枚や機能挙動は一切変えない）。

### 2.4 PR 1 テスト＆`C-Dev-S1` 構造化計画

- **`tests/geminiImport.test.ts`**:
  - `buildGeminiConsultationPrompt` の日本語フレーズ完全一致アサーション（`L44-63, 116-124, 132-133`）を、以下に置き換える：
    - 全 12 カテゴリ名（`SAKE_CATEGORIES`）・`CATEGORY_ATTRIBUTE_DEFS` 全属性キー・`REFERENCE_PRICE_PROMPT_RULES` 参照・必須 JSON キー（`name`, `category`, `abv`, `volumeMl`, `categoryAttributes`, `description`, `summary`, `tasteProfile`, `background`, `servingSuggestion`, `sources`, `referencePrice`, `estimatedPriceYen`, `estimationBasis`, `note`）・値リテラル（`"market"`, `"inferred"`, `null`）の含有検証。
    - 見本 JSON が `extractJsonFromText` → `JSON.parse` → `parseAndValidateGeminiJson` を**警告 0 件**で通過すること（かつ `fetchedDate` が当日補完されること）。
    - `allowBatch: false`（既定）で `cropBox` 非含有、`allowBatch: true` で `cropBox`・`MAX_GEMINI_BATCH_SIZE` 含有。
    - 特定種類ヒント・他種類 `CATEGORY_DESCRIPTION_AXES` の非含有。
    - プロンプト文字数が目標上限（単体 2,400 字以下、一括 2,700 字以下）に収まること。
  - `extractJsonFromText` の新規恒常テスト：脚注 `[1]` 混入のフェンスなしオブジェクト、複数コードブロック（非 JSON 先行＋`json` ブロック後続）、配列＋末尾脚注 `[1]`、空配列 `[]`、途切れ JSON でのエラー維持。
  - 数値文字列正規化の新規恒常テスト：
    - 正規化＋警告受理: `abv: "15%"` / `"15.5度"` / `"15.0"`、`volumeMl: "720ml"` / `"1,800ml"` / `"720"`、`estimatedPriceYen: "3,500"` / `"¥3,500円"` / `"3500"`。
    - 厳格エラー拒否: 真偽値（`true`/`false`）、非数値（`"不明"`/`"abc"`/`""`）、レンジ（`"3000〜4000"`/`"15-16%"`）、外貨（`"$50"`）、別単位（`"1.8L"`）、負数・範囲外（`abv: "120%"`, `volumeMl: "-500"`, `volumeMl: "0.4"`）。
  - `fetchedDate` テスト更新：未指定（省略/`null`）は警告なしで当日補完、不正日付文字列は警告付きで当日補完。
- **`tests/geminiBatchImport.test.ts`**:
  - `L659-665` を `{ allowBatch: true }` での `cropBox`・`MAX_GEMINI_BATCH_SIZE` 含有、および既定（`allowBatch: false`）での非含有検証へ構造化。
  - `L317-327`（7 件以上の配列テスト）を、先頭 6 本受理（`totalCount: 6`, `validCount: 6`, `globalErrors: []`, `globalWarnings.length === 1`）＋7 本目以降除外の検証へ更新。

### 2.5 PR 1 完了条件・設計条件チェックリスト

- **完了条件**:
  - `npm run verify`（6 ステップ）exit 0
  - ChatGPT レビュー通過（ゲート: **中**、再レビューは 1 回まで）
- **PR 本文用 設計条件チェックリスト**:
  - [ ] `extractJsonFromText` が複数コードブロックの `json` 優先抽出およびフェンスなし応答の括弧バランス探索に対応し、本文中の脚注 `[1]` 等で誤切り出ししないこと（恒常テストで確認済み）
  - [ ] `abv`・`volumeMl`・`estimatedPriceYen`（`parseEstimatedPriceYen`）が単位・カンマ付きの単一数値文字列を警告付きで正規化受理しつつ、真偽値・非数値・レンジ表記・外貨・別単位・範囲外を厳格にエラー拒否すること（恒常テストで確認済み）
  - [ ] `REFERENCE_PRICE_PROMPT_RULES` から `description` 禁止文を分離して簡潔化（意味・優先順位・4根拠 `(a)〜(d)`・`null` 条件は全維持）し、`normalizeReferencePriceFields` で `fetchedDate` 未指定時は無警告補完・不正日付時は警告付き補完としていること
  - [ ] `buildGeminiConsultationPrompt` に `allowBatch?: boolean`（既定 `false`）を導入し、重複整理・見本短縮により単体 2,400 字以下・一括 2,700 字以下に軽量化しつつ、正確さの原則・4部構成・12種類全属性キー・見本 JSON の無警告パース通過を維持していること
  - [ ] `parseAndValidateGeminiBatchJson` が 7 本以上の配列を全損エラーにせず先頭 6 本のみ検証＋`globalWarnings` 返却とし、`GeminiBatchImportModal.tsx` が `globalWarnings` を表示すること
  - [ ] `GeminiConsultSection.tsx` が `isEditing === true` で初期折りたたみ・常に `allowBatch: false` とし、新規登録時は単体／複数一括を切り替えられ、背景写り込み注意表示を維持したうえで正面 1 枚／6 本以内の短いガイドを表示すること
  - [ ] `tests/geminiImport.test.ts`・`tests/geminiBatchImport.test.ts` のプロンプト文面テストを構造・キー・不変条件ベースへ置き換え、UI ソース文字列テストを増やしていないこと
  - [ ] 取り込み JSON のデータ形式・同期処理・ストレージ層・`gas/Code.gs` に変更がなく、`npm run verify` が exit 0 であること

---

## 3. PR 2 詳細設計：URL 説明修正の軽量化・リトライ耐性（`C-M3`）＋ 相場目安再推定の軽量化（`C-S1`）

### 3.1 `C-M3`: `explanationCorrection` のアンカリング排除・軽量化・部分 `null` 救済

#### (1) プロンプト軽量化とアンカリング排除（`src/domain/explanationCorrection.ts:376-490`）

1. **`【現在の解説】` セクションと原則 2 の完全廃止**:
   - `currentDesc` / `currentLines`（`L416-429`）、`【現在の解説（誤りが含まれる可能性があるため流用禁止）】`（`L441-442`）、原則 2（`L454`）を削除する。
   - 冒頭文を「指定する情報源 URL の内容をもとに、対象のお酒の 4 部構成解説を作成してください。」へ中立・簡潔化する（説明未登録からの新規作成時にも不自然な「誤りがあるため」が出なくなる）。
   - ※`ExplanationCorrectionTarget` の `description`・`sources` フィールドと `toExplanationCorrectionTarget` は Step 3 比較表示（`diffSakeDescriptions`）に必須のため**一切変更しない**（`referencePriceEstimate.ts:40` と同じく比較専用フィールドとして維持し、プロンプト本文には出力しない）。
   - ユーザー任意の `correctionNote`（最大 200 字）は現行どおり `【対象のお酒】` 内に含める。
2. **不要な追加 Web 検索の抑制と指定 URL の `sources` エコー不要化**:
   - 情報源参照ルール：「まず指定された情報源 URL の内容を読み取り、記載された事実のみから解説を作成してください。指定 URL だけで裏付けが不足する項目がある場合のみ、公式サイト・蔵元／蒸留所・正規輸入元等の信頼できる Web 情報で補足してください。」
   - `sources` ルール：「指定された情報源 URL はアプリ側で自動記録するため、`sources` には補足で追加参照した URL がある場合のみ記載してください（指定 URL のみで足りた場合は空配列 `[]` で構いません）。」
   - クライアント側の `mergeSubmittedUrlsIntoSources`（`L495-560`）は既に `sources: []` や省略時でも `submittedUrls` を先頭に確実に記録し、Gemini が指定 URL にタイトルを付けて返してきた場合もタイトルを引き継ぐため、**パーサーの出典マージ仕様は不変で完全互換**。
3. **テンプレート重複整理**:
   - `CATEGORY_DESCRIPTION_AXES[target.category]` の 3 軸（`tasteAxis` / `backgroundAxis` / `servingAxis`）、4 部構成・`300〜500` 字目安（不明点が多い場合は正確さ優先で短くてよい）、不確か時は「不明」明記、宣伝文句・誇張禁止、失敗時 4 エラーコード（`URL_FETCH_FAILED`, `CONTENT_MISMATCH`, `INSUFFICIENT_INFO`, `GENERATION_FAILED`）はすべて保持しつつ、記述軸とフォーマット見本内の重複説明を削る。
   - 目標文字数: 既存説明あり/なしを問わず（修正メモなし・URL 1 件時）**約 1,000〜1,250 字**（既存説明 400 字あり時比で約 45〜52% 削減）。

#### (2) バリデータの部分 `null` / 欠落の警告付き救済（`src/domain/explanationCorrection.ts:606-657`）

- **現状**: `L606-620` で `typeof rawDesc[key] !== 'string'` のとき即 `invalid_schema` 失敗（`null` やキー欠落でも即失敗）。
- **変更仕様**:
  - 4 部キー（`summary`, `tasteProfile`, `background`, `servingSuggestion`）それぞれについて：
    - `typeof rawDesc[key] === 'string'` → `trim()` して採用。
    - `rawDesc[key] === null || rawDesc[key] === undefined` → `''`（空文字）として救済。
    - 上記以外の型（数値・真偽値・配列・オブジェクト等）→ **従来どおり `invalid_schema` で失敗**。
  - 救済後に全 4 部が空なら従来どおり `invalid_schema` 失敗（`L629-644`）、一部が空（元から `''` または `null`/欠落から救済）なら既存の「解説の 4 部のうち一部が空欄です」警告（`L648-657`）を付与して成功（Step 3 比較画面でユーザーが確認した上で反映判断できる）。
  - 登録側（`geminiPrompt.ts:598-608`）の寛容度と一貫しつつ、非文字列型の破壊データは引き続き確実に拒否する。

### 3.2 `C-S1`: `referencePriceEstimate` の軽量化（推定不可形式一本化・`fetchedDate` 省略・フォーマット圧縮）

#### (1) プロンプト軽量化（`src/domain/referencePriceEstimate.ts:116-177`）

1. **無関係ルールの不在確認**: PR 1 で `REFERENCE_PRICE_PROMPT_RULES` から `description` 禁止文を分離済みのため、そのまま組み込むだけで無関係文言が消える。
2. **推定不可出力形式の `estimatedPriceYen: null` 一本化**:
   - `REFERENCE_PRICE_PROMPT_RULES` がすでに「根拠がない場合は `estimatedPriceYen: null`、`estimationBasis: null`（または省略）」と定めており、`parseAndValidateReferencePriceEstimateJson`（`L252-268`）も `unestimable_null` として安全処理（現在値不変＋琥珀色案内）を実装済み。
   - よってプロンプト本文から重複・競合していた `【推定不可時JSONフォーマット】` ブロック（`L168-176`、約 220 字）を削除し、「根拠がなく推定できない場合は `estimatedPriceYen` を `null`、`note` に理由を簡潔に記載してください」の 1 文へ一本化する。
   - **重要（後方互換）**: パーサー側の `parseGeminiResponseEnvelope` による `status: "error"`（`INSUFFICIENT_INFO` / `ESTIMATION_FAILED` / fail-closed）の受理・分類ロジックは **1 行も削除せず完全維持**する。
3. **`fetchedDate` エコー要求の削除とフォーマット 1 行化**:
   - 成功時 JSON フォーマット見本から `"fetchedDate": "${today}"` を削除し、簡潔な構造へ圧縮する（`options.todayDate` は型後方互換のため残す）。
   - `volumeMl === null` 時の注記も重複を削り簡潔化する（「未登録（標準流通容量を前提とする場合は `note` に容量明記、容量特定不可なら `estimatedPriceYen: null`）」）。
   - 目標文字数: 容量あり **約 700〜850 字**、容量未登録 **約 750〜900 字**（現行 1,641〜1,714 字から **約 50% 削減**）。

#### (2) パーサー警告合流（`src/domain/referencePriceEstimate.ts:239-290`）

- PR 1 で `parseEstimatedPriceYen` が返す任意の `warning`（文字列価格の正規化警告）を `proposal.warnings` の先頭へ合流させ、Step 3 の「確認事項」欄に正しく表示されるようにする。

#### (3) モーダル UI の最小調整（任意）

- `src/components/ReferencePriceEstimateModal.tsx:199` の `jsonInputPlaceholder` から `"fetchedDate"` 行を削除して新プロンプトの見本と揃える。
- `ExplanationCorrectionModal.tsx` / `ReferencePriceEstimateModal.tsx` の Step 1 注記に、必要であれば「軽量な単発タスクのため高速モデルでも十分利用できます」程度の 1 文を添える（レイアウト・操作フローは変えない）。

### 3.3 PR 2 テスト＆`C-Dev-S1` 構造化計画

- **`tests/explanationCorrection.test.ts`**:
  - `buildExplanationCorrectionPrompt` の文面テスト（`L178-233`）を以下に構造化・更新する：
    - 対象ボトル公開情報・指定 URL・`CATEGORY_DESCRIPTION_AXES[category]` の 3 軸・全 4 エラーコード（`EXPLANATION_CORRECTION_ERROR_CODES`）・必須 JSON キー（`status`, `description`, `summary`, `tasteProfile`, `background`, `servingSuggestion`, `sources`）の存在検証。
    - **アンカリング遮断検証（新規必須）**: `sampleSakeBottle.description` の既存 4 部テキストおよび「未登録」の 4 行ダンプがプロンプトに**一切含まれないこと**を明示的に検証する。
    - プライバシー遮断検証（購入情報・感想メモ非含有）を維持。
    - プロンプト文字数が目標上限（URL 1 件・メモなしで 1,350 字以下）に収まること。
  - バリデータ新規テスト：4 部の一部が `null` またはキー欠落の JSON を警告付きで受理すること、全 4 部 `null`/空は `invalid_schema` 失敗すること、非文字列（`tasteProfile: 123` 等）は引き続き `invalid_schema` 失敗すること。
- **`tests/referencePriceEstimate.test.ts`**:
  - `buildReferencePriceEstimatePrompt` の文面テスト（`L80-118`）を以下に構造化・更新する：
    - 対象公開情報・`REFERENCE_PRICE_PROMPT_RULES`・必須 JSON キー（`status`, `referencePrice`, `estimatedPriceYen`, `estimationBasis`, `note`）の存在検証。
    - `description` 禁止文、購入情報、感想メモ、既存相場金額（`4567`・`720ml 旧市場目安`）が一切含まれないこと。
    - プロンプト内の見本 JSON が `parseAndValidateReferencePriceEstimateJson` を警告 0 件で通過し、`fetchedDate` が `todayDate` で補完されること。
    - プロンプト文字数が目標上限（容量あり 950 字以下、容量未登録 1,000 字以下）に収まること。
  - バリデータテスト更新：
    - `fetchedDate` 未指定時は警告なしで当日補完、不正日付時は警告付きで当日補完。
    - 単一数値文字列価格（`"3,500"` / `"¥3,500円"`）は警告付き正規化受理、真偽値・負数・レンジ・外貨・非数値文字列は引き続き `invalid_schema` 拒否。
    - `status: "error"`（`INSUFFICIENT_INFO` / `ESTIMATION_FAILED` / fail-closed）および `estimatedPriceYen: null`（`unestimable_null`）の後方互換テストを全件維持。

### 3.4 PR 2 完了条件・設計条件チェックリスト

- **完了条件**:
  - `npm run verify`（6 ステップ）exit 0
  - ChatGPT レビュー通過（ゲート: **中**、再レビューは 1 回まで）
- **PR 本文用 設計条件チェックリスト**:
  - [ ] `buildExplanationCorrectionPrompt` から `【現在の解説】` セクションと原則 2 を廃止し、既存解説文（および未登録時の 4 行ダンプ）がプロンプトへ一切送信されないこと（`ExplanationCorrectionTarget.description` は比較表示用に維持）
  - [ ] `buildExplanationCorrectionPrompt` が指定 URL を主情報源とし追加 Web 検索を不足時のみに限定、`sources` の指定 URL エコーを不要化（`mergeSubmittedUrlsIntoSources` の先頭記録保証は不変）しつつ、正確さの原則・4部構成・`CATEGORY_DESCRIPTION_AXES` 3 軸・失敗時 4 エラーコードを維持し、基本プロンプト 1,350 字以下に軽量化していること
  - [ ] `parseAndValidateExplanationCorrectionJson` が 4 部解説キーの部分 `null`／欠落を空文字＋警告で救済し、全 4 部空欄および非文字列型（数値・真偽値・オブジェクト等）は従来どおり `invalid_schema` で失敗扱いすること
  - [ ] `buildReferencePriceEstimatePrompt` に無関係な `description` 禁止文が含まれず、推定不可指示を `estimatedPriceYen: null` に一本化・`fetchedDate` エコー削除・フォーマット簡潔化により容量あり 950 字以下へ軽量化しつつ、パーサー側の `status: "error"` および `estimatedPriceYen: null` 両方の後方互換と `parseEstimatedPriceYen` 警告合流を維持していること
  - [ ] `tests/explanationCorrection.test.ts`・`tests/referencePriceEstimate.test.ts` のプロンプト文面テストを構造・キー・不変条件ベースへ置き換え、アンカリング遮断・部分 `null` 救済・数値文字列正規化・後方互換の恒常テストを追加していること
  - [ ] 取り込み JSON のデータ形式・同期処理・ストレージ層・`gas/Code.gs` に変更がなく、`npm run verify` が exit 0 であること

---

## 4. PR 3 詳細設計：食事ペアリング相談の大幅軽量化（`C-M1`）＋ 固定テンプレート整理（`C-N1`）

### 4.1 `C-M1`: 大規模在庫の段階圧縮・行フォーマット軽量化・出力文字数目安

#### (1) 味わい要約（`tasteSummary`）の段階的圧縮（`src/domain/foodPairingPrompt.ts`）

1. **大規模在庫時の初期値自動 OFF**:
   - 定数 `AUTO_DISABLE_TASTE_SUMMARY_GROUP_THRESHOLD = 60` を export 追加する。
   - `createInitialFoodPairingInput(bottles)` で、`summary.totalGroups >= AUTO_DISABLE_TASTE_SUMMARY_GROUP_THRESHOLD` のときは `includeTasteSummary: false`、60 銘柄未満のときは従来どおり `true` を初期値とする。
2. **`prefer_opened` 時の未開封のみグループへの味わい要約省略**:
   - `openedPreference === 'prefer_opened'` かつ対象在庫に開封済みボトルが 1 本以上存在する（`openedBottles > 0`）場合、`includeTasteSummary: true` が指定されていても、**未開封のみグループ（`group.openedCount === 0`）には味わい要約を出力しない**（開封済みを含むグループのみ出力する）。
   - `openedPreference === 'no_preference'`、または `openedBottles === 0`（対象がすべて未開封）の場合は、ユーザーの `includeTasteSummary: true` 指定に従い全対象グループへ出力する。
   - ※この制御により、200 銘柄（開封 15 銘柄・未開封 185 銘柄）の在庫でユーザーが手動で味わい要約を ON にしても、補助枠の未開封 185 銘柄に要約が乗らずトークン爆発を防げる。
3. **味わい要約の最大文字数短縮**:
   - `MAX_TASTE_SUMMARY_CHARS` を `60` → `45` へ短縮する（定数名および `Array.from` によるサロゲートペア安全切り詰めは維持）。

#### (2) 1 行フォーマットの抜本的圧縮（`formatPairingGroupLine` / `collectPairingSections`）

現行：
```text
- 純米大吟醸 鳳凰 [未開封] 720ml 16% | 鳳凰酒造 / 精米45% / 純米大吟醸 | 味: 洋梨のような華やかな香り…
```

圧縮後（例）：
```text
- 純米大吟醸 鳳凰 16%｜鳳凰酒造・精米45%
- 補完テスト酒 [開封1(9日)/未1] 15%｜補完酒造・特別純米｜味:補完された味わいプロファイル
```

具体的な 4 つの圧縮ルール：
1. **単一未開封の状態タグ省略**:
   - `openedCount === 0 && unopenedCount === 1` → 状態タグを**出力しない**（一覧直前に「※状態印なし＝未開封1本、`[開封…]`＝開封済み（括弧内は経過日数）」の 1 行凡例を明記）。
   - `openedCount === 0 && unopenedCount >= 2` → `[未${unopenedCount}本]`（または `[${unopenedCount}本]`）。
   - `openedCount === 1 && unopenedCount === 0` → `[開封${daysSuffix}]`（現行維持）。
   - `openedCount >= 2 && unopenedCount === 0` → `[開封${openedCount}本${oldestSuffix}]`（現行維持）。
   - 混在（`openedCount >= 1 && unopenedCount >= 1`） → `[開封${openedCount}${daysSuffix}/未${unopenedCount}]`（`未開封` → `未` で 2 字短縮）。
2. **銘柄名と重複する属性トークンの自動除去**:
   - 純粋関数（内部または export）`dedupeAttributesAgainstName(name: string, attributes: readonly string[]): string[]` を追加する。
   - グループ名（`name.normalize('NFKC').toLowerCase()`）にすでに含まれる属性トークン（例: `純米大吟醸`, `12年`, `シャンパーニュ`, `紀州南高梅`、および `vintageYear` の `2020年` に対し銘柄名に `2020` が含まれる場合）を出力から自動除去する。
   - 誤除去防止の安全条件：
     - コロン付き接頭辞トークン（`ボタニカル:...`, `原料:...`, `ベース:...`）および `精米...` は接頭辞自体に意味があるため銘柄名部分一致の除外対象にしない（または `精米歩合` がそのまま銘柄名にある場合のみ除外）。
     - 1 文字のトークン（例: ワイン種別の `"赤"`・`"白"` 等は、銘柄名「赤兎馬」や「白鶴」のような無関係な漢字への誤ヒットを防ぐため）は**自動除去対象外（長さ 2 文字以上のみ対象）**とする。
3. **`volumeMl` の条件付き出力（同一銘柄に複数容量がある場合のみ出力）**:
   - 対象全セクション内のグループを走査し、容量キーを除いた銘柄識別子（`${category}::${normalizeSakeName(name)}::${vintageYear ?? ''}`）で複数グループが存在する（＝同じ銘柄で 720ml と 1800ml のような複数容量を所持している）グループのみ `volumeMl` を出力する。
   - 単独容量のグループでは `volumeMl` を省略する（`PairingBottleGroup.volumeMl` フィールドとソート順は変更しない）。
   - `formatPairingGroupLine` のシグネチャは後方互換を保ちつつ任意オプションを追加する：
     ```ts
     export function formatPairingGroupLine(
       group: PairingBottleGroup,
       includeTasteSummary: boolean,
       options?: { includeVolume?: boolean }
     ): string
     ```
     （`options?.includeVolume` の既定値は `false` とし、`buildFoodPairingPrompt` からは複数容量グループにのみ `includeVolume: true` を渡す）。
4. **区切り記号の短縮**:
   - セグメント区切り `' | '`（3 字）→ `'｜'`（1 字）。
   - 属性間区切り `' / '`（3 字）→ `'・'`（1 字）。
   - 味わい接頭辞 `'味: '`（3 字）→ `'味:'`（2 字）。

#### (3) 出力文字数目安の明記

- ルール 4（提案のまとめ方）に「各候補 100 字以内を目安に簡潔にまとめる」旨を明記し、自由文 Markdown 出力の過大な長文化を抑止する。

### 4.2 `C-N1`: 固定テンプレート部（747 字）の重複整理（`src/domain/foodPairingPrompt.ts:616-654`）

- 重複削除の対象：
  - 「一覧の中だけから選ぶ」（`L633` と `L636`）→ 冒頭またはルール 1 の 1 箇所へ統合。
  - `openedPreference`（`L617` と `L637`）→ ルール 2 の動的指示へ統合し、`【希望条件】` の重複行を削除。
  - `suggestionCount`（`L619` と `L638`）→ ルール 3 へ統合し、`【希望条件】` の重複行を削除。
  - `対象の種類: すべて`（`L618`）→ 一覧見出し自体が対象種類のみを列挙するため削除。
  - `additionalNote` が空のときは `【希望条件】` セクション自体を省略し、入力があるときのみ `【追加希望】\n${normalizedAdditionalNote}` として簡潔に出力する。
- 固定テンプレート部: 現行 747 字 → **約 420〜480 字（約 35〜44% 削減）**。
- **総合削減見込み（200 銘柄・開封 15 銘柄・`prefer_opened` 基準）**:
  - 現行（要約 ON 既定）: 約 28,771 字 → 圧縮後（既定の自動 OFF）: **約 8,500〜10,500 字（約 63〜70% 削減）**。
  - 圧縮後（手動で要約 ON にした場合でも、開封 15 銘柄のみ付与）: **約 9,300〜11,500 字（約 60〜67% 削減）**。
  - 15 銘柄（小規模・要約 ON）: 現行 3,023 字 → **約 1,450〜1,800 字（約 40〜52% 削減）**。

### 4.3 `FoodPairingConsultModal.tsx` の整合（最小変更）

- `L408-426` の「味わいの要約を含める」チェックボックスのラベル・補足文を実態に合わせる：
  - 開封済み優先時は開封済み銘柄に付与されること、および在庫が `AUTO_DISABLE_TASTE_SUMMARY_GROUP_THRESHOLD`（60）銘柄以上のときは文字数節約のため初期設定でオフにしていることを 1 行補足する。
- 既存の `isAtInitialState` 判定（`L106-113`）は既に `createInitialFoodPairingInput(bottles)` 基準で比較しているため、初期値変更後も「入力をクリア」ボタンの挙動は自動的に整合する。

### 4.4 PR 3 テスト＆`C-Dev-S1` 構造化計画

- **`tests/foodPairingPrompt.test.ts`**:
  - 行フォーマットの厳密文字列一致や日本語ルール文面の部分一致（`L79, 108, 285-290, 387-389, 677-689, 732-737, 804-837`）を、構造・不変条件ベースへ置き換える：
    - 状態タグ生成（単一未開封はタグなし、複数未開封・開封各パターンは期待タグが含まれ経過日数が一致すること）。
    - 銘柄名重複属性の除去（2 文字以上の重複属性は省略、1 文字の `赤`/`白` や接頭辞付き属性は誤除去されないこと）。
    - `volumeMl` の条件付き出力（単独容量銘柄では省略、同一銘柄で 720ml・1800ml が混在する場合は両行に容量が出力されること）。
    - 段階的味わい要約制御：
      - `createInitialFoodPairingInput`: 59 銘柄以下で `includeTasteSummary: true`、60 銘柄以上で `false`。
      - `prefer_opened`＋開封あり: `includeTasteSummary: true` でも開封済みグループのみに味わい要約が付き、未開封のみグループには付かないこと。
      - `no_preference` または全未開封: `includeTasteSummary: true` で未開封グループにも味わい要約が付くこと。
    - `openedPreference` 4 パターン（`prefer_opened` 開封あり／全未開封、`opened_only`、`no_preference`）でそれぞれ異なる指示が出力され、対象外ボトルが確実に除外されること。
    - プライバシー遮断（全禁止トークン非含有）・決定論的ソート順（購入情報変更でプロンプト完全不変）・無断切り捨てなし（180 銘柄・300 銘柄すべて欠落なし）を引き続き厳密検証。
    - 大規模圧縮効果の定量検証：180 銘柄（220 本）・`prefer_opened`・要約 ON でも文字数が旧来の大幅減（例: 12,000 字未満）に収まること。また `isLongPrompt`（`PROMPT_LENGTH_WARN_THRESHOLD` 超過）テストは閾値を確実に超える件数（または長文データ）でフラグ動作を検証する。

### 4.5 PR 3 完了条件・設計条件チェックリスト

- **完了条件**:
  - `npm run verify`（6 ステップ）exit 0
  - ChatGPT レビュー通過（ゲート: **中**、再レビューは 1 回まで）
- **PR 本文用 設計条件チェックリスト**:
  - [ ] `AUTO_DISABLE_TASTE_SUMMARY_GROUP_THRESHOLD`（60 銘柄）を導入し、`createInitialFoodPairingInput` が 60 銘柄以上で `includeTasteSummary: false` を返し、`prefer_opened` かつ開封済みありのときは未開封のみグループの味わい要約を省略すること（`no_preference`・全未開封時は付与）
  - [ ] `MAX_TASTE_SUMMARY_CHARS` を 45 字へ短縮（サロゲートペア安全切り詰め維持）し、`formatPairingGroupLine` が単一未開封の `[未開封]` 省略・銘柄名と重複する 2 文字以上属性の除去（`赤`/`白` 等の誤除去なし）・複数容量がある銘柄のみの `volumeMl` 出力・区切り短縮を行うこと
  - [ ] `buildFoodPairingPrompt` の固定テンプレート重複を整理（480 字以下）し、1 提案あたりの簡潔な出力目安を明記しつつ、一覧外銘柄禁止・状態タグ凡例・プライバシー完全遮断・無断切り捨てなし・購入情報非依存の決定論的順序を維持していること
  - [ ] `FoodPairingConsultModal.tsx` の味わい要約オプション説明を新しい自動圧縮仕様と整合させていること
  - [ ] `tests/foodPairingPrompt.test.ts` の文面テストを構造・不変条件ベースへ置き換え、自動圧縮・重複属性除去・条件付き容量出力・プライバシー遮断・大規模スケーラビリティの恒常テストを備えていること
  - [ ] 取り込み JSON のデータ形式・同期処理・ストレージ層・`gas/Code.gs` に変更がなく、`npm run verify` が exit 0 であること

---

## 5. 期待効果サマリー・リスクと軽減策・ロールバック方針

### 5.1 相談フロー別の定量的削減目標

| # | 相談フロー | 現行（`a8780f3`） | 変更後目標 | 主な削減・耐性効果 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | 新規登録（単体）・編集時相談 | 4,182 字 | **約 1,900〜2,250 字**（-46〜54%） | 重複整理、`allowBatch: false` 既定化、編集時配列出力の根本解消、編集時初期折りたたみ |
| 2 | 複数銘柄一括（最大 6 本） | 入力 4,182 字 / 出力約 6,908 字 | **入力 約 2,200〜2,550 字**（-39〜47%）<br>**出力 約 -18〜22%** | `cropBox` 配列指定、コンパクト JSON、`fetchedDate` 省略、7 本超過時の先頭 6 本警告取り込み |
| 3 | URL からの説明修正・作成 | 約 1,775〜2,650 字 | **約 1,000〜1,250 字**（-35〜52%） | 誤解説全文の送信廃止（アンカリング解消）、指定 URL エコー不要化、過剰検索抑止、部分 `null` 救済 |
| 4 | 相場目安の再推定 | 1,641〜1,714 字 | **約 700〜900 字**（-48〜55%） | 無関係 `description` 禁止文除去、推定不可形式一本化、`fetchedDate` 省略 |
| 5 | 食事ペアリング相談（200 銘柄・開封 15 本基準） | 28,771 字（要約 ON 既定） | **約 8,500〜11,500 字**（-60〜70%） | 60 銘柄以上初期 OFF、`prefer_opened` 未開封要約省略、行フォーマット圧縮、固定部 -35〜44%、出力目安明記 |

### 5.2 リスクと軽減策

| リスク | 影響 | 軽減策 |
| :--- | :--- | :--- |
| プロンプト短縮により Gemini がルール（根拠 4 種や「不明」明記、4 部構成）を落とす | 解説品質や相場根拠の低下 | 圧縮対象は重複記述・無関係文言・エコー要求のみに限定し、正確さの原則・4部構成・`REFERENCE_PRICE_PROMPT_RULES` の 4 根拠 `(a)〜(d)`・`CATEGORY_DESCRIPTION_AXES` は一言も削らず構造テストで機械検証する |
| 数値文字列の正規化が曖昧な文字列（外貨・レンジ・別単位）を誤変換する | 誤った度数・容量・金額の登録 | 厳格な単一数値ホワイトリスト正規表現のみ許可し、レンジ・外貨・`L` 単位・真偽値・非数値は必ずエラー拒否＋正規化時は必ず警告表示する |
| 銘柄名との属性重複除去が短い 1 文字属性（`赤`/`白` 等）を誤って消す | ペアリング判断情報の欠落 | 2 文字以上の非接頭辞トークンのみを重複除去対象とし、`tests/foodPairingPrompt.test.ts` で 1 文字属性保持を検証する |
| 7 本以上配列の先頭 6 本取り込み時に、ユーザーが 7 本目以降の存在を見落とす | 登録漏れ | `GeminiBatchImportModal.tsx` 最上部に `globalWarnings` を琥珀色バナーで明示表示し、元の検出件数と残り分の別途取り込みを案内する |

### 5.3 ロールバック方針

- 全 3 PR とも IndexedDB スキーマ・同期プロトコル・GAS・`BottleRecord` データ構造・既存 JSON 互換性を一切変更しないため、万一 Gemini の実応答品質に悪化が見られた場合でも、該当 PR の `git revert`（通常マージコミット）のみで既存データを損なわずに即時ロールバックできる。

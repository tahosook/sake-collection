# sake-collection 登録時 Gemini 相談プロンプト 種類ヒント改善 設計書

作成日: 2026-11-29  
改訂日: 2026-11-29（記述軸の渡し方に関する4方式比較と軽量中立方式への改訂）  
作成者: Argon (Antigravity)  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
参照文書: [AGENTS.md](../../AGENTS.md) ／ [step2-design.md](step2-design.md) ／ [gemini-batch-import-design.md](gemini-batch-import-design.md) ／ [audit-fixes-design.md](audit-fixes-design.md) ／ [explanation-correction-design.md](explanation-correction-design.md)

---

## 1. 背景・目的・完了条件・不変条件

### 背景と根本原因
現在の登録フロー（`BottleFormModal` → `GeminiConsultSection` → `buildGeminiConsultationPrompt`）には、特定の種類（事実上ほぼ常に「日本酒」）を前提にしたプロンプトが送られてしまう構造的な問題がある。

1. **フォーム初期値と画面配置の構造**:
   - `BottleFormModal.tsx` では `category` state の初期値が `'日本酒'` である。
   - モーダル内の配置順は上から「①写真を選ぶ → ②・③Gemini相談（`GeminiConsultSection`） → ④基本スペック（名前・**種類**・状態…）」となっており、標準手順どおり上から操作すると「種類」欄を触る前に「相談プロンプトをコピー」を押すことになる。
2. **`categoryHint` による単一種類の前提注入**:
   - `BottleFormModal` が `categoryHint={category}` を渡し、`GeminiConsultSection` もデフォルト値 `categoryHint = '日本酒'` を持つ。
   - `buildGeminiConsultationPrompt` は `categoryHint` を受け取ると、`※お酒の種類ヒント: 「日本酒」の可能性が高いです。` というバイアス文言と、**日本酒1種類のみの記述軸**（吟醸香・精米歩合・雪冷え〜熱燗等）をプロンプトに差し込む。
3. **影響範囲**:
   - ワイン・ウイスキー・ジン・ビール等の写真を登録する際、種類欄を変え忘れると日本酒前提のプロンプトが送られ、解説（`description`）の記述観点が日本酒寄りに歪む。また、ラベルが読みにくい写真では `category` 判定自体がヒントに引っ張られる余地がある。
   - **一括取り込み（最大6本）**では1枚の写真に複数種類のお酒（例: 日本酒＋ワイン＋ウイスキー）が混在し得るため、そもそも単一の `categoryHint` という仕組み自体が破綻している。

### 目的・完了条件
1. **特定種類を前提にしないプロンプト**:
   - どの種類の酒の写真（日本酒・ワイン・ウイスキー・ジン・焼酎・ビール・ブランデー・シェリー・ウォッカ・その他、および複数種類混在）でも、特定の種類を前提・誘導しない中立なプロンプトが生成されること。
2. **他種類の観点が混入せず、種類ごとの解説品質を保てる設計**:
   - プロンプトを過度に重くしたり他種類の専門語を大量に露出させたりせず、Gemini が写真と Web 情報から判定した `category` にふさわしい専門的観点で、自然かつ的確な 4 部構成の解説を書ける形にすること。複数本が写っている場合は、1本ごとに判定した種類に応じた観点で書けること。
3. **対象範囲の網羅**:
   - `buildGeminiConsultationPrompt` を使う登録フロー全体（単品新規登録、配列による一括取り込み、および編集モーダル内の汎用 Gemini 再相談）すべてに適用されること。
4. **標準検証コマンドの通過**:
   - `npm run verify`（`verify:data` / `typecheck` / `lint` / `test` / `build`）が exit 0 で通ること。

### 変えてはいけないこと（不変条件）
- **出力 JSON の形式と取り込み・検証の仕組みは変更しない**:
  - `GeminiImportPayload`, `extractJsonFromText`, `validateAndNormalizeCropBox`, `validateSingleGeminiItem`, `parseAndValidateGeminiJson`, `parseAndValidateGeminiBatchJson`, `parseAndValidateGeminiInput`, `mergeGeminiPayloadIntoBottle` の仕様・挙動は一切変えない。
  - プロンプト内コードブロックの見本 JSON は引き続きコメントを含まない有効な JSON であり、そのまま `JSON.parse` および `parseAndValidateGeminiJson` をエラー0・警告0で通ること（`audit-fixes-design.md` AI-2 の維持）。
- **説明修正フローは変更しない**:
  - `src/domain/explanationCorrection.ts`, `src/components/ExplanationCorrectionModal.tsx`, `tests/explanationCorrection.test.ts` は変更しない。
  - 説明修正フローが参照する `CATEGORY_DESCRIPTION_AXES`（`src/domain/geminiPrompt.ts` から export）の型・キー・文言は変更しない。
- **データ形式・同期は変更しない**:
  - `src/types/sake.ts`, `src/domain/bottleUtils.ts`, `src/domain/validation.ts`, `src/domain/syncMerge.ts`, `src/storage/*`, `src/services/*`, `gas/*`, `functions/*` は変更しない。
- **登録フォームの基本挙動とプライバシー注意表示は維持する**:
  - `BottleFormModal` の「種類」セレクトボックス（初期値 `'日本酒'`・手編集時の `userEditedFields` 保護・JSON 取り込み時の自動反映）は変えない。
  - `GeminiConsultSection` のコピーボタン直上の背景写り込み注意表示（`AGENTS.md` §6）は変えない。
- **言語と品質ルール**:
  - 画面文言は日本語、コード識別子は英語。`@ts-ignore` / `eslint-disable` / 安易な `any` を使わない。外部 LLM API を直接呼ばない。

---

## 2. 記述軸の渡し方の方式比較と採用方針

`categoryHint` を完全に廃止する前提のうえで、**「解説の記述軸をプロンプトへどう渡すか」**について 4 方式を **①プロンプトの長さ、②軸の混入リスク、③解説の質** の 3 観点で比較検討した。

### 2.1 4 方式の比較表

| 方式 | 概要 | ① プロンプトの長さ | ② 軸の混入リスク・過剰指定 | ③ 解説の質 | 判定 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **案 1：全10種の詳細軸を常時入れる**<br>（旧設計案） | `CATEGORY_DESCRIPTION_AXES` 全10種×3軸をそのまま常時展開し、判定した種類の軸を選ぶよう指示 | **重い**<br>約 +1,100 字<br>（合計 約 2,600 字／現行の約 1.7 倍） | **中〜高**<br>判定対象外の 9 種類分の専門語（吟醸香・ピート・IBU・フロール等）がプロンプトの 4 割を占める。複数本混在や「その他」・境界的な酒種（樽熟成焼酎等）で他種類の観点が混ざる余地があり、細かすぎる指定がテンプレート的な羅列文を招く懸念がある | 特定キーワードの抜け漏れは少ない一方、300〜500 字の枠に対してチェックリスト消化的な硬い文章になりやすい | **不採用** |
| **案 2：種類別の軸を入れず、「判定した種類に応じた観点で書く」原則指示のみ**<br>（最軽量案） | 記述軸セクションを置かず、原則4・6と JSON 見本内の `description` 説明に「判定した種類に応じた観点で書く」旨を1〜2行足すだけ | **最軽量**<br>約 ±0 字<br>（合計 約 1,500 字／現行ヒント有り版より短い） | **極小**<br>他種類の具体専門語が一切出ないため混入余地がほぼなく、過剰指定による硬直化も起きない | Gemini 本来の知識＋Web 検索により自然な文章になる。ただし JSON 見本内の短い括弧書きに頼る形になるため、4部それぞれで押さえてほしい抽象観点（産地・熟成・温度帯/グラス・料理など）がやや弱く、出力の粒度がぶれやすい | 次点 |
| **案 3：種類横断の「汎用4部ガイド」＋「判定した種類に応じた専門観点・他酒種混入禁止」**<br>（中間案・軽量ガイド方式） | 種類別の個別軸は一切入れず、②味わい・③背景・④飲み方に共通する抽象構造（香り/バランス/余韻、生産者/産地/原料/製法/熟成、適温/グラス/割り方/料理）だけを独立セクション 5 行で示し、「判定した `category` にふさわしい専門観点で書き、他種類の観点・用語は混ぜない」と明示 | **軽量**<br>約 +220 字（5 行）<br>（合計 約 1,650 字／現行ヒント有り版と同等以下） | **極小（案 2 と同等）**<br>特定酒種に偏る専門語（吟醸香・ピート・フロール等）を一切含めないため他種類の軸が混入しない。過剰指定にもならず、その銘柄固有の事実に沿った自然な文になる | **最良のバランス**<br>独立セクションで 4 部の到達点（粒度・要素）を端的に示しつつ、具体観点は判定した酒種ごとに Gemini の専門知識と Web 検索へ委ねるため、質を落とさず自然で的確な解説が期待できる。`その他`（ラム・テキーラ・リキュール等）や複数種類混在の一括取り込みにも無理なく適合 | **採用** |
| **案 4：全10種の「超要約キーワード（1種10〜20字）」を添える**<br>（中間案・短縮一覧方式） | `CATEGORY_DESCRIPTION_AXES` を 3〜4 語ずつに圧縮した10行一覧（約 280 字）を添える | **中〜軽**<br>約 +280 字<br>（合計 約 1,800 字） | **低〜中**<br>案 1 より軽いが、他 9 種類の専門語が一覧として目に入る構造は残る | 短縮キーワード程度なら Gemini が自力で想起できる内容とほぼ重複するうえ、`CATEGORY_DESCRIPTION_AXES` との二重管理（文言乖離）の保守コストだけが増える | **不採用** |

> [!NOTE]
> **補助検討：UI でユーザーが明示的に種類を選んだ場合だけヒントを出す案について**  
> 登録フローの標準手順（①写真 → ②コピー → ③取り込み → ④確認）ではコピー前に種類欄を操作しない運用が基本であり、また一括取り込み（異種混在）では単一ヒント自体が成立しない。条件分岐で特定種類の前提を残す設計は目的に反するため採らない。

### 2.2 採用方針（案 3）の根拠と説明修正フローとの役割分担

1. **登録時プロンプトと説明修正プロンプトの役割の違いに適合する**:
   - **登録時（`buildGeminiConsultationPrompt`）**: 送信時点で酒の種類が未確定（または複数種類が混在）のため、特定酒種の専門語を一切載せず、**案 3（種類横断の汎用 4 部ガイド＋判定種類に応じた専門観点で書く指示＋他酒種観点の混入禁止）** で軽快・中立・自然な解説を生成する。なお、プロンプト内の `【categoryAttributes（種類別の主要属性キー）】` が構造化データ側のアンカーとして既に存在するため、酒種ごとの主要事実（精米歩合・品種・ヴィンテージ・蒸留所・ボタニカル・スタイル・等級・タイプ等）の抽出自体は引き続き安定する。
   - **説明修正時（`buildExplanationCorrectionPrompt`）**: 対象ボトルの確定済み `category` が 1 つに定まっているため、従来どおり `CATEGORY_DESCRIPTION_AXES[target.category]`（該当 1 種類のみ）を直接参照する。前提の歪みも他種類の混入も起きないため、既存の `CATEGORY_DESCRIPTION_AXES` と説明修正フローはそのまま維持する。
2. **「細かく指定しすぎて質を落とす」リスクの回避**:
   - 300〜500 字の解説に対して 10 種類分の詳細な軸を列挙すると、プロンプトが長大化して重要原則（裏付け必須・推測禁止・誇張禁止）への注意が分散しやすい。案 3 ではプロンプト全体が現行（ヒント有り）と同等以下の長さに収まり、正確さの原則への集中を保てる。
3. **見本 JSON の位置づけ（AI-2 不変条件との両立）**:
   - `【出力JSONフォーマット】` 内の見本 JSON を非カテゴリ文字列（例: `"<判定した種類>"`）に変えると、見本 JSON 自体が `parseAndValidateGeminiJson` を警告 0 で通る不変条件（`audit-fixes-design.md` AI-2）が壊れる。また `"その他": {}` にすると `categoryAttributes` の記入例が消えて空オブジェクト出力を誘発するリスクがある。
   - そのため見本 JSON は有効かつ `categoryAttributes` の例を含む純粋な JSON を維持しつつ、直下に **「※下記は出力形式の見本（1例）です。実際の出力では、category・categoryAttributes・数値・解説をすべて写真から判定したお酒の内容に置き換えてください。」** と明記し、見本内の `description` プレースホルダーからも特定酒種寄りの語（`甘辛・キレ` 等）を外して中立表現へ整える。

### 2.3 `buildGeminiConsultationPrompt` の詳細仕様（`src/domain/geminiPrompt.ts`）

#### シグネチャ
```ts
export function buildGeminiConsultationPrompt(options: {
  todayDate?: string;
} = {}): string
```
- `categoryHint` オプションを削除する。呼び出し元はリポジトリ内部のみであり、TypeScript の型チェック（`npm run verify`）で旧呼び出しの残存をコンパイル時に確実に防げる。
- `CATEGORY_DESCRIPTION_AXES` および `DescriptionAxis` は一切変更しない（`src/domain/explanationCorrection.ts` の後方互換性を完全維持）。

#### プロンプト本文テンプレート
```text
添付した写真（お酒の表ラベル、裏ラベル、箱など）から情報を読み取り、Web検索で裏付けを取った上で、下記のJSON形式のみを出力してください。挨拶や補足文は一切含めず、JSONのコードブロック1つだけを出力してください。

【厳守する正確さの原則】
1. ラベルの文字と、信頼できるWeb情報（公式サイト・蔵元/蒸留所・正規輸入元・酒販店等）で確実に裏付けが取れた事実のみを書いてください。
2. 不確かな情報は絶対に推測で埋めず、属性値なら null、解説文中なら「不明」と明記してください。
3. 文体は事実ベースで淡々と書き、「至高の」「極上の」「奇跡の」といった宣伝文句や誇張は禁止します。
4. 解説（description）は4部構成（①ひとことで ②味わい ③背景 ④飲み方）とし、文字数は4部合計で300〜500字を目安としますが、不明点が多い場合は正確さを最優先して短くなって構いません。
5. 相場目安（referencePrice）は、日本国内の販売情報（税込目安の整数・日本円のみ）から推定してください。容量（volumeMl）が異なる商品の相場は絶対に混ぜないでください。同一商品・同一容量と確認できない場合は無理に推定せず estimatedPriceYen を null にしてください。
6. category は特定の種類を前提にせず、必ず写真（ラベル・ボトル形状・箱）とWeb情報の裏付けから判定し、次の10種類の中から最も適切なものを1つ選んでください:
   [${categoryListJson}]

【解説（description）の記述方針】
写真とWeb情報から判定した category にふさわしい専門的な観点で、次の4部構成を書いてください。判定した種類以外の観点や用語は混ぜないでください。複数のお酒が写っている場合は、1本ごとに判定した種類に応じた観点で書いてください。
- ①ひとことで: そのお酒の分類・位置づけと特徴の要約（1〜2文）
- ②味わい: その種類で重視される香り・香味の特徴、バランス、口当たりや余韻
- ③背景: 生産者（蔵元・ワイナリー・蒸留所・醸造所等）の所在地や歴史、産地・原料・製法・熟成などの特徴
- ④飲み方: その種類に適した温度帯・グラス・割り方など定番の楽しみ方と、相性の良い料理

【複数のお酒が写っている場合（最大6本まで）】
写真に複数のお酒が写っている場合は、左（または上）に写っているお酒から順に、下記フォーマットのオブジェクトに「cropBox」を追加したJSON配列（[ { ... }, { ... } ]、最大6本まで）として出力してください。
- 各要素には、全体写真におけるそのボトル1本分の切り抜き範囲を「cropBox」として必ず含めてください。
- 座標は画像全体の左上を (0, 0)、右下を (1000, 1000) とする 0〜1000 の整数で、ボトル全体（キャップから底まで）が収まる矩形を指定してください:
  "cropBox": { "ymin": 上端, "xmin": 左端, "ymax": 下端, "xmax": 右端 }
- 写真にボトル本体が写っていない場合や1本のみの相談の場合は、"cropBox" は省略または null にしてください。

【categoryAttributes（種類別の主要属性キー）】
種類に応じた主要属性のみを含め、不明な項目はキー自体を省略するか null にしてください。
- 日本酒: brewery（蔵元）, ricePolishingRatio（精米歩合、例: "50%"）, specificName（特定名称、例: "純米大吟醸"）
- ワイン: grapeVarieties（品種）, region（産地）, wineType（赤/白/泡等）, vintageYear（年、西暦数値またはnull）
- ウイスキー: distillery（蒸留所）, ageStatement（熟成年数、例: "12年"）
- ジン: distillery（蒸留所）, botanicals（主なボタニカル）
- 焼酎: ingredients（原材料）, brewery（蔵元）
- ビール: beerStyle（スタイル）, brewery（醸造所）
- ブランデー: region（産地）, grade（等級、例: "XO"）
- シェリー: sherryType（タイプ、例: "Fino"）, bodega（ボデガ）
- ウォッカ: ingredients（原料）, region（産地）
- その他: 空オブジェクト {}
※出力する JSON 内には /* */ や // などのコメントを一切含めないでください（純粋な JSON のみを出力してください）。

【出力JSONフォーマット】
※下記は出力形式の見本（1例）です。実際の出力では、category・categoryAttributes・数値・解説をすべて写真から判定したお酒の内容に置き換えてください。
```json
{
  "name": "銘柄名・商品名（特定名称や年号を含めた正式名称）",
  "category": "日本酒",
  "abv": 15.0,
  "volumeMl": 720,
  "categoryAttributes": {
    "brewery": "蔵元名",
    "ricePolishingRatio": "50%",
    "specificName": "純米大吟醸"
  },
  "description": {
    "summary": "① ひとことで（概要と特徴、1〜2文）",
    "tasteProfile": "② 味わい（判定した種類にふさわしい観点で香り・バランス・口当たり・余韻を淡々と記述）",
    "background": "③ 背景・歴史（生産者の所在地や歴史、産地・原料・製法・熟成などの背景）",
    "servingSuggestion": "④ おすすめの飲み方（判定した種類に適した温度帯・グラス・割り方、合わせる料理）"
  },
  "sources": [
    {
      "title": "参照元のサイト名または記事タイトル",
      "url": "https://example.com/..."
    }
  ],
  "referencePrice": {
    "estimatedPriceYen": 3500,
    "fetchedDate": "${today}",
    "note": "720ml 税込希望小売価格の目安（確認できない場合はnull）"
  }
}
```
```

- `categoryListJson` は `SAKE_CATEGORIES.map((cat) => `"${cat}"`).join(', ')` で生成し、`SAKE_CATEGORIES` を唯一の正本とする。

### 2.4 UI コンポーネントの変更仕様

#### 1. `src/components/GeminiConsultSection.tsx`
- **Props の簡素化**:
  - `GeminiConsultSectionProps` から `categoryHint?: SakeCategory;` を削除し、不要になる `SakeCategory` の import も削除する。
  - デフォルト引数 `categoryHint = '日本酒'` を削除する。
- **プロンプト生成呼び出し**:
  - `handleCopyPrompt` 内の呼び出しを `buildGeminiConsultationPrompt({ todayDate: today })` に変更する。
- **ヘッダー右側の表示変更**:
  - 現行: `種類ヒント: <strong>{categoryHint}</strong>`
  - 変更後: `種類は写真から自動判定`（`text-[11px] text-stone-500 shrink-0`）
  - ユーザーが事前に下部の種類欄を切り替える必要がないことを自然に伝え、特定種類前提の誤解をなくす。
- **JSON 貼り付け欄の `placeholder` の中立化**:
  - 現行: `'```json\n{\n  "name": "銘柄名",\n  "category": "' + categoryHint + '",\n  ...\n}\n```'`
  - 変更後: `'```json\n{\n  "name": "銘柄名",\n  "category": "種類（自動判定）",\n  ...\n}\n```'`
- **変更しない部分**:
  - コピーボタン直上の背景写り込み注意表示（`AGENTS.md` §6）。
  - `parseAndValidateGeminiInput` による単一／配列自動判別、`isEditing` 時の配列取り込みガード、成功・エラー・警告・手編集保護の各フィードバック表示。

#### 2. `src/components/BottleFormModal.tsx`
- `<GeminiConsultSection ... />` への `categoryHint={category}` の受け渡し（1行）を削除する。
- フォームの `category` state（新規時の初期値 `'日本酒'`、編集時の `initialBottle.category`）、`<select>` の `onChange`（`markUserEdited('category')`）、`handleImportGeminiPayload`（`userEditedFields` に `'category'` がなければ Gemini 判定結果で自動上書き）、および `ExplanationCorrectionModal` 連携は一切変更しない。

---

## 3. 対象ファイルと変更禁止ファイル

### 変更対象ファイル

| ファイル | 種別 | 変更内容 |
| :--- | :--- | :--- |
| `docs/category-hint-fix-design.md` | 新規 | 本設計書 |
| `README.md` | 変更 | ドキュメント一覧へ本設計書のリンクを追記 |
| `src/domain/geminiPrompt.ts` | 変更 | `buildGeminiConsultationPrompt` から `categoryHint` 引数と単一種類ヒント文言・単一種類記述軸を削除。原則6を中立・写真判定明示へ更新し、`【解説（description）の記述方針】`（種類横断の汎用4部ガイド＋判定種類準拠・他酒種観点の混入禁止・複数本時の1本ごと適用）を配置。`【出力JSONフォーマット】` 直下に「見本であり写真判定結果へ置き換える」旨の注記を追加し、`description` プレースホルダーを中立表現へ更新 |
| `src/components/GeminiConsultSection.tsx` | 変更 | `categoryHint` prop と既定値 `'日本酒'` および不要な `SakeCategory` import を削除。`buildGeminiConsultationPrompt({ todayDate: today })` を呼び出すよう変更。ヘッダー右側表示を「種類は写真から自動判定」に、textarea `placeholder` を中立表現に変更 |
| `src/components/BottleFormModal.tsx` | 変更 | `<GeminiConsultSection ... />` から `categoryHint={category}` の1行を削除 |
| `tests/geminiImport.test.ts` | 変更 | `buildGeminiConsultationPrompt` のテストを新仕様（特定種類ヒント非混入・他種類詳細軸の非羅列・種類横断4部記述方針・見本 JSON の `AI-2` 継続パス）へ更新・拡充 |
| `tests/geminiBatchImport.test.ts` | 変更 | 複数本取り込み用プロンプトにおいて、1本ごとに判定した種類に応じた観点で記述する指示と他種類観点の混入禁止が含まれることのテストを追加 |

### 変更禁止ファイル（不変条件の担保対象）
- `src/domain/explanationCorrection.ts`, `src/components/ExplanationCorrectionModal.tsx`, `tests/explanationCorrection.test.ts`（説明修正フロー不変）
- `src/components/GeminiBatchImportModal.tsx`（一括取り込み確認 UI 不変）
- `src/types/sake.ts`, `src/domain/categories.ts`, `src/domain/bottleUtils.ts`, `src/domain/validation.ts`（データ形式・ドメイン検証不変）
- `src/domain/syncMerge.ts`, `src/storage/*`, `src/services/*`, `gas/*`, `functions/*`（保存・バックアップ・同期不変）
- `src/domain/geminiPrompt.ts` 内の `CATEGORY_DESCRIPTION_AXES` 定義、および `extractJsonFromText` / `validateAndNormalizeCropBox` / `validateSingleGeminiItem` / `parseAndValidateGeminiJson` / `parseAndValidateGeminiBatchJson` / `parseAndValidateGeminiInput` / `mergeGeminiPayloadIntoBottle`（出力 JSON 形式・取り込み・検証・マージロジック不変）

---

## 4. 恒常テスト方針

`AGENTS.md` §3 に従い、恒常テストはドメインロジック（`buildGeminiConsultationPrompt` の出力契約および既存取り込み検証の非回帰）のみを対象とし、UI のソース文字列テストは追加しない。

### 4.1 `tests/geminiImport.test.ts` のテストケース
1. **固定10種の `CATEGORY_DESCRIPTION_AXES` 網羅（既存維持）**:
   - `SAKE_CATEGORIES` 全10種に `tasteAxis`, `backgroundAxis`, `servingAxis` が非空で定義されていること（説明修正フロー向け定義の非破壊担保）。
2. **基本原則・日付・中立な種類判定指示（既存更新）**:
   - `buildGeminiConsultationPrompt({ todayDate: '2026-11-09' })` に正確さの原則、固定10種、4部構成、300〜500字目安、日本円のみ・容量混在禁止、`2026-11-09`、および「特定の種類を前提にせず」写真と Web 情報から判定する指示が含まれること。
3. **特定種類ヒントおよび他種類詳細軸の非混入（新規・置換）**:
   - `buildGeminiConsultationPrompt()` の結果に `お酒の種類ヒント`・`の可能性が高いです` が含まれないこと。
   - `SAKE_CATEGORIES` のいずれのカテゴリについても、単一種類限定の記述軸見出し（`【${cat}の解説（description）の記述軸】`）や、`CATEGORY_DESCRIPTION_AXES[cat]` の個別詳細軸テキスト（`tasteAxis` / `backgroundAxis` / `servingAxis`）がプロンプトへ埋め込まれていないこと（他種類観点の混入・プロンプト肥大化の回帰防止）。
4. **種類横断の 4 部記述方針と判定種類準拠（新規・置換）**:
   - `buildGeminiConsultationPrompt()`（引数省略時）および `buildGeminiConsultationPrompt({ todayDate: '2026-11-29' })` のいずれでも、`【解説（description）の記述方針】` が含まれ、以下をすべて満たすこと:
     - 写真と Web 情報から判定した `category` にふさわしい専門的な観点で書く指示
     - 判定した種類以外の観点や用語を混ぜない指示
     - 複数のお酒が写っている場合に 1 本ごとに判定した種類に応じた観点で書く指示
     - ①ひとことで／②味わい／③背景／④飲み方の 4 部ガイド
5. **AI-2 見本 JSON の純粋性・有効性と見本注記（既存更新）**:
   - `buildGeminiConsultationPrompt({ todayDate: '2026-11-19' })` に見本である旨（`写真から判定したお酒の内容に置き換えて` 等）の注記が含まれること。
   - `extractJsonFromText(prompt)` に `/*`・`*/` が含まれず、`JSON.parse` に成功し、`parseAndValidateGeminiJson(extracted, { todayDate: '2026-11-19' })` が `success: true` かつ `warnings: []` で通ること。
   - `【categoryAttributes（種類別の主要属性キー）】`（`vintageYear`, `sherryType` 等）が残っていること。
6. **既存取り込み・マージテストの完全無変更パス**:
   - `parseAndValidateGeminiJson` および `mergeGeminiPayloadIntoBottle` の既存テストを一切変更せず全件パスすること。

### 4.2 `tests/geminiBatchImport.test.ts` のテストケース
1. **複数本取り込みプロンプトの網羅確認（既存拡充）**:
   - `buildGeminiConsultationPrompt()` に `cropBox`・`最大6本まで` に加え、複数本が写っている場合に 1 本ごとに判定した種類に応じた観点で記述する指示と、判定した種類以外の観点・用語を混ぜない指示が含まれていること。
2. **既存の配列検証・`cropBox` 検証・バッチ登録テストの完全無変更パス**。

### 4.3 関連既存テストの非回帰確認
- `tests/explanationCorrection.test.ts` を無変更のまま実行し、説明修正フローのプロンプト生成（`CATEGORY_DESCRIPTION_AXES[target.category]` 参照）・検証・適用が一切影響を受けないことを確認する。

---

## 5. PR 分割案と設計条件チェックリスト

### PR 構成（全 1 PR・分割なし）

| PR | ブランチ名 | 概要 | 対象ファイル |
| :-: | :--- | :--- | :--- |
| **PR 1** | `fix/gemini-prompt-category-hint` | 設計書配置・`README.md` 追記・登録時相談プロンプトの `categoryHint` 廃止と種類横断の軽量 4 部記述方針への置き換え・`GeminiConsultSection` / `BottleFormModal` からのヒント受け渡し削除・恒常テスト更新 | `docs/category-hint-fix-design.md`, `README.md`, `src/domain/geminiPrompt.ts`, `src/components/GeminiConsultSection.tsx`, `src/components/BottleFormModal.tsx`, `tests/geminiImport.test.ts`, `tests/geminiBatchImport.test.ts` |

#### 分割せず 1 PR とする理由
1. **型レベルの一体性**: `buildGeminiConsultationPrompt` のオプションから `categoryHint` を削除すると、唯一の呼び出し元である `GeminiConsultSection`（および `BottleFormModal`）を同時に更新しなければ TypeScript 型チェック（`npm run verify`）が通らない。2 PR に割ると一時的な未使用オプションを残して次 PR で消す不要な往復が発生する。
2. **UI とプロンプトの整合維持**: プロンプト側だけ先に直して UI に「種類ヒント: 日本酒」が残る不整合な状態を `main` に作らないため。
3. **差分の小ささとレビュー容易性**: 実装変更はドメイン1ファイル・UI 2ファイル（うち `BottleFormModal.tsx` は1行削除）・テスト2ファイルの小規模かつ単一目的の差分であり、1 PR で十分にレビュー可能。

### PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「対応箇所」「検証方法」を記入して PR 本文に含めること。

- [ ] **特定種類を前提にしないプロンプト構成**: `buildGeminiConsultationPrompt` から `categoryHint` 引数と「『○○』の可能性が高いです」等の特定種類ヒント文言が完全に削除され、写真と Web 情報から中立に `category` を判定する指示になっていること
- [ ] **軽量・中立な解説記述方針と他種類軸の非混入**: `buildGeminiConsultationPrompt` に個別種類の詳細記述軸（`CATEGORY_DESCRIPTION_AXES` の羅列や単一種類限定見出し）を入れず、`【解説（description）の記述方針】` として種類横断の 4 部ガイド（①〜④）、判定した `category` にふさわしい専門観点で書く指示、他種類の観点・用語を混ぜない指示、複数本時は 1 本ごとに判定した種類に応じた観点で書く指示が含まれていること
- [ ] **見本 JSON の有効性維持と誤認防止（AI-2 維持）**: `【出力JSONフォーマット】` 直下に「見本であり実際の値は写真から判定したお酒の内容に置き換える」旨の注記があり、`description` プレースホルダーが中立表現になっており、かつコードブロック内がコメントなしの有効な JSON として `JSON.parse` および `parseAndValidateGeminiJson` を警告 0 で通ること
- [ ] **登録フロー UI からのヒント依存除去と既存 UX 維持**: `GeminiConsultSection` および `BottleFormModal` から `categoryHint` の props・既定値 `'日本酒'`・「種類ヒント: ○○」表示・`placeholder` 内の種類埋め込みが削除され、「種類は写真から自動判定」等の中立表示になっていること。コピーボタン直上の背景写り込み注意表示および `BottleFormModal` の「種類」入力欄・手編集保護が維持されていること
- [ ] **出力 JSON 形式・取り込み検証・説明修正フロー・データ形式・同期の完全不変**: `CATEGORY_DESCRIPTION_AXES` 定義、`parseAndValidateGeminiJson` / `parseAndValidateGeminiBatchJson` / `parseAndValidateGeminiInput` / `mergeGeminiPayloadIntoBottle`、`src/domain/explanationCorrection.ts`、`src/components/ExplanationCorrectionModal.tsx`、`src/components/GeminiBatchImportModal.tsx`、`src/types/sake.ts`、`src/domain/syncMerge.ts`、`src/storage/*`、`src/services/*`、`gas/*` に変更がないこと
- [ ] **恒常テスト網羅と標準検証**: `tests/geminiImport.test.ts` および `tests/geminiBatchImport.test.ts` に設計書 §4 の全ケースが実装され（UI ソース文字列テストは追加しない）、`tests/explanationCorrection.test.ts` を含む全テストと `npm run verify`（`verify:data` / `typecheck` / `lint` / `test` / `build`）が exit 0 であり、抑制コメントや安易な `any` が含まれないこと

---

## 6. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータ（14本）を読み込んだ状態でスマホ幅（390px）および PC 幅（1280px）の両方で以下を確認する。

1. **単品新規登録（日本酒以外の写真を想定）**:
   - 下部ナビ「登録」から新規登録モーダルを開く（下部の「種類」欄は初期値「日本酒」のまま触らない）。
   - `GeminiConsultSection` のヘッダーに「種類ヒント: 日本酒」が表示されず、「種類は写真から自動判定」と表示されていること、背景写り込み注意表示がコピーボタン直上にあることを確認する。
   - 「相談プロンプトをコピー」を押し、クリップボード内容に以下を確認する:
     - `お酒の種類ヒント` や `の可能性が高いです`、および特定種類の詳細記述軸（`吟醸香`、`ピート`、`フロール` 等の羅列）が含まれないこと。
     - `【解説（description）の記述方針】` に「判定した category にふさわしい専門的な観点」「判定した種類以外の観点や用語は混ぜない」および ①〜④ の種類横断ガイドが含まれていること。
     - `【出力JSONフォーマット】` 直下に「出力形式の見本であり写真から判定した内容に置き換える」旨の注記があること。
   - ワインやウイスキーの有効な単一 JSON を貼り付けて「結果JSONを取り込む」を押し、フォームの「種類」欄が自動的に「ワイン」／「ウイスキー」へ更新され、該当種類の追加属性・4部構成解説・出典・相場目安が正常に反映されることを確認する。
2. **一括取り込み（複数種類混在の写真を想定）**:
   - 同じプロンプトに `cropBox` および「複数のお酒が写っている場合は、1本ごとに判定した種類に応じた観点で書いてください」が含まれることを確認する。
   - 日本酒・ワイン・ウイスキーが混在する配列 JSON（2〜3件）を貼り付けて「結果JSONを取り込む」を押し、`GeminiBatchImportModal` が開いて各ボトルの種類・属性・解説が正しく取り込めることを確認する。
3. **編集モードおよび説明修正フローの非破壊確認**:
   - 既存ボトルの編集モーダルを開き、上部の `GeminiConsultSection` でも「種類は写真から自動判定」表示でプロンプトコピーと単一 JSON 取り込み（および手編集項目の上書き保護）が正常に動作することを確認する。
   - ボトル詳細画面および編集モーダルの「説明を修正する／URLから説明を修正」を開き、説明修正用プロンプトには従来どおり対象ボトルの確定済み種類 1 種のみの `CATEGORY_DESCRIPTION_AXES` が入ること（説明修正フローが不変であること）を確認する。
4. **（運用時確認の目安）実際の Gemini 出力品質チェック**:
   - 実装マージ後の実運用において、ワイン・ウイスキー・日本酒・焼酎・複数混在のそれぞれでコピーしたプロンプトを Gemini へ試し、解説の観点が各酒種に自然に沿っているか（他酒種の観点が混ざらず、必要な情報が落ちていないか）を確認する。もし特定の酒種で一貫して抜ける観点が見つかれば、その時点で必要最小限の補足を追加検討する。

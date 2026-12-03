# sake-collection 食事に合うお酒の相談プロンプト出力 機能設計書

作成日: 2026-11-29  
作成者: Argon (Antigravity)  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
参照文書: [AGENTS.md](../../AGENTS.md) ／ [requirements.md](../requirements.md) ／ [architecture.md](../architecture.md) ／ [step1-design.md](step1-design.md) ／ [step2-design.md](step2-design.md) ／ [wide-layout-design.md](wide-layout-design.md) ／ [reference-price-inference-design.md](reference-price-inference-design.md)

---

## 1. 目的・完了条件・不変条件

### 1.1 背景と目的
`sake-collection` の主目的は「手持ちのお酒が何本あって、それぞれ何なのかがすぐ分かること」であり、初期要件（[requirements.md](../requirements.md) §3）ではペアリング相談を「必要になったら後付け」として対象外としていた。

コレクションが多数のボトルを抱える大規模な構成になると、その日の食事（献立・味付け・気分）に合う一本を手持ち在庫の中から見つけ出すのに一覧を端から見返す手間がかかる。そこで本設計では、**いま持っているお酒（未開封・開封済み）の一覧と、ユーザーが入力した食事の内容・希望条件をまとめた Gemini 用プロンプトをアプリから出力（コピー）できる機能**を追加する。

ユーザーはコピーしたプロンプトを普段利用している Gemini（Web／アプリ）に貼り付けて提案を受ける。**結果のアプリへの貼り戻しや保存は行わない「出力だけの相談機能」**とし、既存のコレクション管理・データモデル・同期基盤への影響をゼロに抑える。

### 1.2 完了条件
1. **入力項目の仕様確定**:
   - 食事の内容（必須）、開封済みの扱い（開封済み優先／開封済みのみ／こだわりなし）、対象にするお酒の種類、提案本数、その他の希望メモ、味わい要約の付与切替の各項目・既定値・制約・エッジケース挙動が定義されていること。
2. **プロンプトに含めるボトル情報の範囲と形式の確定（大規模コレクション対応）**:
   - 対象ボトルの範囲（未開封・開封済みのみ、飲み切り・手放した・論理削除を除外）、同一銘柄のグループ集約、含める項目（ホワイトリスト）と絶対に含めない項目（ブラックリスト）、数百本規模の在庫でも実用的な文字数・精度を両立するフォーマットが定量根拠とともに定義されていること。
3. **入口の置き場所と画面遷移の確定**:
   - 既存 4 タブ構造およびスマホ・PC 双方のレイアウトを崩さない入口配置、表示条件、単一画面完結モーダルの画面遷移・コピーフォールバック・エラー表示仕様が定義されていること。
4. **PR 分割案と設計条件チェックリストの整備**:
   - 各 PR 単独で `npm run verify`（`verify:data` / `typecheck` / `lint` / `test` / `build`）が exit 0 となる PR 分割案と、実装・レビューで照合する設計条件チェックリストが定義されていること。

### 1.3 変えてはいけないこと（不変条件）
- **外部 LLM API の直接呼び出し禁止（`AGENTS.md` §1 / `scripts/verify-data.ts` §4 厳守）**:
  - アプリ・Cloudflare Pages Functions・GAS のいずれからも Gemini API 等の外部 LLM API を直接呼ばず、既存機能と同じ「プロンプト生成＆クリップボードコピー」方式を踏襲する。
- **購入価格・購入情報・感想メモはプロンプトに含めない**:
  - `purchaseInfo`（購入価格・購入日・購入場所）および `tastingNote`（感想メモ）はプロンプトに一切含めない。さらに不要なノイズ・誤解防止のため `referencePrice`（相場目安）・`wantToBuyAgain`・`sources`・`photoIds`・内部メタデータも除外し、ドメイン変換層で型レベルに遮断する。
- **データ形式・同期・GAS・保存先は変更しない（完全な読み取り専用機能）**:
  - `src/types/sake.ts`、`src/storage/*`、`src/services/*`、`src/domain/syncMerge.ts`、`src/domain/validation.ts`、`gas/*`、`functions/*` は一切変更しない。
  - 相談フォームの入力値や出力履歴を IndexedDB や localStorage に保存しない。
- **飲み切り・手放したボトルは対象に含めない**:
  - `status === 'finished'`（飲み切り）、`status === 'disposed'`（手放した）、および `deleted === true`（論理削除済み）のレコードは一切対象に含めない。
- **既存機能の非破壊と品質ルール**:
  - 既存の登録・編集・説明修正・相場目安再推定・まとめて開封・本数調整・一覧表示・検索・下部 4 タブナビゲーションの挙動を変更しない。
  - 画面文言は日本語、コード識別子は英語。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 安易な `any` を使用しない。実データ・秘匿情報はリポジトリに含めない。

---

## 2. アーキテクチャ方針（読み取り専用・プロンプトコピー完結方式）

本機能は、既存の Gemini 連携機能（新規登録・説明修正・相場目安再推定）と比べ、**「出力（コピー）のみで完結し、JSON の貼り戻し・DB 書き込みを一切伴わない」** 点が特徴である。

```mermaid
flowchart LR
  A["家にある酒（useCollection.bottles）<br/>読み取り専用"] --> B["ドメイン純粋関数<br/>src/domain/foodPairingPrompt.ts<br/>・在庫フィルタ＆グループ集約<br/>・プライバシー項目を型レベル除外<br/>・プロンプト生成＆統計計算"]
  U["ユーザー入力<br/>（食事の内容・希望条件）"] --> B
  B --> C["FoodPairingConsultModal<br/>・対象件数・文字数目安を表示<br/>・プレビュー確認（折りたたみ）<br/>・クリップボードへコピー"]
  C --> D["ユーザーが Gemini へ貼り付け<br/>（アプリ外で相談完結）"]
```

### 設計上の原則
1. **副作用ゼロの純粋ドメイン分離**:
   - ボトル抽出・グループ集約・プライバシー遮断・並び順・テキスト整形・プロンプト構築・バリデーション・文字数統計をすべて純粋関数として `src/domain/foodPairingPrompt.ts` に閉じ込める。
   - React コンポーネント（`FoodPairingConsultModal.tsx`）は入力 UI・リアルタイム統計表示・クリップボード操作のみを担い、ドメインロジックは恒常テスト（`tests/foodPairingPrompt.test.ts`）で網羅的に検証する。
2. **既存ドメイン関数の再利用（重複定義の回避）**:
   - グループキー生成は `src/domain/sortAndGroup.ts` の `generateGroupKey` / `normalizeSakeName`、開封経過日数計算は `src/domain/bottleUtils.ts` の `calculateOpenedDays` / `getTodayDateString`、種類順・属性ラベルは `src/domain/categories.ts` の `CATEGORY_ORDER` / `CATEGORY_ATTRIBUTE_LABELS` / `hasVintageYearCategory` をそのまま import して再利用する（既存ドメインファイル自体は変更しない）。
3. **一覧画面の検索・絞り込み状態からの独立**:
   - 相談モーダルは常に「いま家にある全在庫（`inventoryBottles`＝未削除の未開封・開封済み全件）」を母集団として受け取り、一覧画面で掛けている検索キーワードや種類フィルタは引き継がない。一覧で一時的に「日本酒」に絞っていたことを忘れて相談を開き、他カテゴリが暗黙に抜けてしまう事故を防ぐ。

---

## 3. 入力項目の仕様

スマホで晩酌前に 15〜30 秒で入力してコピーできるよう、必須項目は「食事の内容」1 点のみとし、他の条件は既定値付きでワンタップ変更できる構成とする。

### 3.1 入力項目一覧

| 項目名 | プロパティ名（型） | 必須 / 任意 | UI コントロール | 既定値 | 制約・バリデーション |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **食事の内容** | `mealDescription: string` | **必須** | 複数行テキストエリア（3 行） | `''` | 前後空白トリム後 1 文字以上〜最大 500 文字（`maxLength={500}`）。空欄・空白のみの場合はコピーボタン非活性。 |
| **開封済みの扱い** | `openedPreference: OpenedBottlePreference` | 必須（選択式） | 3 択セグメントボタン | 在庫に開封済みが 1 本以上なら `'prefer_opened'`、開封済み 0 本なら `'no_preference'` | `'prefer_opened'`（開封済みを優先）／`'opened_only'`（開封済みのみ）／`'no_preference'`（こだわりなし）。全在庫で開封済みが 0 本の場合、`'opened_only'` は非活性。 |
| **対象にするお酒の種類** | `selectedCategories: SakeCategory[]` | 任意（複数選択） | チップ群（「すべて」＋在庫がある種類のみ本数付きで表示） | `[]`（全種類を対象） | 空配列は全種類を意味する。1 つ以上選択した場合は選択した種類のみに絞り込む。 |
| **提案してほしい本数** | `suggestionCount: SuggestionCountOption` | 必須（選択式） | 2 択ボタン | `3` | `3`（3 本・おすすめ）または `5`（5 本・じっくり比較）。 |
| **その他の希望・気分** | `additionalNote: string` | 任意 | 1〜2 行テキスト入力＋定型補助チップ | `''` | 最大 200 文字（`maxLength={200}`）。空欄ならプロンプトから項目ごと省略。 |
| **味わいの要約を含める** | `includeTasteSummary: boolean` | 任意（トグル） | チェックボックス／スイッチ | `true`（ON） | ON: 各銘柄に `tasteProfile`（なければ `summary`）の最大 60 字要約を付与。OFF: スペック・種類別属性のみで約半分に圧縮。 |

### 3.2 各入力項目の詳細仕様

#### 1. 食事の内容（`mealDescription`）
- プレースホルダ: `例: 鶏の唐揚げ、枝豆、冷奴。味付けはやや濃いめ。`
- 改行は許可する（複数品の箇条書き入力に対応）。プロンプト生成時は前後空白をトリムし、3 連続以上の空行は 2 連続までに正規化する。
- 「和食」「焼き鳥」「チーズと生ハム」のような短い 1 語でも相談できるよう、最小文字数はトリム後 1 文字とする。

#### 2. 開封済みの扱い（`openedPreference`）
| 値 | UI ラベル | リストに含める対象 | プロンプト内の扱い |
| :--- | :--- | :--- | :--- |
| `'prefer_opened'` | **開封済みを優先** | 開封済み＋未開封の両方 | まず `[開封]` のお酒から優先して提案。未開封に特に相性の良い銘柄があれば「未開封からのおすすめ」として別枠で 1〜2 本添える。開封経過日数が長いお酒で合うものがあれば飲み頃・消化の観点も一言添える。 |
| `'opened_only'` | **開封済みのみ** | **開封済みのみ**（未開封はリストから除外） | 掲載リストが開封済みのみであることを明示し、その中だけから選んでもらう。プロンプト文字数も大幅に軽くなる。 |
| `'no_preference'` | **こだわりなし** | 開封済み＋未開封の両方 | 開封済み・未開封の区別にとらわれず、食事との相性そのものを最優先で提案させる。 |

- **エッジケース（開封済み 0 本時）**:
  - 対象在庫（種類絞り込み前）の開封済みが 0 本の場合、モーダル初期値を `'no_preference'` とし、`'opened_only'` ボタンを非活性（「開封済みなし」と補助表示）にする。
  - `openedPreference === 'prefer_opened'` を選択した状態で、種類絞り込みの結果「選択された種類の中に開封済みが 0 本（すべて未開封）」になった場合は、プロンプト本文の開封済み優先文言を自動で「対象のお酒は現在すべて未開封です。食事との相性が最も良いお酒を選んでください。」へ切り替え、矛盾した指示を出さない。

#### 3. 対象にするお酒の種類（`selectedCategories`）
- UI では在庫が 1 本以上存在する種類のみを `SAKE_CATEGORIES` 順でチップ表示し、各チップに在庫本数（例: `日本酒 (42)`）を添える。先頭に「すべての種類」チップを置く。
- 「すべての種類」タップ、または選択中の全チップを解除すると `[]`（全種類対象）に戻る。
- `openedPreference === 'opened_only'` と組み合わせた際、選択した種類に開封済みが 0 本になるケースがある（例: 開封済みは日本酒のみだが「ワイン」を選択）。この場合は対象サマリーに **「条件に一致するお酒がありません。種類の選択や『開封済みの扱い』を見直してください。」** と案内を表示し、コピーボタンを非活性とする。

#### 4. その他の希望・気分（`additionalNote`）とクイック補助チップ
- 自由記述欄の下に、スマホでの入力手間を減らす任意のクイック補助チップを配置する（タップで `additionalNote` に「、」区切りでトグル追加／削除する純粋な入力補助。ドメイン層には単一の `additionalNote: string` として渡す）。
- 補助チップ候補（6 個・コンパクトに折り返し表示）：
  - `さっぱり合わせたい`
  - `しっかり・重めが良い`
  - `燗酒・お湯割りも可`
  - `ソーダ割り・ハイボール向け`
  - `低アルコール寄り`
  - `少し特別な一本を開けたい`
- チップを押さずに自由記述だけでも、両方組み合わせても構わない。

#### 5. 状態のライフサイクル（非永続）
- 読み取り専用・保存先不変の原則に従い、入力状態はモーダル内の React state のみで保持する（IndexedDB / localStorage へ一切書き込まない）。
- コピー成功後もモーダルは自動では閉じない（条件を微調整して再コピーしやすくするため）。ユーザーが入力値を 1 つでも変更した場合は「コピー済み」表示を即座にリセットする。
- モーダルを閉じて再度開いたときは初期状態にリセットする（既存の `ReferencePriceEstimateModal` / `ExplanationCorrectionModal` と統一）。モーダル内にもワンタップで食事内容・条件を初期化できる「入力をクリア」リンク／ボタンを置く。

---

## 4. プロンプトに含めるボトル情報の範囲と形式（大規模コレクション対応）

### 4.1 対象ボトルの厳格なフィルタリングとグループ集約

1. **対象範囲（絶対条件）**:
   - `bottle.deleted === false` かつ `bottle.status === 'unopened' || bottle.status === 'opened'` のみ。
   - `status === 'finished'`（飲み切り）、`status === 'disposed'`（手放した）、`deleted === true`（論理削除済み）は最初に完全除外する。
2. **条件絞り込み**:
   - `openedPreference === 'opened_only'` のときは `bottle.status === 'opened'` のみを残す。
   - `selectedCategories.length > 0` のときは `selectedCategories.includes(bottle.category)` のみを残す。
3. **同一銘柄のグループ集約（重複行の圧縮）**:
   - 既存の `generateGroupKey(bottle)`（`category` ＋ 正規化 `name` ＋ `volumeMl` ＋ ワイン／スパークリングの `vintageYear`）と同一基準でグルーピングし、**同じ銘柄の複数本を 1 行に集約**する。
   - 集約時の内訳計算:
     - `openedCount`: グループ内の `status === 'opened'` 本数
     - `unopenedCount`: グループ内の `status === 'unopened'` 本数
     - `earliestOpenedDate`: グループ内の `status === 'opened'` かつ有効な `openedDate` のうち最も古い日付（`YYYY-MM-DD` 最小値、該当なしは `null`）
     - `earliestOpenedDays`: `earliestOpenedDate` に対応するボトルから `calculateOpenedDays(bottle, todayDate)` で算出した経過日数（`number | null`）
   - グループ内のメタデータ代表値取得（補完ルール）:
     - グループ内ボトルを「開封済み優先 → 開封日古い順 → `id` 昇順」の決定論的順（購入情報に一切依存しない順）に並べ、先頭を基準としつつ、`abv`・`categoryAttributes` の各キー・`description.tasteProfile`・`description.summary` が先頭ボトルで欠損している場合は、同一グループ内の他ボトルから最初に見つかった非空値で補完する。

### 4.2 含める項目（ホワイトリスト）と絶対に含めない項目（ブラックリスト）

プライバシー保護および不変条件を構造的に担保するため、`BottleRecord` を直接プロンプト組み立て関数へ渡さず、最初に `collectPairingGroups` で専用スナップショット型 `PairingBottleGroup`（公開・ペアリング判断項目のみ保持）へ変換する。

#### 含める項目（ホワイトリスト）
| 項目 | 出所 | ペアリング判断上の役割 | 備考 |
| :--- | :--- | :--- | :--- |
| 銘柄名 | `name`（正規化済み） | 候補の特定・提案の主語 | 必須 |
| 種類 | `category` | 大分類（和食に日本酒、肉料理に赤ワイン等） | 種類別見出し（`### 日本酒`）に集約し 1 行ごとの重複記載を削減 |
| 状態・本数 | `openedCount`, `unopenedCount` | 開封済み優先・複数本ある銘柄の把握 | `[開封]` / `[未開封]` / `[開封1/未開封2]` 等 |
| 開封からの経過日数 | `openedDate` → `calculateOpenedDays` | 生酒・ワイン・開栓済み酒の飲み頃・消化優先判断 | 開封済みかつ `openedDate` 入力時のみ（例: `35日`）。開封日の日付文字列ではなく経過日数のみを出力 |
| 容量 | `volumeMl` | 同一銘柄の容量違い（720ml vs 1800ml）識別・開栓しやすさ判断 | 非 null 時のみ（例: `720ml`） |
| アルコール度数 | `abv` | 食中酒としての強さ・割り方提案 | 非 null 時のみ（例: `16%`） |
| 種類別属性 | `categoryAttributes`（ホワイトリストキーのみ） | 赤/白・品種・産地・年・特定名称・精米歩合・ボタニカル・原材料・スタイル・シェリータイプ等の核心情報 | `CATEGORY_ATTRIBUTE_LABELS[category]` の定義順で非空値のみ簡潔出力 |
| 味わい要約 | `description.tasteProfile`（なければ `description.summary`） | 知名度の低い地酒やクラフト酒の香り・甘辛・酸味・ピート・樽感の正確な伝達 | `includeTasteSummary === true` 時のみ。改行除去のうえ最大 **60 文字** に圧縮 |

#### 絶対に含めない項目（ブラックリスト：型レベルで遮断）
- ❌ `purchaseInfo`（`purchasePriceYen` 購入価格、`purchaseDate` 購入日、`purchasePlace` 購入場所）— **要件で明示禁止**
- ❌ `tastingNote`（感想メモ）— **要件で明示禁止**
- ❌ `referencePrice`（相場目安・推測根拠メモ）— 価格情報混入の誤解防止と文字数削減のため除外
- ❌ `description.background`（③背景：蔵元の歴史等）— ペアリング寄与度が低く文字数コスト最大（80〜150 字/本）のため除外
- ❌ `description.servingSuggestion`（④飲み方）— 文字数バランスを優先して除外（Gemini が銘柄・属性・味わい＋今日の食事に合わせて最適な温度帯・割り方を提案できる）
- ❌ `wantToBuyAgain`（個人的な再購入印）
- ❌ `sources`（出典 URL 配列）
- ❌ `photoIds`, `primaryPhotoId`（写真 ID）
- ❌ `id`, `createdAt`, `updatedAt`, `deleted`, `userEditedFields`（内部管理メタデータ）

### 4.3 大規模在庫における文字数・トークン長の定量的検討

仮想ベンチマークとして、数百本規模（例：**160 銘柄（グループ集約後）〜 250 銘柄**）の在庫がある想定ケースで、1 行あたりの情報量と全体長を比較検討した。

| 案 | 1 銘柄あたり構成 | 1 銘柄あたり平均文字数 | 160 銘柄想定時（＋指示文約 600 字） | 250 銘柄想定時 | 評価・判定 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **案 A: JSON 形式（フル情報）** | 解説 4 部含む JSON 配列 | 約 480〜600 字 | **約 78,000〜96,000 字**<br>（約 45k〜60k トークン） | 約 12〜15 万字 | モバイルのクリップボード／Gemini 入力欄で重くなりやすく、長文ノイズ（Lost in the Middle）で提案精度も落ちる。**不採用** |
| **案 B: コンパクト行（スペック＋属性のみ）** | 種類別見出し＋1 行 1 銘柄（解説なし） | 約 45〜55 字 | **約 7,800〜9,400 字**<br>（約 4.5k〜6k トークン） | 約 12,000〜14,500 字 | 非常に軽快だが、マイナー銘柄・地酒・限定品で Gemini が味わいを推測できず精度が落ちる。→ **オプション（味わい要約 OFF）として採用** |
| **案 C: バランス行（スペック＋属性＋味わい要約 60 字以内）** | 種類別見出し＋1 行 1 銘柄＋`tasteProfile`（フォールバック `summary`）最大 60 字 | 約 100〜115 字 | **約 16,600〜19,000 字**<br>（約 9.5k〜12k トークン） | 約 25,600〜29,400 字 | 160 銘柄規模でも 2 万字未満・約 1 万トークンに収まり、スマホでのコピー＆ペーストが軽快かつ Gemini が全銘柄の味わいを正確に踏まえて提案できる。**既定方式として採用** |

#### 長文時の扱い（無断切り捨て禁止・ソフト警告方式）
- 対象銘柄をアプリ側で勝手に途中切り捨て（例: 先頭 100 件で打ち切り）すると、後半のカテゴリ（焼酎・ビール・シェリー・梅酒等）に眠るベストマッチ銘柄が完全に候補から漏れてしまう。
- したがって、**対象となった銘柄リストの無断切り捨ては一切行わない**（切り詰めるのは各行の「味わい要約」の 60 文字上限のみ）。
- 代わりに、生成プロンプトがソフト目安しきい値（`PROMPT_LENGTH_WARN_THRESHOLD = 25000` 文字）を超えた場合、モーダル内に穏やかなガイドを表示する：
  - 例: `プロンプトが長めです（約 27,400 文字）。貼り付けが重い場合は「対象の種類」を絞る、「開封済みのみ」にする、または「味わいの要約を含める」をオフにすると短くできます。`
- ユーザーはワンタップで `includeTasteSummary` を OFF（案 B へ切替）するか種類を絞って即座に文字数を半減できる。

### 4.4 種類別グルーピングと決定論的ソート順（購入情報に非依存）

在庫リストは `SAKE_CATEGORIES` の固定順序（日本酒 → ワイン → スパークリングワイン → ウイスキー → ジン → 焼酎 → ビール → ブランデー → シェリー → ウォッカ → 梅酒・果実酒 → その他）で種類見出しごとにまとめる。対象グループが 0 件の種類は見出しごと省略する。

各種類セクション内のグループ並び順は、**購入日（`purchaseInfo`）をソートキーにすら一切参照しない**以下の決定論的順序とする：
1. **開封済みの有無**: `openedCount > 0` のグループを先、`openedCount === 0`（未開封のみ）を後。
2. **開封経過の古さ（開封済みグループ同士）**: `earliestOpenedDate` が設定されているグループを先とし、日付が古い順（昇順＝早く開けたもの・早めに飲みたいものを先頭へ）。`earliestOpenedDate === null` はその後。
3. **銘柄名**: 正規化銘柄名の辞書順（`a.name.localeCompare(b.name, 'ja')`）。
4. **タイブレーク**: `volumeMl` 昇順（`null` は末尾）→ `vintageYear` 昇順（`null` は末尾）→ `groupKey` 辞書順。

### 4.5 1 行あたりのテキスト整形仕様

1 銘柄（1 グループ）を必ず **1 行の Markdown 箇条書き** として整形する。

```text
- {name} [{statusTag}] {volumeMl?}{abv?} | {formattedAttributes} | 味: {tasteSummary}
```
（※空となるセグメントは区切り記号 `|` ごと省略する）

#### 1. テキスト正規化（行崩れ防止）
- 銘柄名・属性値・味わい要約に含まれる改行（`\r\n`, `\r`, `\n`）・タブ・連続空白はすべて単一半角スペースに置換してトリムする。

#### 2. 状態・本数・開封日数タグ（`[{statusTag}]`）
| 状態内訳 | `earliestOpenedDays` あり（例: `35`） | `earliestOpenedDays` なし（`null`） |
| :--- | :--- | :--- |
| 開封 1・未開封 0 | `[開封(35日)]` | `[開封]` |
| 開封 N (N≥2)・未開封 0 | `[開封{N}本・最古35日]` | `[開封{N}本]` |
| 開封 0・未開封 1 | `[未開封]` | `[未開封]` |
| 開封 0・未開封 N (N≥2) | `[未開封{N}本]` | `[未開封{N}本]` |
| 開封 O・未開封 U（混在） | `[開封{O}(35日)/未開封{U}]` | `[開封{O}/未開封{U}]` |

#### 3. 種類別属性の簡潔フォーマット（`| {formattedAttributes}`）
- `CATEGORY_ATTRIBUTE_LABELS[category]` のキー定義順かつ `Object.hasOwn` 検査でホワイトリスト抽出し、空文字・`null`・`undefined` を除外して ` / ` で連結する。
- 冗長なラベルの繰り返しを避けつつ、値だけでは意味が曖昧な項目のみ短い接頭語／単位を付与する：
  - `ricePolishingRatio`: 値が既に `精米` で始まっていなければ `精米${val}`（例: `45%` → `精米45%`）
  - `vintageYear`: `${val}年`（例: `2021` → `2021年`）
  - `botanicals`: `ボタニカル:${val}`
  - `ingredients`: `原料:${val}`
  - `baseLiquor`: `ベース:${val}`
  - その他（`brewery`, `specificName`, `grapeVarieties`, `region`, `wineType`, `sparklingType`, `distillery`, `ageStatement`, `beerStyle`, `grade`, `sherryType`, `bodega`, `fruit`, `producer`）: 値をそのまま出力（例: `鳳凰酒造 / 精米45% / 純米大吟醸`、`シャルドネ / フランス・ブルゴーニュ / 白 / 2021年`）。

#### 4. 味わい要約（`| 味: {tasteSummary}`）
- `includeTasteSummary === true` のときのみ付与。
- `tasteProfile`（トリム後非空）を優先し、空なら `summary`（トリム後非空）を使用。両方空ならセグメントごと省略。
- 最大文字数: `MAX_TASTE_SUMMARY_CHARS = 60`（Unicode コードポイント数 `Array.from(normalized)` で計測し、サロゲートペアの分断を防ぐ）。60 文字超過時は先頭 59 文字＋`…` に切り詰める。

### 4.6 プロンプト全体テンプレート

貼り戻し不要のため JSON 形式ではなく、**ユーザーがスマホの Gemini 画面でそのまま読みやすく実用的と感じる日本語フォーマット**で回答させる。

```text
あなたはソムリエ・利酒師・バーテンダーの知識を持つお酒の案内役です。
以下の「今日の食事」と「希望条件」に合うお酒を、下記の「手持ちのお酒一覧」の中だけから選んで提案してください。

【重要なルール】
1. 必ず下記の「手持ちのお酒一覧」に記載されている銘柄だけから選んでください。一覧にない銘柄や、買い足しの提案はしないでください。
2. {openedPreferenceInstruction}
3. 提案数は{suggestionCount}本（合うお酒が少ない場合は無理に増やさず、合うものだけ）にしてください。
4. それぞれの提案について、以下の項目をスマホで読みやすく簡潔にまとめてください。
   - 銘柄名（種類・状態）
   - 合う理由（食事の味付け・脂・香り・温度感との相性）
   - おすすめの飲み方・温度帯・割り方（この食事に合わせる前提で）
5. 誇張や過度な美辞麗句は避け、実際に試しやすい具体的な提案にしてください。もし手持ちの中に強く合うものが見当たらない場合は、正直に伝えた上で「比較的合わせやすい次善の候補と飲み方の工夫」を挙げてください。

【今日の食事】
{normalizedMealDescription}

【希望条件】
- 開封済みの扱い: {openedPreferenceLabel}
- 対象の種類: {categoryScopeLabel}
- 提案本数: {suggestionCount}本
{- その他の希望: {normalizedAdditionalNote} ※入力がある場合のみ}

【手持ちのお酒一覧（計 {totalGroups}銘柄・{totalBottles}本／うち開封済み {openedBottles}本）】
※各行の [ ] 内は状態と本数（括弧内は開封からの経過日数）です。

### 日本酒（2銘柄）
- 純米大吟醸 鳳凰 [開封1(35日)/未開封1] 720ml 16% | 鳳凰酒造 / 精米45% / 純米大吟醸 | 味: 洋梨のような華やかな香りと、透明感のある柔らかな旨味。
- 特別純米 銀嶺 [未開封] 1800ml 15.5% | 銀嶺蔵 / 特別純米

### ワイン（1銘柄）
- シャブリ プルミエ・クリュ [開封] 750ml 13% | シャルドネ / フランス・ブルゴーニュ / 白 / 2021年 | 味: 柑橘とミネラル感が際立つ引き締まった辛口。
```

#### `openedPreferenceInstruction`（ルール 2）の動的切り替え
- `openedPreference === 'prefer_opened'` かつ `openedBottles > 0`:
  - `まずは [開封] のお酒を優先して候補を選んでください。開封済みで十分に合うものがあれば開封済み中心で構いませんが、未開封に特に相性の良い銘柄がある場合は「未開封からのおすすめ」として別枠で1〜2本添えてください。開封からの経過日数が長いお酒で食事に合うものがあれば、飲み頃や早めに楽しむ観点も一言添えてください。`
- `openedPreference === 'prefer_opened'` かつ `openedBottles === 0`:
  - `対象のお酒は現在すべて未開封です。食事との相性が最も良いお酒を選んでください。`
- `openedPreference === 'opened_only'`:
  - `下記の一覧は現在開封済みのお酒のみです。この中から食事に合うものを選んでください。`
- `openedPreference === 'no_preference'`:
  - `開封済み・未開封の区別にはこだわらず、食事との相性が最も良いお酒をフラットに選んでください。`

---

## 5. 入口の置き場所・画面遷移・モーダル UI 仕様

### 5.1 入口の配置検討と採用方針

| 案 | 配置場所 | 長所 | 短所 | 判定 |
| :--- | :--- | :--- | :--- | :---: |
| **案 1: 下部ナビを 5 タブ化** | `Navigation.tsx` に「相談」タブ追加 | どの画面からでも 1 タップ | スマホ幅（375〜390px）で 5 等分は窮屈。アプリ主目的（在庫把握）に対する補助機能としては主張が強すぎ、既存ナビ構造の破壊を伴う。 | **不採用** |
| **案 2: 「家にある酒」の件数行に配置** | `App.tsx` の「表示中: ○○本」と「まとめて開封」ボタンの横 | 「家にある酒」の文脈に自然 | スマホ幅で「表示中: XXX本（XXX銘柄）絞り込み中」＋「食事に合う酒」＋「まとめて開封」の 3 要素が 1 行に収まらず折り返し・圧迫が起きる。一覧をスクロールすると隠れる。 | **不採用** |
| **案 3: グローバルヘッダー右上（「家にある酒」タブ表示中のみ）** | `App.tsx` の `sticky top-0` ヘッダー右側（現在空きスペース） | ①ヘッダーは既に `flex items-center justify-between` で右側が空いており、スマホ 360px 幅でも余裕で 1 行に収まる<br>②一覧を下にスクロールして瓶を眺めながらでも常に 1 タップで開ける<br>③「まとめて開封」ボタンや下部 4 タブに一切干渉しない<br>④「飲んだ記録」「データ管理」「選択モード」「在庫 0 本」時は非表示にできノイズにならない | 他のタブ（飲んだ記録・データ管理）からは直接開けない（ただし在庫相談は「家にある酒」タブの文脈で開くのが最も自然であり実用上の支障なし） | **採用** |

#### 入口ボタンの表示条件とデザイン
- **表示条件**: `activeTab === 'inventory' && !isSelectionMode && inventoryBottles.length > 0`
- **配置**: `src/App.tsx` の `<header>` 内コンテナ（`flex items-center justify-between gap-2`）の右側。左側のタイトル領域に `min-w-0` を付与して狭幅でも崩れないようにする。
- **ボタン仕様**:
  - アイコン＋ラベル: `<SparklesIcon className="w-4 h-4 text-amber-600 shrink-0" />` ＋ `食事に合う酒を相談`
  - 視認性とタッチ領域: `min-h-touch px-3 py-1.5 bg-amber-50 hover:bg-amber-100 active:bg-amber-200/70 text-amber-950 border border-amber-200 font-bold text-xs rounded-xl transition flex items-center gap-1.5 whitespace-nowrap shrink-0`
  - 既存の「まとめて開封」（`bg-emerald-50`）と色相を分けつつ、Gemini 相談系（`amber` 基調）のトーンと統一する。

### 5.2 画面遷移

```mermaid
flowchart TD
  INV["家にある酒 一覧<br/>（ヘッダー右上: 食事に合う酒を相談）"] -->|"タップ"| MODAL["FoodPairingConsultModal<br/>（単一画面完結モーダル）"]
  MODAL -->|"食事内容入力・条件調整<br/>（リアルタイムに対象件数＆文字数更新）"| MODAL
  MODAL -->|"「生成されるプロンプトを確認」トグル"| PREVIEW["モーダル内プレビュー展開<br/>（読み取り専用モノスペース枠）"]
  PREVIEW -->|"閉じるトグル"| MODAL
  MODAL -->|"「プロンプトをコピー」タップ"| COPY{"クリップボードコピー"}
  COPY -->|"成功"| COPIED["ボタンを「コピーしました」へ切替<br/>＋ Gemini へ貼り付ける案内を表示<br/>（モーダルは開いたまま維持）"]
  COPY -->|"失敗"| FALLBACK["失敗案内を表示し<br/>プロンプトプレビューを自動展開<br/>（手動選択・コピー可能）"]
  COPIED -->|"条件を微調整"| MODAL
  COPIED -->|"「閉じる」／ × ボタン"| INV
  FALLBACK -->|"「閉じる」／ × ボタン"| INV
  MODAL -->|"「閉じる」／ × ボタン"| INV
```

- **一覧画面の状態保持**: モーダルを開閉しても、「家にある酒」の検索キーワード・種類フィルタ・状態フィルタ・スクロール位置はそのまま維持される。
- **排他制御**:
  - `isSelectionMode` が `true` の間は入口ボタンを表示しない。
  - タブ切替はモーダル表示中（`z-50` オーバーレイ）は操作対象外のため競合しない。

### 5.3 モーダル UI 仕様（`src/components/FoodPairingConsultModal.tsx`）

既存の `ReferencePriceEstimateModal` / `ExplanationCorrectionModal` および [wide-layout-design.md](wide-layout-design.md) のモーダル規格に完全準拠する。

- **シェル・アクセシビリティ**:
  - オーバーレイ: `fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 overflow-hidden sm:overflow-y-auto`
  - 本体: `bg-white w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col shadow-2xl overflow-hidden`
  - 属性: `role="dialog"`, `aria-modal="true"`, `aria-label="食事に合うお酒を相談"`
  - 閉じる手段: ヘッダー右上 `×` ボタンおよびフッター「閉じる」ボタン（入力中の食事内容を誤タップで消さないよう、背景クリックでは閉じない仕様で既存モーダルと統一）。
  - 全タップ対象は `min-h-touch`（44px 以上）を確保する。

- **ヘッダー**:
  - バッジ: `Gemini 相談プロンプト`（`amber` 系ピル）
  - タイトル: `食事に合うお酒を相談`
  - 右上: 閉じる（`×`）ボタン

- **スクロール可能ボディ（上から順）**:
  1. **プライバシー・使い方の安心注記（コンパクト 1 枠）**:
     - 「いま家にあるお酒（未開封・開封済み）と食事の内容から Gemini 用プロンプトを作成します。**購入価格・購入情報・感想メモ・飲み切り／手放したお酒は含まれません。**」
  2. **1. 今日の食事（必須）**:
     - `<label htmlFor="pairing-meal-input">`＋残り文字数表示（例: `0 / 500`）
     - `<textarea id="pairing-meal-input" rows={3} maxLength={500} ...>`
  3. **2. 希望条件**:
     - **開封済みの扱い**: 3 列グリッド（`grid-cols-3 gap-1.5`）の選択ボタン（`開封済みを優先` / `開封済みのみ` / `こだわりなし`）。開封済み 0 本時は `開封済みのみ` を非活性。
     - **提案本数**: 2 列またはインラインボタン（`3本` / `5本`）。
     - **対象にするお酒の種類（任意）**: 「すべての種類」＋在庫が存在する種類チップ（本数付き）。横長になりすぎない `flex flex-wrap gap-1.5`。
     - **その他の希望（任意）**: テキスト入力（`maxLength={200}`）＋クイック補助チップ 6 種（選択中チップは視覚的に強調し、再タップで解除）。
     - **文字数オプション**: チェックボックス「味わいの要約を含める（推奨・精度アップ）」＋補足説明（「オフにすると文字数を約半分に抑えられます」）。
  4. **3. 出力サマリー＆プレビュー**:
     - リアルタイム統計カード（`bg-stone-50 border border-stone-200 rounded-2xl p-3`）:
       - 対象件数: `対象: {totalGroups}銘柄（{totalBottles}本・うち開封済み {openedBottles}本）`
       - プロンプト長目安: `約 {charCount.toLocaleString()} 文字`（食事未入力時は対象リストのみでも計算せず「食事を入力するとプロンプトが生成されます」、または参考値として対象件数を常時表示し、食事入力済みなら実プロンプト文字数を表示）
     - 条件一致 0 件時の警告バナー（`rose` 系）: 「条件に一致するお酒がありません。種類の選択や『開封済みの扱い』を見直してください。」
     - 長文時の案内バナー（`charCount > 25000`、`amber` 系）: 短縮ヒントを表示。
     - 折りたたみボタン: **「生成されるプロンプトを確認」**（食事入力済みかつ対象 1 件以上で展開可能）。展開時は読み取り専用の `<textarea readOnly>`（`font-mono text-[11px] select-text`）を表示し、スマホでも全選択・手動コピーしやすいようにする。
  5. **コピー結果・フォールバック通知**:
     - コピー成功時（`emerald` 系バナー）: 「プロンプトをコピーしました。Gemini を開いて貼り付けて送信してください（結果の貼り戻しは不要です）。」
     - コピー失敗時（`amber` 系バナー）: 「自動コピーできなかったため、下のプロンプト欄から手動でコピーしてください。」＋プレビューを自動展開。

- **フッター（固定）**:
  - 左: 「入力をクリア」テキスト／サブボタン（入力が初期状態と異なる場合のみ活性）
  - 中／右: 「閉じる」ボタン ＋ 主 CTA **「プロンプトをコピー」**（コピー成功時は緑系 `コピーしました`＋`<CheckIcon />`、未入力または対象 0 件時は `disabled`）
  - クリップボードコピー実装は `navigator.clipboard.writeText` を第一選択とし、失敗・非対応環境では不可視 `<textarea>` ＋ `document.execCommand('copy')` へフォールバックする（既存 `ReferencePriceEstimateModal.tsx` と同一方式）。

---

## 6. ドメイン API 設計（`src/domain/foodPairingPrompt.ts`）

### 6.1 エクスポート定数・型定義

```ts
import { BottleRecord, SakeCategory } from '../types/sake';

export const OPENED_BOTTLE_PREFERENCES = [
  'prefer_opened',
  'opened_only',
  'no_preference',
] as const;

export type OpenedBottlePreference = (typeof OPENED_BOTTLE_PREFERENCES)[number];

export const SUGGESTION_COUNT_OPTIONS = [3, 5] as const;
export type SuggestionCountOption = (typeof SUGGESTION_COUNT_OPTIONS)[number];

export const MAX_MEAL_DESCRIPTION_CHARS = 500;
export const MAX_ADDITIONAL_NOTE_CHARS = 200;
export const MAX_TASTE_SUMMARY_CHARS = 60;
export const PROMPT_LENGTH_WARN_THRESHOLD = 25000;

export const PAIRING_QUICK_PREFERENCE_CHIPS = [
  'さっぱり合わせたい',
  'しっかり・重めが良い',
  '燗酒・お湯割りも可',
  'ソーダ割り・ハイボール向け',
  '低アルコール寄り',
  '少し特別な一本を開けたい',
] as const;

/** 相談フォームの入力条件 */
export interface FoodPairingConsultInput {
  mealDescription: string;
  openedPreference: OpenedBottlePreference;
  selectedCategories: SakeCategory[];
  suggestionCount: SuggestionCountOption;
  additionalNote: string;
  includeTasteSummary: boolean;
}

/**
 * プロンプト生成用のプライバシー遮断済みグループスナップショット
 * purchaseInfo / tastingNote / referencePrice / wantToBuyAgain / sources / photoIds は
 * 型定義上いっさい保持しない。
 */
export interface PairingBottleGroup {
  groupKey: string;
  name: string;
  category: SakeCategory;
  volumeMl: number | null;
  abv: number | null;
  vintageYear: number | null;
  formattedAttributes: string[];
  openedCount: number;
  unopenedCount: number;
  earliestOpenedDate: string | null;
  earliestOpenedDays: number | null;
  tasteSummary: string | null;
}

/** 種類別セクション */
export interface PairingCategorySection {
  category: SakeCategory;
  groups: PairingBottleGroup[];
}

/** 対象在庫の集計統計 */
export interface PairingInventorySummary {
  totalGroups: number;
  totalBottles: number;
  openedBottles: number;
  unopenedBottles: number;
  categoryBottleCounts: Array<{ category: SakeCategory; count: number }>;
}

/** プロンプト構築結果 */
export type BuildFoodPairingPromptResult =
  | {
      ok: true;
      prompt: string;
      charCount: number;
      isLongPrompt: boolean;
      summary: Omit<PairingInventorySummary, 'categoryBottleCounts'>;
      sections: PairingCategorySection[];
    }
  | {
      ok: false;
      reason: 'empty_meal' | 'meal_too_long' | 'note_too_long' | 'no_matching_bottles';
      message: string;
    };
```

### 6.2 エクスポート純粋関数一覧

| 関数名 | 責務 |
| :--- | :--- |
| `getInStockPairingInventorySummary(bottles: BottleRecord[]): PairingInventorySummary` | 削除済み・飲み切り・手放したを除外した全在庫の本数・開封本数・種類別本数（`SAKE_CATEGORIES` 順、在庫 1 本以上の種類のみ）を集計する。モーダルの初期値判定（開封済み 0 本チェック）と種類チップ表示に使用。 |
| `createInitialFoodPairingInput(bottles: BottleRecord[]): FoodPairingConsultInput` | 初期入力状態を返す。在庫に開封済みが 1 本以上あれば `openedPreference: 'prefer_opened'`、0 本なら `'no_preference'`。 |
| `toggleQuickPreferenceChip(currentNote: string, chip: string): string` | クイック補助チップのトグル追加・削除を行い、`MAX_ADDITIONAL_NOTE_CHARS` 以内に安全に収める純粋関数（文字数上限を超える場合は変更しない）。 |
| `collectPairingSections(bottles: BottleRecord[], options: { openedPreference: OpenedBottlePreference; selectedCategories: SakeCategory[]; includeTasteSummary: boolean; todayDate?: string }): PairingCategorySection[]` | 未削除の未開封・開封済みのみを抽出し、条件絞り込み・`generateGroupKey` グループ集約・プライバシー遮断スナップショット変換・購入情報非依存ソート・種類別セクション化を行う。 |
| `formatPairingGroupLine(group: PairingBottleGroup, includeTasteSummary: boolean): string` | 1 グループを 1 行の Markdown 箇条書きへ整形する。 |
| `buildFoodPairingPrompt(bottles: BottleRecord[], input: FoodPairingConsultInput, options?: { todayDate?: string }): BuildFoodPairingPromptResult` | 入力検証＋セクション構築＋プロンプト全文生成＋文字数・長文フラグ・集計統計を返すメイン関数。 |

---

## 7. 影響範囲監査（変更対象ファイルと変更禁止ファイル）

### 7.1 変更対象ファイル

| ファイル | 種別 | 変更内容 | 担当 PR |
| :--- | :---: | :--- | :---: |
| `docs/food-pairing-consult-design.md` | 新規 | 本設計書（設計フェーズで作成済み） | PR 1 |
| `README.md` | 変更 | ドキュメント一覧へ本設計書のリンクを追記 | PR 1 |
| `src/domain/foodPairingPrompt.ts` | 新規 | 食事に合うお酒の相談プロンプト生成ドメイン純粋関数群 | PR 1 |
| `tests/foodPairingPrompt.test.ts` | 新規 | `foodPairingPrompt.ts` の恒常テスト一式 | PR 1 |
| `src/components/FoodPairingConsultModal.tsx` | 新規 | 食事に合うお酒の相談モーダル UI（単一画面完結・コピーフォールバック対応） | PR 2 |
| `src/App.tsx` | 変更 | 「家にある酒」タブ表示中かつ非選択モード・在庫あり時のヘッダー右上入口ボタンと `FoodPairingConsultModal` の開閉統合 | PR 2 |

### 7.2 変更禁止ファイル（不変条件の担保対象）
- `src/types/sake.ts`（データモデル完全不変）
- `src/storage/*`, `src/services/*`（IndexedDB・保存先・同期処理完全不変）
- `src/domain/syncMerge.ts`, `src/domain/validation.ts`（同期マージ・スキーマ検証完全不変）
- `src/domain/geminiPrompt.ts`, `src/domain/explanationCorrection.ts`, `src/domain/referencePriceEstimate.ts`（既存の登録・説明修正・相場再推定フロー完全不変）
- `src/domain/sortAndGroup.ts`, `src/domain/categories.ts`, `src/domain/bottleUtils.ts`, `src/domain/searchAndFilter.ts`, `src/domain/bulkOpen.ts`, `src/domain/bottleCountAdjustment.ts`（既存ドメイン関数は import 再利用のみで変更しない）
- `src/components/Navigation.tsx`, `src/components/SearchBar.tsx`, `src/components/BottleGrid.tsx`, `src/components/BottleCard.tsx`, `src/components/BottleDetailModal.tsx`, `src/components/BottleFormModal.tsx`, `src/components/DataManagementView.tsx`（既存画面・下部ナビ完全不変）
- `gas/*`, `functions/*`, `scripts/verify-data.ts`, `src/data/sampleData.ts`（バックエンド・検証スクリプト・サンプルデータ完全不変）

---

## 8. 恒常テスト方針（`tests/foodPairingPrompt.test.ts`）

`AGENTS.md` §3 に従い、恒常テストはドメインロジックのみを対象とし、UI のソース文字列テストは追加しない。

1. **対象ボトルの状態フィルタ・除外検証**:
   - `unopened`（未開封）と `opened`（開封済み）のみが対象となり、`finished`（飲み切り）・`disposed`（手放した）・`deleted: true`（論理削除済み）の銘柄名がプロンプトに一切含まれないこと。
   - 同一銘柄で「開封済み 1 本＋飲み切り 1 本＋手放した 1 本」がある場合、集計も表示も「開封済み 1 本」のみになること。
   - `openedPreference: 'opened_only'` のとき、未開封ボトルが一切含まれないこと。
   - `selectedCategories` 指定時、指定した種類のみが含まれること。
2. **プライバシー・非対象項目の完全遮断検証**:
   - 購入価格（例: `987654`）・購入場所（例: `秘密の購入店XYZ`）・購入日（例: `2025-11-11`）・感想メモ（例: `極秘の感想メモABC`）・相場目安（例: `765432`）・相場補足（例: `極秘の相場根拠DEF`）・解説の背景（`description.background`）・飲み方（`description.servingSuggestion`）・出典 URL（`sources`）を設定したボトルからプロンプトを生成し、これらがいずれも **1 文字も含まれない** こと。
3. **同一銘柄のグループ集約と補完・状態タグ検証**:
   - 同一銘柄・同一容量の複数本（開封＋未開封、複数開封、複数未開封）が 1 行に集約され、状態タグ（`[開封(10日)/未開封1]`、`[開封2本・最古25日]`、`[未開封2本]` 等）が正しく出力されること。
   - ワイン・スパークリングワインのヴィンテージ違い（2020 年 vs 2021 年 vs NV）が別行として分離されること。
   - グループ内で先頭ボトルの解説や属性が空でも、同一グループの別ボトルに値があれば補完されること。
4. **決定論的ソート順（購入情報非依存）検証**:
   - 種類見出しが `SAKE_CATEGORIES` 固定順で出力され、在庫 0 の種類見出しは省略されること。
   - 同一種類内で「開封済み（開封日が古い順 → 開封日なし）→ 未開封（銘柄名順）」に並び、`purchaseInfo.purchaseDate` を変更しても出力が 1 文字も変わらないこと。
5. **テキスト整形・種類別属性・味わい要約の切り詰め検証**:
   - 各 12 種類の主要属性（精米歩合の `精米` 接頭語重複防止、ヴィンテージの `年` 付与、ボタニカル・原材料・ベース酒の接頭語、未知／プロトタイプキー無視）が正しく整形されること。
   - `tasteProfile` が 60 文字を超える場合に 59 文字＋`…` に切り詰められ、サロゲートペア（絵文字等）を含んでも文字化け・分断しないこと。
   - `tasteProfile` が空で `summary` がある場合は `summary` へフォールバックすること。
   - `includeTasteSummary: false` のときは `| 味:` が一切付与されず、プロンプト文字数が大幅に短くなること。
   - 銘柄名・属性値・解説に改行が含まれていても 1 行 1 銘柄の構造が崩れないこと。
6. **入力バリデーション・動的プロンプト指示・補助チップ検証**:
   - `mealDescription` が空／空白のみなら `ok: false, reason: 'empty_meal'`、501 文字以上なら `meal_too_long`。
   - `additionalNote` が 201 文字以上なら `note_too_long`。
   - 絞り込み結果が 0 件なら `no_matching_bottles`。
   - `openedPreference` ごと（`'prefer_opened'` 開封あり／`'prefer_opened'` 開封 0 本／`'opened_only'`／`'no_preference'`）に期待どおりのルール 2 文言が入り、「一覧にない銘柄や、買い足しの提案はしないでください」および指定した `suggestionCount`（3 本 / 5 本）が含まれること。
   - `createInitialFoodPairingInput` が開封済みありで `'prefer_opened'`、開封済み 0 本で `'no_preference'` を返すこと。
   - `toggleQuickPreferenceChip` で追加・重複なしの解除・200 文字上限超過時の保護が正しく動くこと。
7. **大規模在庫スケーラビリティ＆無断切り捨てなし検証**:
   - 180 銘柄（計 220 本、全 12 種類・開封／未開封混在・長文解説付き）の合成在庫で `buildFoodPairingPrompt` を実行し、以下を検証する：
     - 180 銘柄すべてが欠落なくプロンプトに含まれること（無断切り捨てなし）。
     - `includeTasteSummary: true` で 180 銘柄のプロンプト長が実用レンジ（25,000 文字未満）に収まること。
     - `includeTasteSummary: false` でさらに半分程度（12,000 文字未満）へ圧縮されること。
   - 超大規模在庫（例: 300 銘柄・長文解説付き）で `charCount > PROMPT_LENGTH_WARN_THRESHOLD` になった場合に `isLongPrompt === true` となり、かつ全 300 銘柄が欠落なく含まれること。
8. **サンプルデータ連携検証**:
   - `SAMPLE_BOTTLES` に対して `buildFoodPairingPrompt` を実行し、サンプル内の飲み切り・手放したボトルが除外され、未開封・開封済みのみが正常に出力されること。

---

## 9. PR 分割案（全 2 PR）と設計条件チェックリスト

`AGENTS.md` §4 に従い、レビュー単位の明確さと各 PR 単独での `npm run verify` exit 0 を両立する **2 PR** に分割する。

| PR | ブランチ名 | 概要 | 主な対象ファイル |
| :-: | :--- | :--- | :--- |
| **PR 1** | `feat/food-pairing-prompt-domain` | 設計書同梱・`README.md` 更新、食事に合うお酒の相談プロンプト生成ドメイン純粋関数群と恒常テスト一式 | `docs/food-pairing-consult-design.md`, `README.md`, `src/domain/foodPairingPrompt.ts`, `tests/foodPairingPrompt.test.ts` |
| **PR 2** | `feat/food-pairing-consult-ui` | 単一画面完結モーダル UI（`FoodPairingConsultModal`）の実装と、`App.tsx` ヘッダー右上への入口統合 | `src/components/FoodPairingConsultModal.tsx`, `src/App.tsx` |

### PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「対応箇所」「検証方法」を記入して PR 本文に含めること。

#### PR 1 チェックリスト（`feat/food-pairing-prompt-domain`）
- [ ] **外部 LLM API 直呼び出し禁止と読み取り専用設計**: 外部 LLM API 呼び出し・SDK 依存を一切追加せず、プロンプト生成の純粋関数のみで構成されていること
- [ ] **飲み切り・手放した・論理削除ボトルの完全除外**: `deleted === true`・`status === 'finished'`・`status === 'disposed'` がいかなる入力条件でもプロンプトおよび集計に含まれないこと
- [ ] **プライバシー・非対象項目の型レベル遮断**: `purchaseInfo`（購入価格・購入日・購入場所）・`tastingNote`（感想メモ）・`referencePrice`・`wantToBuyAgain`・`sources`・`photoIds`・`description.background`・`description.servingSuggestion` がプロンプトおよびソート順に一切含まれないこと
- [ ] **入力仕様と動的プロンプト指示の準拠**: 食事内容（必須・最大 500 字）、開封済みの扱い（`'prefer_opened'` 開封あり／0 本自動切替・`'opened_only'`・`'no_preference'`）、種類絞り込み、提案本数（3 / 5 本）、その他希望（最大 200 字・補助チップトグル）、味わい要約 ON/OFF が設計書 §3・§4.6 どおり動作し、一覧外銘柄・買い足し提案禁止ルールが含まれること
- [ ] **大規模在庫スケール対応とフォーマット仕様**: `generateGroupKey` 基準で同一銘柄が 1 行へ集約され、種類別見出し（`SAKE_CATEGORIES` 順）・購入情報非依存ソート・種類別属性簡潔整形・味わい要約 60 文字上限・無断切り捨てなし・長文警告フラグ（25,000 文字超）が設計書 §4 どおり実装されていること
- [ ] **既存データ形式・同期・既存ドメインの完全不変**: `src/types/sake.ts`・`src/storage/*`・`src/services/*`・`src/domain/syncMerge.ts`・`src/domain/validation.ts`・`src/domain/geminiPrompt.ts`・`gas/*`・`functions/*` 等に変更がないこと
- [ ] **恒常テストと標準検証**: `tests/foodPairingPrompt.test.ts` に設計書 §8 の全テストケース（大規模在庫スケール検証含む）が実装され、`npm run verify`（data / types / lint / test / build）が exit 0 であること

#### PR 2 チェックリスト（`feat/food-pairing-consult-ui`）
- [ ] **入口配置と表示条件の準拠**: グローバルヘッダー右上に「食事に合う酒を相談」ボタンが配置され、`activeTab === 'inventory' && !isSelectionMode && inventoryBottles.length > 0` のときのみ表示され、下部 4 タブナビゲーションおよび「まとめて開封」ボタンと干渉しないこと
- [ ] **一覧フィルタからの独立性と読み取り専用動作**: 相談モーダルは常に家にある全在庫（`inventoryBottles`）を母集団とし、一覧側の検索・絞り込み状態に影響されず、かつモーダル開閉後に一覧状態が保持されること。IndexedDB・localStorage への書き込みを一切行わないこと
- [ ] **入力フォーム・エッジケース制御**: 食事内容（必須・文字数カウント）、開封済みの扱い（開封済み 0 本時は `'opened_only'` 非活性＆既定 `'no_preference'`）、在庫のある種類のみのチップ選択、提案本数、その他希望＋クイック補助チップ、味わい要約トグル、入力クリアが設計書 §3・§5.3 どおり動作すること
- [ ] **対象サマリー・文字数案内・プレビュー確認**: 対象銘柄数・本数・開封本数・プロンプト文字数目安がリアルタイム表示され、条件一致 0 件時のコピー抑止、25,000 文字超時の短縮ヒント、折りたたみ式プロンプトプレビューが機能すること
- [ ] **出力完結型コピー体験とフォールバック**: JSON 貼り戻し UI を持たず、「プロンプトをコピー」でクリップボードコピー（`navigator.clipboard.writeText` → `execCommand('copy')` フォールバック）を行い、成功時は完了表示しつつモーダルを維持（入力変更でコピー済み表示リセット）、失敗時はプレビュー自動展開で手動コピー案内を出すこと
- [ ] **レスポンシブ UI とアクセシビリティ**: スマホ幅（360〜390px、`h-dvh max-h-dvh`、ヘッダー 1 行収まり）と PC 幅（`md:max-w-2xl`）に対応し、`role="dialog"` / `aria-modal="true"` および全タップ対象 44px 以上（`min-h-touch`）を満たすこと
- [ ] **非対象ファイルの不変と標準検証**: `src/types/sake.ts`・`src/storage/*`・`src/services/*`・`src/components/Navigation.tsx`・`gas/*`・`functions/*` に変更がなく、`npm run verify`（data / types / lint / test / build）が exit 0 であり、抑制コメントや安易な `any` が含まれないこと

---

## 10. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータを読み込んだ状態で、スマホ幅（390px）および PC 幅（1280px）の両方で以下を確認する。

1. **入口の表示条件とレイアウト確認**:
   - 「家にある酒」タブでヘッダー右上に「食事に合う酒を相談」ボタンが 1 行で収まって表示されること。
   - 一覧を下にスクロールしてもヘッダーに追随してタップ可能であること。
   - 「飲んだ記録」「データ管理」タブへ切り替えるとボタンが非表示になること。
   - 「家にある酒」で「まとめて開封」選択モードに入るとボタンが非表示になり、終了すると再表示されること。
2. **基本フロー（食事入力 → プレビュー確認 → コピー）**:
   - 「食事に合う酒を相談」をタップしてモーダルが開くこと。
   - 食事内容が空のとき「プロンプトをコピー」ボタンが非活性であること。
   - 食事内容に例（`焼き鳥（塩）、冷奴`）を入力し、希望条件（既定: `開封済みを優先` / `3本` / `味わい要約 ON`）のまま「生成されるプロンプトを確認」を開く。
   - 生成されたプロンプトに以下を確認する：
     - サンプルデータの未開封・開封済みボトルのみが含まれ、飲み切り・手放したボトルが含まれないこと。
     - 同一銘柄（`純米大吟醸 鳳凰` 開封 1 本＋未開封 1 本）が 1 行（`[開封1(...)/未開封1]`）に集約されていること。
     - 購入価格（`3850` 等）・購入場所（`はせがわ` 等）・購入日・感想メモ・相場目安（`4000` 等）が一切含まれないこと。
     - 一覧外の銘柄や買い足しを提案しないルールが含まれていること。
   - 「プロンプトをコピー」をタップし、コピー完了表示と Gemini への貼り付け案内が出ること（モーダルは閉じないこと）。
   - コピー結果を実際に Gemini へ貼り付け、手持ち銘柄だけから読みやすい提案が返ることを確認する。
3. **条件切り替え・短縮オプション・エッジケース確認**:
   - 「開封済みのみ」に切り替えると、対象件数・文字数が減少し、未開封ボトルがプレビューから消えること。
   - 種類チップで特定の 1 種類を選ぶと、その種類のみに絞られること。開封済みがない種類＋「開封済みのみ」を選んだときに 0 件案内が出てコピーボタンが非活性になること。
   - 「味わいの要約を含める」をオフにすると `| 味:` が消えて文字数が大きく減ること。
   - クイック補助チップをタップすると「その他の希望」へ追加され、再タップで解除されること。
   - コピー後に食事内容や条件を変更すると「コピーしました」表示が「プロンプトをコピー」に戻ること。
4. **一覧状態の保持・データ非変更確認**:
   - 「家にある酒」で種類フィルタ（例: `ワイン`）を掛けた状態から相談モーダルを開いたとき、モーダル内は全在庫が対象になっており、モーダルを閉じた後も一覧の `ワイン` フィルタが維持されていること。
   - リロード前後でボトル件数・内容・同期状態に一切変化がないこと。

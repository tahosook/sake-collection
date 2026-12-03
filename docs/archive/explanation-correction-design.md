# sake-collection 説明の修正 機能設計書

作成日: 2026-11-29  
作成者: Argon (Antigravity)  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
参照文書: [AGENTS.md](../../AGENTS.md) ／ [requirements.md](../requirements.md) ／ [architecture.md](../architecture.md) ／ [step2-design.md](step2-design.md) ／ [wide-layout-design.md](wide-layout-design.md)

---

## 1. 目的・完了条件・不変条件

### 目的
登録済みのお酒の解説（Gemini が生成した 4 部構成の説明）に誤りがあった場合（例: 同名の別銘柄と取り違えた、蔵元や製法の説明が不正確だった等）に、ユーザーが正しい情報源の URL を指定し、その URL の内容をもとに Gemini で説明を作り直し、**現在の説明と修正案を見比べて確定したときだけ保存できる**ようにする。

### 完了条件
1. **入口と確認保存フロー**:
   - 入口はボトルの詳細画面（`BottleDetailModal`）および編集画面（`BottleFormModal` の既存ボトル編集時）に設ける。
   - 正しい情報源の URL を入力 → 修正案を生成・取り込み → 現在の説明と修正案を見比べて、**ユーザーが明示的に確定したときだけ保存・反映される**こと（自動上書きは一切行わない）。
2. **登録時と同一の説明ルール・出典記録**:
   - 4 部構成（①ひとことで／②味わい／③背景／④飲み方）、目安 300〜500 字、種類別の記述軸（`CATEGORY_DESCRIPTION_AXES`）、ネットで裏が取れた事実のみを記述し不明な点は「不明」と明記、宣伝文句・誇張禁止という登録時と同一のルールを適用すること。
   - 出典 URL を保持し、**ユーザーが渡した URL は出典（`sources`）として確実に記録される**こと。
3. **失敗・URL 取得不可時の非破壊と理由通知**:
   - 生成に失敗した場合や、指定 URL の内容が取得できない・別銘柄である・情報不足である場合は、**現在の説明と出典を一切変更せず**、理由が分かる形でユーザーに伝えること。
4. **標準検証コマンドの通過**:
   - 各 PR 単独で `npm run verify`（`verify:data` / `typecheck` / `lint` / `test` / `build`）が exit 0 で通ること。

### 変えてはいけないこと（不変条件）
- **`BottleRecord` / `PhotoRecord` / `BackupData` のスキーマ完全不変**: `src/types/sake.ts` は変更しない。
- **同期ロジック・バックエンド完全不変**: `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `functions/*` は変更しない。
- **登録時の Gemini 相談フロー（新規登録の説明生成）完全不変**: `src/domain/geminiPrompt.ts`, `src/components/GeminiConsultSection.tsx`, `src/components/GeminiBatchImportModal.tsx` は変更しない。新規登録モード（`BottleFormModal` の `isEditing === false`）の画面と挙動は一切変えない。
- **外部 LLM API の直接呼び出し禁止（`AGENTS.md` §1 / `scripts/verify-data.ts` §4 厳守）**: アプリ・Cloudflare Pages Functions・GAS のいずれからも Gemini API 等の外部 LLM API を直接呼び出さず、プロンプト生成＋JSON 取り込み方式で実現する。
- **他フィールド・写真の非破壊**: 説明の修正によって銘柄名・種類・容量・度数・状態・日付・種類別属性・購入情報・相場目安・感想メモ・また買いたい印・写真は一切変更しない。
- **言語と品質ルール**: 画面文言は日本語、コード識別子は英語。`@ts-ignore` / `eslint-disable` / 安易な `any` を入れない。

---

## 2. 既存データモデルの適合性確認と代替案検討

### 2.1 `BottleRecord` の既存フィールドで足りるかの検証結果
`src/types/sake.ts` の定義を確認した結果、**既存フィールドのみで本機能の全要件を満たせる（スキーマ変更は不要）**。

| 既存フィールド | 型 | 本機能での役割・適合性 |
| :--- | :--- | :--- |
| `description` | `SakeDescription \| null` | `{ summary, tasteProfile, background, servingSuggestion }` の 4 部構成をそのまま保持できる。**十分**。 |
| `sources` | `DescriptionSource[]` | `{ title?: string; url: string }[]` として、ユーザーが渡した URL および参照元ページのタイトル・URL を複数件保持できる。`validateBottleRecord`（`http:` / `https:` かつ有効ホスト名の `new URL()` 検証）にもそのまま適合。**十分**。 |
| `userEditedFields` | `string[]` | 説明修正の確定時に `'description.summary'`, `'description.tasteProfile'`, `'description.background'`, `'description.servingSuggestion'`, `'sources'` を重複なく記録することで、後から編集画面の汎用 Gemini 再取り込みを行っても修正済み説明が上書きされなくなる。**十分**。 |
| `updatedAt` | `string` (ISO 8601 UTC) | 説明修正の確定保存時に現在 UTC 時刻へ更新することで、既存の LWW 同期（`syncMerge` / `syncService` / `gas/Code.gs`）を変更せず他端末へ自動伝播できる。**十分**。 |

#### 本機能で変更しない `BottleRecord` フィールド（完全保護）
`id`, `createdAt`, `deleted`, `name`, `category`, `abv`, `volumeMl`, `categoryAttributes`, `status`, `openedDate`, `finishedDate`, `disposedDate`, `tastingNote`, `wantToBuyAgain`, `purchaseInfo`, `referencePrice`, `photoIds`, `primaryPhotoId`

### 2.2 既存フィールドでは表現できない観点と本設計での扱い・代替案
完了条件の達成には不足はないが、将来的に検討対象となり得る 3 点について整理する。

1. **修正履歴（修正前の説明・修正日時・修正回数）の保持**
   - **現状**: `BottleRecord.description` は最新 1 世代のみ、`updatedAt` はボトル全体の最終更新日時。
   - **本設計での扱い**: 比較確認モーダル上で確定前に現在値と修正案を見比べられるため、確定後の過去版履歴は保持しない。
   - **将来の代替案**: 履歴保存が必要になった場合、端末ローカル限定（非同期）なら IndexedDB に独立ストアを追加する案があるが、端末間同期まで行う場合は `BottleRecord` スキーマ拡張（`schemaVersion: 2` 移行＋GAS 対応）が必要。
2. **出典の種別（初回登録時の出典 vs ユーザー指定の修正出典）の区別**
   - **現状**: `DescriptionSource` は `{ title?: string; url: string }` のみで種別・日時メタデータはない。
   - **本設計での扱い（代替案）**: 説明修正を確定した際は、誤情報時代の旧 `sources` を引きずらないよう**新しい説明の出典リストで `sources` を置き換え、ユーザーが渡した URL を配列先頭（最優先）に配置**する。もしユーザーが旧出典も残したい場合は、編集画面の既存の出典追加欄から手動管理できる。
3. **同一銘柄の複数本レコードへの一括反映**
   - **現状**: `sake-collection` のデータモデルは「1 本＝1 レコード」。
   - **本設計での扱い**: 説明修正は開いている 1 本（`bottle.id`）に対してのみ適用する（意図しない他個体の上書きを防ぐ）。同一銘柄の他ボトルへの展開が必要になった場合は、別機能として明示選択 UI を検討する。

---

## 3. アーキテクチャ方針（プロンプト＋JSON 取り込み方式の採用理由）

本機能は、登録時と同じく **「アプリで専用プロンプト生成＆コピー → ユーザーが Gemini（Web／アプリ）で実行 → 返答 JSON をアプリへ貼り付けて検証・比較・確定保存」** 方式を採用する。

### サーバー経由の URL 取得＋外部 LLM API 直呼び出し案を採らない理由
1. **開発ルール違反の回避**: `AGENTS.md` §1 は「アプリから外部 LLM の API を直接呼ばない（AI 連携は Gemini 相談のプロンプト＋JSON 取り込み方式）」と明記しており、`scripts/verify-data.ts` §4 が `src/` / `functions/` / `gas/` / `package.json` への外部 LLM API エンドポイント・SDK 参照を `npm run verify` で機械的に禁止している。
2. **運用・セキュリティ境界の維持**: API キー管理・従量課金・Cloudflare Pages 環境変数追加・任意 URL 取得に伴う SSRF 防御・認証付き／JS 動的描画サイトの取得限界といった新規インフラリスクを一切持ち込まない。
3. **既存 UX との一貫性**: ユーザーが普段使い慣れた Gemini アプリ／Web の Web 閲覧機能（URL コンテキスト・検索グラウンディング）をそのまま活用でき、アプリ側はプロンプト構築・厳密検証・Before/After 比較・安全な保存に専念できる。

---

## 4. 主要設計決定事項

### 4.1 入口の配置と 2 つの起動モード
入口は既存のボトル詳細フローおよび編集フローの 2 箇所とし、どちらも共通の専用モーダル **`ExplanationCorrectionModal`** を開く。

| 起動元 | 表示条件 | ボタン配置・文言 | 起動モード (`mode`) | 確定時の動作 |
| :--- | :--- | :--- | :--- | :--- |
| **ボトル詳細モーダル**<br>(`BottleDetailModal`) | 常に表示（既存ボトル） | セクション 6「お酒の解説」ヘッダー右上にボタンを配置。<br>・解説あり時: **「説明を修正する」**<br>・解説なし時: 解説セクション枠を表示し「解説はまだ登録されていません」＋ **「URLから説明を作成」** | `'save'` | `applyExplanationCorrection` で `BottleRecord` を更新し、`updateBottle` 経由で即座に IndexedDB へ保存。詳細モーダルを最新化し、完了通知バナーを表示。 |
| **ボトル編集モーダル**<br>(`BottleFormModal`) | **`isEditing === true` のみ**<br>（新規登録時は非表示） | 「お酒の解説（4部構成・任意）」セクションヘッダー右上にボタン **「URLから説明を修正」** を配置。 | `'applyToForm'` | 編集フォームの 4 部入力欄（`summary`, `tasteProfile`, `background`, `servingSuggestion`）・`sources`・`userEditedFields` へ反映して修正モーダルを閉じる。最終的な DB 保存は編集フォームの「更新を保存」ボタン押下時（キャンセルすれば破棄）。 |

> [!NOTE]
> `BottleDetailModal` から編集モーダルを経由せずに直接修正・保存できるため最短ステップで完結しつつ、編集モーダルで他項目を編集中でも未保存の編集内容を失わずに説明修正を行える。

### 4.2 URL 入力とバリデーション仕様
- **入力構成**:
  1. **正しい情報源の URL（必須・1 件目）**: `<input type="url">` で入力（例: 蔵元・ワイナリー・蒸留所・正規輸入元・酒販店の商品ページ URL）。
  2. **追加の参考 URL（任意・最大 2 件追加可、合計最大 3 件）**: 公式サイト＋正規輸入元など複数ページを参照させたい場合に対応。基本は 1 件のみで即進行可能。
  3. **修正ポイントの補足メモ（任意・1 行テキスト、最大 200 文字）**: 「別銘柄の説明になっている」「裏ラベルと精米歩合が違う」など Gemini に伝えたい誤りの指摘を任意で添えられる。
- **URL 検証ルール（純粋関数 `validateCorrectionUrl`）**:
  - 前後空白をトリム。空文字はエラー。
  - `new URL(trimmed)` で構文解析できること（`validateBottleRecord` と同一基準）。
  - プロトコルが `http:` または `https:` であること（`javascript:`, `data:`, `file:` 等は拒否）。
  - `hostname` が空でなく、`localhost` / IPv4 ループバック（`127.x.x.x`）・プライベートアドレス（`10.x.x.x`, `192.168.x.x`, `172.16-31.x.x`）・IPv6 ループバック（`[::1]`）でないこと（外部から Gemini が参照できないローカル URL を入口で弾き、公開ページ URL の入力を案内する）。
  - 複数 URL 間で正規化後 URL（`new URL(u).href`）が重複する場合は 1 件に統合する。

### 4.3 説明修正用プロンプト仕様
純粋関数 `buildExplanationCorrectionPrompt(context, options)`（新規 `src/domain/explanationCorrection.ts`）がプロンプトを構築する。

- **登録時ルールの完全共有**:
  - `src/domain/geminiPrompt.ts` から既存の `CATEGORY_DESCRIPTION_AXES` をそのまま import して使用し、種類別の記述軸（②味わい／③背景／④飲み方）を登録時と完全一致させる。
  - `src/domain/geminiPrompt.ts` 自体は 1 行も変更しない。
- **プライバシー保護（`AGENTS.md` §6）**:
  - プロンプトに含めるのは対象ボトルの一般情報（`name`, `category`, `volumeMl`, `abv`, `categoryAttributes` の非空項目、現在の `description`）と、ユーザーが入力した URL・修正ポイントメモのみ。
  - **個人の購入情報（購入日・購入場所・購入価格）や感想メモ（`tastingNote`）は一切プロンプトに含めない**。
- **URL 取得不可・不一致時の明示エラー出力指示**:
  - URL のページが取得できない（404／403／ログイン必須／読み込み不可等）、ページ内容が対象のお酒と別物、または裏付け情報が不足している場合は、**推測で補完・創作せず必ず失敗用 JSON（`status: "error"`, `errorCode`, `reason`）を出力する**よう厳格に指示する。

#### プロンプトテンプレート構成
```text
登録済みのお酒の解説（4部構成）に誤りがあるため、指定する正しい情報源URLの内容をもとに解説を作り直してください。
挨拶や補足文は一切含めず、下記のJSON形式のコードブロック1つだけを出力してください。

【対象のお酒】
- 銘柄名: {name}
- 種類: {category}
- 容量: {volumeMl}ml（※ある場合のみ）
- 度数: {abv}%（※ある場合のみ）
- 種類別属性: {ラベル: 値, ...}（※ある場合のみ）
- ユーザーからの修正ポイント: {correctionNote}（※入力がある場合のみ）

【現在の解説（誤りが含まれる可能性があるため流用禁止）】
- ①ひとことで: {current.summary または 未登録}
- ②味わい: {current.tasteProfile または 未登録}
- ③背景: {current.background または 未登録}
- ④飲み方: {current.servingSuggestion または 未登録}

【正しい情報源URL（最優先で参照すること）】
1. {submittedUrls[0]}
（2件目以降があれば列挙）

【{category}の解説（description）の記述軸】
- ②味わい: {axes.tasteAxis}
- ③背景: {axes.backgroundAxis}
- ④飲み方: {axes.servingAxis}

【厳守する正確さの原則】
1. 指定された情報源URLの内容を中心に、信頼できるWeb情報（公式サイト・蔵元/蒸留所・正規輸入元・酒販店等）で裏付けが取れた事実のみを書いてください。
2. 現在の解説の内容は誤っている前提とし、指定URLで裏が取れない限り引き継がないでください。
3. 不確かな情報は絶対に推測で埋めず、解説文中に「不明」と明記してください。
4. 文体は事実ベースで淡々と書き、「至高の」「極上の」「奇跡の」といった宣伝文句や誇張は禁止します。
5. 解説（description）は4部構成（①ひとことで ②味わい ③背景 ④飲み方）とし、文字数は4部合計で300〜500字を目安としますが、不明点が多い場合は正確さを最優先して短くなって構いません。
6. sources 配列には、指定された情報源URLを必ず含め、補足で参照した信頼できるURLがあればあわせて記載してください。
7. 指定されたURLの内容を取得・閲覧できない場合（404、アクセス制限、ログイン必須、リンク切れ等）、対象のお酒と別の商品のページである場合、または裏付け情報が不足している場合は、推測で説明を作らず必ず【失敗時JSONフォーマット】で出力してください。
※出力する JSON 内には /* */ や // などのコメントを一切含めないでください（純粋な JSON のみを出力してください）。

【成功時JSONフォーマット】
```json
{
  "status": "ok",
  "description": {
    "summary": "① ひとことで（概要と特徴、1〜2文）",
    "tasteProfile": "② 味わい（種類に応じた軸で淡々と記述）",
    "background": "③ 背景・歴史（生産者の所在地や歴史、製法・原材料等）",
    "servingSuggestion": "④ おすすめの飲み方（適温・グラス・割り方・合う料理等）"
  },
  "sources": [
    {
      "title": "参照元のサイト名またはページタイトル",
      "url": "https://example.com/..."
    }
  ]
}
```

【失敗時JSONフォーマット（URL取得不可・別銘柄・情報不足の場合）】
```json
{
  "status": "error",
  "errorCode": "URL_FETCH_FAILED",
  "reason": "指定されたURLの内容を取得できませんでした（具体的な理由）"
}
```
※errorCode は次から選択: "URL_FETCH_FAILED"（URL内容を取得できない）, "CONTENT_MISMATCH"（対象のお酒と別商品のページ）, "INSUFFICIENT_INFO"（裏付け情報が不足）, "GENERATION_FAILED"（その他の生成失敗）
```

### 4.4 JSON 検証・失敗ハンドリング・出典記録保証
純粋関数 `parseAndValidateExplanationCorrectionJson(rawInput, { submittedUrls })` が、Gemini の回答テキストを厳密検証し、3 つの結果型のいずれかを返す。

#### 検証分岐とエラーメッセージ設計
| ケース | 判定条件 | 戻り値 / 画面表示 | 現在の説明への影響 |
| :--- | :--- | :--- | :--- |
| **1. 明示的失敗 JSON**<br>(URL 取得不可・別銘柄・情報不足など) | `obj.status === 'error'`、または `obj.errorCode` / `obj.error` が非空で存在する（fail-closed: 不完全な `description` が同居していてもエラー優先） | `success: false`, `failureKind: 'gemini_reported'`, `errorCode`, `errors`。コード別の見出し＋Gemini の `reason`＋対処ヒントを表示。 | **変更なし** |
| **2. 構文・スキーマエラー**<br>(出力切れ・自然文のみ・4部全空など) | `extractJsonFromText` 後の `JSON.parse` 失敗、配列または非オブジェクト、`description` 欠落／非オブジェクト、4部いずれかが文字列以外の型、または 4 部すべて空文字 | `success: false`, `failureKind: 'invalid_json' \| 'invalid_schema'`, `errors`。具体的な原因（例: URL 取得失敗の自然文がそのまま返った可能性、出力途中切れ、必須フィールド欠落）を表示。 | **変更なし** |
| **3. 正常な修正案** | `status` が `'ok'` または省略で、有効な `description`（4部のうち 1 部以上が非空文字列）を含む | `success: true`, `data: { description, sources, characterCount }`, `warnings`。比較・確認画面へ遷移。 | **確定前は変更なし** |

#### `errorCode` 別の既定メッセージと対処ヒント
- `URL_FETCH_FAILED`: 「指定された URL の内容を取得できませんでした」＋ヒント「URL の誤り・リンク切れ・ログイン必須ページでないか確認し、公開されている公式ページ等の URL で再度お試しください。」
- `CONTENT_MISMATCH`: 「指定された URL は対象のお酒と異なる商品のページです」＋ヒント「対象ボトル（銘柄名・ヴィンテージ・特定名称等）と一致する商品ページの URL を指定してください。」
- `INSUFFICIENT_INFO`: 「指定された URL には解説を作成するための十分な情報がありませんでした」＋ヒント「商品スペックや味わいの記載がある公式サイト・正規販売店ページの URL を指定するか、参考 URL を追加してください。」
- `GENERATION_FAILED`（および未知コード）: 「説明の生成に失敗しました」＋ヒント「もう一度 Gemini で実行するか、別の情報源 URL をお試しください。」

#### 警告（通す・比較画面に表示）
- 4 部のうち一部が空欄の場合: 「解説の 4 部のうち一部が空欄です（不明な項目は『不明』と記載することを推奨します）。」
- 4 部合計文字数が 500 字を超過した場合: 「解説の合計文字数が目安（300〜500字）を超えています（現在: N字）。」
  - ※不明点が多く 300 字未満になるケースは登録時ルールで許容されているため警告ではなく文字数表示のみ行う。
- Gemini の `sources` に不正な URL（`http:`/`https:` 以外や壊れた URL）が含まれていた場合: その項目のみ除外し「不正な形式の出典 URL『...』を除外しました。」を警告表示。

#### 渡された URL の出典記録保証（`mergeSubmittedUrlsIntoSources`）
1. ユーザーが入力した `submittedUrls`（検証済み）を先頭から順に並べる。
2. Gemini の `sources` から `new URL()` 検証を通過した有効エントリを抽出する。
3. `submittedUrls` の各 URL と正規化一致（`new URL(u).href`）するエントリが Gemini 側にあれば、その `title` を引き継ぐ（なければ `{ url }` として記録）。
4. Gemini が追加で返した他の有効な出典 URL（`submittedUrls` と重複しないもの）を後続に追加する。
5. これにより、**Gemini が `sources` 配列を空にしたり指定 URL を書き落とした場合でも、渡された URL が必ず `sources` に記録される**ことをドメイン層で 100% 保証する。

### 4.5 比較・確認ビューと確定保存ルール
- **差分算出（`diffSakeDescriptions`）**:
  - 4 部それぞれについて `current` と `proposed` のトリム後文字列を比較し、変更有無（`changedFields`）と変更件数を算出する。
- **レスポンシブ比較レイアウト（`wide-layout-design.md` 準拠）**:
  - モーダル幅: `w-full max-w-lg md:max-w-3xl lg:max-w-4xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[92vh] sm:rounded-3xl flex flex-col`（モバイル全画面高さ固定＋デスクトップ広幅比較）。
  - `< md`（スマホ幅）: 項目別（①〜④および出典）に「現在の説明（薄灰枠）」→「修正案（琥珀/エメラルド強調枠）」を縦並びで比較。
  - `>= md`（タブレット・PC 幅）: 左カラム「現在の説明」／右カラム「修正案（新しい説明）」の 2 カラム並列比較。
  - 変更があるパートに「変更あり」バッジを表示。現在が未登録（`null`）のボトルは現在側に「（未登録）」と明示。
  - 修正案ヘッダーに合計文字数（例: `合計 392字（目安: 300〜500字）`）を表示。
  - 出典比較では、ユーザーが渡した URL に「指定URL」バッジを表示し、確定時に出典リストが新しい内容へ更新されることを明示する。
- **確定とキャンセル**:
  - **キャンセル／右上の閉じるボタン**: 何も変更・保存せずモーダルを閉じる。
  - **戻る（JSON 貼り付けに戻る）**: 入力済みの URL と貼り付け JSON を保持したままステップ 2 へ戻る。
  - **確定ボタン**:
    - `mode === 'save'`（詳細モーダル起点）: **「この内容で説明を保存する」** → `isSubmitting` で二重実行防止しつつ DB 保存。保存エラー時はモーダル内にエラー表示して閉じない。
    - `mode === 'applyToForm'`（編集モーダル起点）: **「この内容を編集フォームに反映する」** → フォーム状態へ反映して修正モーダルを閉じ、編集フォーム内に「修正案を反映しました。『更新を保存』を押すと確定します。」の通知を表示。

---

## 5. 画面遷移と状態の流れ

### 5.1 全体の画面遷移図

```mermaid
flowchart TD
    Detail["BottleDetailModal<br/>（ボトル詳細）"] -->|"「説明を修正する」<br/>（mode: save）"| OpenModal["ExplanationCorrectionModal 起動"]
    EditForm["BottleFormModal<br/>（既存ボトル編集のみ）"] -->|"「URLから説明を修正」<br/>（mode: applyToForm）"| OpenModal

    OpenModal --> Step1["Step 1: URL入力・プロンプト作成<br/>（正しい情報源URL 1〜3件 ＋ 任意メモ）"]
    Step1 -->|"URL検証エラー"| Step1Err["URLエラー表示<br/>（現在の説明は不変）"]
    Step1Err --> Step1
    Step1 -->|"「プロンプトを作成してコピー」"| CopyPrompt["修正プロンプト生成・コピー"]
    CopyPrompt --> Step2["Step 2: Gemini回答JSON貼り付け"]

    Step2 -->|"「URL入力に戻る」"| Step1
    Step2 -->|"「修正案を確認する」"| ValidateJson["parseAndValidateExplanationCorrectionJson"]

    ValidateJson -->|"明示エラーJSON<br/>（URL取得不可 / 別銘柄 / 情報不足）"| ErrDisplay["理由と対処ヒントを赤枠表示<br/>（現在の説明は一切変更しない）"]
    ValidateJson -->|"構文エラー / スキーマ不正"| ErrDisplay
    ErrDisplay -->|"URLを変更 / JSONを貼り直し"| Step2

    ValidateJson -->|"正常（警告あり含む）"| Step3["Step 3: 比較・確認ビュー<br/>（現在の説明 vs 修正案 ＋ 出典URL比較）"]
    Step3 -->|"「戻ってやり直す」"| Step2
    Step3 -->|"「キャンセル」 / ×"| CancelClose["保存せず閉じる<br/>（現在の説明は完全不変）"]

    Step3 -->|"確定ボタン押下"| ModeBranch{"起動モード"}
    ModeBranch -->|"mode: save<br/>（詳細起点）"| SaveDb["applyExplanationCorrection<br/>→ updateBottle（IndexedDB保存）"]
    SaveDb -->|"保存成功"| DetailUpdated["詳細モーダルへ反映 ＋ 完了通知<br/>（次回同期でLWW伝播）"]
    SaveDb -->|"保存失敗"| SaveErr["モーダル内に保存エラー表示<br/>（画面維持・再試行可）"]

    ModeBranch -->|"mode: applyToForm<br/>（編集起点）"| ApplyForm["編集フォームの解説4部・出典・<br/>userEditedFields へ反映"]
    ApplyForm --> EditUpdated["編集モーダルへ復帰<br/>（『更新を保存』押下時にDB保存）"]
```

### 5.2 `ExplanationCorrectionModal` 内部状態遷移

```mermaid
stateDiagram-v2
    [*] --> input_url : モーダル起動（対象ボトルのスナップショット受領）
    input_url --> input_url : URL入力 / 追加・削除 / URLバリデーションエラー
    input_url --> paste_json : 有効URLで「プロンプトを作成してコピー」
    paste_json --> input_url : 「URL入力に戻る」
    paste_json --> paste_json : プロンプト再コピー / JSON検証エラー（現在説明不変）
    paste_json --> compare : JSON検証成功（修正案と出典を保持）
    compare --> paste_json : 「JSON貼り付けに戻る」
    compare --> saving : 「この内容で説明を保存する」（mode=save）
    compare --> [*] : 「この内容を編集フォームに反映する」（mode=applyToForm）
    saving --> compare : 保存失敗（エラー表示・再試行可）
    saving --> [*] : 保存成功（モーダル終了）
    input_url --> [*] : キャンセル / 閉じる（無変更）
    paste_json --> [*] : キャンセル / 閉じる（無変更）
    compare --> [*] : キャンセル / 閉じる（無変更）
```

### 5.3 モーダル状態管理とリセット規則
- **保持する内部状態**:
  - `step: 'input_url' | 'paste_json' | 'compare'`
  - `primaryUrl: string` / `extraUrls: string[]`（最大 2 件） / `correctionNote: string`
  - `generatedPrompt: string` / `submittedUrls: string[]`（プロンプト生成時の確定 URL 配列）
  - `copied: boolean`
  - `jsonText: string`
  - `urlErrors: string[]`
  - `parseFailure: ExplanationCorrectionFailure | null`（失敗種別・エラーコード・理由・ヒント）
  - `proposal: ExplanationCorrectionProposal | null`（`description`, `sources`, `characterCount`, `warnings`）
  - `isSubmitting: boolean` / `saveError: string | null`
- **リセット規則**:
  - `isOpen` が `true` に変わった時、または対象ボトル ID が変わった時に全内部状態を初期化する。
  - `paste_json` から `input_url` に戻って URL を変更した場合、古い `proposal` と `parseFailure` はクリアし、新しい URL でプロンプトを再生成させる（指定 URL と結果の不整合を防止）。

---

## 6. 対象ファイルとモジュール設計

### 6.1 変更・新規対象ファイル一覧

| 種別 | ファイルパス | 役割・変更概要 |
| :--- | :--- | :--- |
| 新規（設計書） | `docs/explanation-correction-design.md` | 本設計書 |
| 変更（文書） | `README.md` | ドキュメント一覧へ本設計書リンクを追記（PR 1 で実施） |
| 新規（ドメイン） | `src/domain/explanationCorrection.ts` | URL 検証・修正プロンプト構築・回答 JSON 検証（成功／明示エラー／構文エラー）・出典 URL 統合保証・4部差分判定・`BottleRecord` 適用純粋関数 |
| 新規（テスト） | `tests/explanationCorrection.test.ts` | ドメインロジック・スキーマ検証整合・LWW 同期伝播の恒常テスト |
| 新規（UI） | `src/components/ExplanationCorrectionModal.tsx` | URL 入力 → プロンプトコピー → JSON 貼り付け → Before/After 比較確認の 3 ステップモーダル |
| 変更（UI） | `src/components/BottleDetailModal.tsx` | 「お酒の解説」セクションに「説明を修正する」（未登録時は「URLから説明を作成」）ボタンと修正完了通知バナーを追加 |
| 変更（UI） | `src/components/BottleFormModal.tsx` | 既存ボトル編集時（`isEditing === true`）のみ「お酒の解説」セクションに「URLから説明を修正」ボタンとモーダル起動・フォーム反映ハンドラーを追加（新規登録時は不変） |
| 変更（UI） | `src/App.tsx` | 詳細モーダルからの説明修正モーダル起動・`applyExplanationCorrection`＋`updateBottle` 保存・詳細表示の即時更新を接続 |

### 6.2 明示的に変更しないファイル（不変領域）
- **データモデル**: `src/types/sake.ts`
- **新規登録の Gemini 相談フロー**: `src/domain/geminiPrompt.ts`, `src/components/GeminiConsultSection.tsx`, `src/components/GeminiBatchImportModal.tsx`
- **同期・バックエンド**: `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/Code.gs`, `gas/appsscript.json`, `functions/api/sync-config.ts`
- **ストレージ・既存ドメイン**: `src/storage/db.ts`, `src/storage/useCollection.ts`, `src/domain/bottleUtils.ts`, `src/domain/validation.ts`, `src/domain/sortAndGroup.ts`, `src/domain/searchAndFilter.ts`, `src/domain/bulkOpen.ts`
- **検証スクリプト**: `scripts/verify-data.ts`

### 6.3 ドメイン純粋関数設計（新規：`src/domain/explanationCorrection.ts`）

```ts
export const MAX_CORRECTION_SOURCE_URLS = 3;
export const MAX_CORRECTION_NOTE_LENGTH = 200;
export const DESCRIPTION_MIN_GUIDELINE_CHARS = 300;
export const DESCRIPTION_MAX_GUIDELINE_CHARS = 500;

export const EXPLANATION_CORRECTION_ERROR_CODES = [
  'URL_FETCH_FAILED',
  'CONTENT_MISMATCH',
  'INSUFFICIENT_INFO',
  'GENERATION_FAILED',
] as const;

export type ExplanationCorrectionErrorCode =
  (typeof EXPLANATION_CORRECTION_ERROR_CODES)[number];

/** プロンプト生成・比較に必要な対象ボトルのスナップショット（個人情報・購入情報は含めない） */
export interface ExplanationCorrectionTarget {
  name: string;
  category: SakeCategory;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: CategoryAttributes;
  description: SakeDescription | null;
  sources: DescriptionSource[];
}

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  error?: string;
}

export interface CorrectionUrlsValidationResult {
  valid: boolean;
  normalizedUrls: string[];
  errors: string[];
}

export interface ExplanationCorrectionProposal {
  description: SakeDescription;
  sources: DescriptionSource[];
  characterCount: number;
  warnings: string[];
}

export type ExplanationCorrectionFailureKind =
  | 'gemini_reported'
  | 'invalid_json'
  | 'invalid_schema';

export interface ExplanationCorrectionFailure {
  kind: ExplanationCorrectionFailureKind;
  errorCode?: ExplanationCorrectionErrorCode;
  title: string;
  reasons: string[];
  hint: string;
}

export type ExplanationCorrectionValidationResult =
  | { success: true; proposal: ExplanationCorrectionProposal }
  | { success: false; failure: ExplanationCorrectionFailure };

export type DescriptionFieldKey = keyof SakeDescription;

export interface DescriptionDiffSummary {
  changedFields: DescriptionFieldKey[];
  hasDescriptionChange: boolean;
  hasSourcesChange: boolean;
  hasAnyChange: boolean;
}
```

#### 提供関数一覧
1. `validateCorrectionUrl(rawUrl: string): UrlValidationResult`
   - トリム、`new URL()` パース、`http:`/`https:` 判定、ローカル・プライベートホスト拒否を行い正規化 URL を返す。
2. `validateCorrectionUrls(rawUrls: readonly string[]): CorrectionUrlsValidationResult`
   - 非空 URL が 1 件以上・`MAX_CORRECTION_SOURCE_URLS`（3 件）以下であることを検証し、重複排除済みの `normalizedUrls` を返す。
3. `countDescriptionChars(description: SakeDescription): number`
   - `summary`, `tasteProfile`, `background`, `servingSuggestion` のトリム後文字数合計を返す。
4. `buildExplanationCorrectionPrompt(target: ExplanationCorrectionTarget, options: { sourceUrls: readonly string[]; correctionNote?: string }): string`
   - `sourceUrls` が空の場合はエラー送出。`CATEGORY_DESCRIPTION_AXES[target.category]` と `CATEGORY_ATTRIBUTE_LABELS[target.category]` を参照して §4.3 のプロンプトを生成する。購入情報・感想メモは参照しない。
5. `mergeSubmittedUrlsIntoSources(submittedUrls: readonly string[], rawSources: unknown): { sources: DescriptionSource[]; warnings: string[] }`
   - 渡された URL を先頭に確実に含め、Gemini 側の有効な `title` 引き継ぎ・追加出典の統合・不正 URL 除外（警告付き）・重複排除を行う。
6. `parseAndValidateExplanationCorrectionJson(rawInput: unknown, options: { submittedUrls: readonly string[] }): ExplanationCorrectionValidationResult`
   - 既存の `extractJsonFromText` を再利用して JSON 抽出し、§4.4 の 3 パターン検証を行う。
7. `diffSakeDescriptions(current: { description: SakeDescription | null; sources: DescriptionSource[] }, proposed: { description: SakeDescription; sources: DescriptionSource[] }): DescriptionDiffSummary`
   - 4 部および出典の差分を算出する。
8. `applyExplanationCorrection(bottle: BottleRecord, proposal: Pick<ExplanationCorrectionProposal, 'description' | 'sources'>, options?: { nowIso?: string }): BottleRecord`
   - 元レコードを破壊せず、`description`, `sources`, `userEditedFields`（説明 4 部＋`'sources'` を重複なく追加）, `updatedAt` のみを更新した新しい `BottleRecord` を返す。

### 6.4 UI コンポーネント設計詳細

1. **`src/components/ExplanationCorrectionModal.tsx`（新規）**
   - Props:
     ```ts
     export interface ExplanationCorrectionModalProps {
       isOpen: boolean;
       target: ExplanationCorrectionTarget;
       mode: 'save' | 'applyToForm';
       onClose: () => void;
       onConfirm: (proposal: ExplanationCorrectionProposal) => Promise<void> | void;
     }
     ```
   - `role="dialog"`, `aria-modal="true"`, `aria-label="お酒の説明を修正"`。
   - タップ対象はすべて `min-h-touch`（44px 以上）を確保。
   - ステップインジケータ（`1. URL入力` → `2. 結果貼り付け` → `3. 比較して確定`）をヘッダー下に配置。
   - ステップ 1 には折りたたみ式の「生成されるプロンプトを確認」トグルを用意し、透明性を確保。
   - ステップ 2 には「URL の内容が取得できないと Gemini に言われた場合でも、キャンセルすれば現在の説明はそのまま残ります」という安心ガイドを記載。
   - ステップ 3 には Before/After 並列比較（`md:grid-cols-2`）・「変更あり」バッジ・合計文字数・警告バナー・出典比較（「指定URL」バッジ付き）・確定／戻る／キャンセルボタンを配置。

2. **`src/components/BottleDetailModal.tsx`（変更）**
   - 追加 Props（省略可能にして後方互換を維持）:
     - `onOpenExplanationCorrection?: (bottle: BottleRecord) => void`
     - `explanationNotice?: string | null`
     - `onDismissExplanationNotice?: () => void`
   - 解説セクション（L376 付近）:
     - `bottle.description` が存在するとき: セクションヘッダー右上に「説明を修正する」ボタンを表示。
     - `bottle.description` が `null` のとき: 「お酒の解説」カードを表示し、「解説はまだ登録されていません」の案内と「URLから説明を作成」ボタンを表示。
     - `explanationNotice` があるとき: 解説セクション上部に軽量なエメラルド色の完了通知（閉じるボタン付き）を表示。

3. **`src/components/BottleFormModal.tsx`（変更）**
   - `isEditing === true` のときのみ、「お酒の解説（4部構成・任意）」セクションのヘッダー右上に **「URLから説明を修正」** ボタンを配置。
   - 内部 state `isExplanationCorrectionOpen` および `explanationAppliedNotice` を追加。
   - 修正モーダルへ渡す `target` は現在のフォーム入力値（`name`, `category`, `abv`, `volumeMl`, `attributes`, 解説 4 部, `sources`）から組み立てる。
   - `onConfirm` でフォームの `summary`, `tasteProfile`, `background`, `servingSuggestion`, `sources` を更新し、`userEditedFields` に説明 4 部＋`'sources'` を追加して通知バナーを表示。
   - **`!isEditing`（新規登録時）の JSX・`GeminiConsultSection` への props は一切変更しない**。

4. **`src/App.tsx`（変更）**
   - 詳細モーダル起点の修正モーダル状態 `bottleForExplanationCorrection: BottleRecord | null` と `detailExplanationNotice: string | null` を追加。
   - 確定時ハンドラー `handleConfirmExplanationCorrection`:
     1. `applyExplanationCorrection(bottleForExplanationCorrection, proposal)` で更新済み `BottleRecord` を生成。
     2. 既存の `await updateBottle(updated)` で永続化＆再読込。
     3. `selectedBottleForDetail` が同一ボトルなら最新の `updated` を反映し、`detailExplanationNotice` に「お酒の説明を更新しました」をセット。
     4. `bottleForExplanationCorrection` を `null` にして修正モーダルを閉じる。

---

## 7. 恒常テスト方針（新規：`tests/explanationCorrection.test.ts`）

`AGENTS.md` §3 に従い、恒常テストは **ドメインロジック・スキーマ検証整合・既存同期マージ整合** を対象とし、UI のソース文字列テストは書かない。

### テストケース一覧
1. **URL バリデーション（`validateCorrectionUrl` / `validateCorrectionUrls`）**
   - `https://` / `http://` の公開 URL（クエリ・日本語パス・前後空白含む）が正常に受理・トリムされること。
   - 空文字、スキーム欠落、`javascript:alert(1)`、`data:text/html,...`、`file:///etc/passwd`、`https://`（ホスト欠落）が拒否されること。
   - `http://localhost:3000`, `http://127.0.0.1/test`, `http://192.168.1.1/sake`, `http://[::1]/` のローカル／プライベート URL が拒否されること。
   - 複数 URL（1〜3 件）の重複排除と、4 件以上の超過拒否、0 件拒否が正しく機能すること。
2. **プロンプト生成（`buildExplanationCorrectionPrompt`）**
   - 4 部構成、300〜500 字目安、裏付け原則、「不明」明記、誇張禁止、対象種類の `CATEGORY_DESCRIPTION_AXES`、指定 URL、失敗時エラー JSON 形式（`URL_FETCH_FAILED` 等）がすべてプロンプトに含まれること。
   - 任意メモがある場合は反映され、省略時は不要行が出ないこと。
   - 現在の説明が `null` のボトルでも破綻なく生成されること。
   - `sourceUrls` が空のときは例外を送出すること。
   - `BottleRecord` から対象スナップショットを作った際に、購入価格・購入場所・購入日・感想メモがプロンプトに含まれないこと。
3. **正常 JSON の検証と出典 URL 記録保証（`parseAndValidateExplanationCorrectionJson`）**
   - コードブロック付き／なし／前後テキスト混在の正常 JSON（`status: "ok"` および `status` 省略）が受理され、4 部構成・文字数カウントが正しく返ること。
   - **渡された URL の記録保証**:
     - Gemini の `sources` に渡された URL が含まれる場合、その `title` を引き継ぎつつ先頭に配置され重複しないこと。
     - Gemini の `sources` が空配列・欠落・別 URL のみだった場合でも、渡された URL が自動で `sources` 先頭に記録されること。
     - 渡された URL 以外の有効な補助出典 URL も後ろに保持されること。
     - 不正形式の出典 URL（`javascript:...` 等）が警告付きで除外されること。
   - 4 部のうち一部が空欄の場合、エラーにせず警告付きで受理されること。
   - 4 部合計が 500 字を超える場合、警告が付与されること。300 字未満（不明点が多いケース）はエラーにも警告にもならないこと。
   - 余計なフィールド（`name`, `purchaseInfo`, `referencePrice` 等）が含まれていても無視され、`description` と `sources` のみ抽出されること。
4. **失敗・URL 取得不可時の検証（`parseAndValidateExplanationCorrectionJson`）**
   - `status: "error"` かつ `errorCode: "URL_FETCH_FAILED" | "CONTENT_MISMATCH" | "INSUFFICIENT_INFO" | "GENERATION_FAILED"`（および未知コード）が `success: false, kind: 'gemini_reported'` として理由・対処ヒント付きで返ること。
   - `status: "error"` と同時に中途半端な `description` が入っていても必ず失敗として扱うこと（fail-closed）。
   - 壊れた JSON・自然文のみ（「URLにアクセスできませんでした」等）・JSON 配列・`description` 欠落・4 部すべて空欄・非文字列フィールドが `success: false` として具体的な理由を返すこと。
5. **差分判定（`diffSakeDescriptions`）**
   - 変更なし・一部変更・全変更・現在 `null` からの新規作成・出典のみ変更のすべてを正確に判定すること。
6. **レコード適用・スキーマ検証・同期整合（`applyExplanationCorrection`）**
   - `description`, `sources`, `userEditedFields`（4 部＋`'sources'` 追加・既存保持・重複なし）, `updatedAt` のみが更新され、元オブジェクトが破壊されないこと（イミュータブル性）。
   - 購入価格・相場目安・写真 ID・状態・日付・感想メモ・種類別属性が 1 ビットも変わらないこと。
   - 適用後の `BottleRecord` が既存の `validateBottleRecord` を完全にパスすること。
   - 適用後の `BottleRecord` と旧レコードを既存の `mergeBottleCollections`（LWW 同期マージ）へかけた際、修正後の説明と出典が正しく勝つこと。
   - 修正適用後に既存の `mergeGeminiPayloadIntoBottle` で汎用再取り込みを行っても、修正済み `description` と `sources` が `userEditedFields` により上書き保護されること。

---

## 8. PR 分割案（全 2 PR）と設計条件チェックリスト

`AGENTS.md` §4 に従い、ドメインロジック／テストと UI 統合を 2 PR に分割する。各 PR は単独で `npm run verify` exit 0 を満たす。

| PR | ブランチ名 | 概要 | 主な対象ファイル |
| :-: | :--- | :--- | :--- |
| **PR 1** | `feat/explanation-correction-domain` | 設計書配置・`README.md` 追記・説明修正ドメイン純粋関数・恒常テスト | `docs/explanation-correction-design.md`, `README.md`, `src/domain/explanationCorrection.ts`, `tests/explanationCorrection.test.ts` |
| **PR 2** | `feat/explanation-correction-ui` | 説明修正モーダル（URL 入力・プロンプトコピー・JSON 検証・Before/After 比較確認）および詳細／編集フロー統合 | `src/components/ExplanationCorrectionModal.tsx`, `src/components/BottleDetailModal.tsx`, `src/components/BottleFormModal.tsx`, `src/App.tsx` |

### PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「対応箇所」「検証方法」を記入して PR 本文に含めること。

#### PR 1 チェックリスト（`feat/explanation-correction-domain`）
- [ ] **データ形式・同期・新規登録フローの完全不変**: `src/types/sake.ts`, `src/domain/geminiPrompt.ts`, `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `functions/*` に変更がないこと
- [ ] **外部 LLM API 直呼び出し禁止の厳守**: `src/domain/explanationCorrection.ts` を含め外部 LLM API や任意 URL への `fetch` を一切行わず、プロンプト生成＋JSON 取り込み方式で実装されていること
- [ ] **URL バリデーションの厳格性**: `validateCorrectionUrl` / `validateCorrectionUrls` が `new URL()` ベースで `http:`/`https:` の公開 URL のみを受理し、危険なスキーム・ローカル／プライベートアドレス・上限（3 件）超過を拒否すること
- [ ] **登録時と同一の説明ルールとプライバシー保護**: `buildExplanationCorrectionPrompt` が既存の `CATEGORY_DESCRIPTION_AXES` を再利用し、4 部構成・300〜500 字目安・裏付け原則・「不明」明記・URL 取得不可時のエラー JSON 出力指示を含み、購入情報と感想メモを含めないこと
- [ ] **渡された URL の出典記録保証**: `parseAndValidateExplanationCorrectionJson` および `mergeSubmittedUrlsIntoSources` により、Gemini の出力に指定 URL が漏れていても必ず `sources` 先頭に記録され、不正 URL は除外・重複排除されること
- [ ] **失敗・URL 取得不可時の非破壊ハンドリング**: 明示エラー JSON（`URL_FETCH_FAILED` / `CONTENT_MISMATCH` / `INSUFFICIENT_INFO` / `GENERATION_FAILED`）、構文エラー、スキーマ不正のすべてで理由と対処ヒントを返し、不完全な修正案を通さないこと
- [ ] **レコード適用と保護・同期整合**: `applyExplanationCorrection` が `description`, `sources`, `userEditedFields`（説明 4 部＋`sources`）, `updatedAt` のみをイミュータブルに更新し、結果が `validateBottleRecord` および `mergeBottleCollections` と整合すること
- [ ] **恒常テスト網羅と標準検証**: `tests/explanationCorrection.test.ts` に設計書 §7 の全ケースが実装され、`npm run verify`（data / types / lint / test / build）が exit 0 であること

#### PR 2 チェックリスト（`feat/explanation-correction-ui`）
- [ ] **入口配置と新規登録フロー不変**: `BottleDetailModal`（「お酒の解説」セクション）および `BottleFormModal`（`isEditing === true` のみ）から `ExplanationCorrectionModal` を開け、新規登録時の `BottleFormModal`・`GeminiConsultSection`・`GeminiBatchImportModal` に変更がないこと
- [ ] **3 ステップ比較確認フローと自動上書き禁止**: URL 入力 → プロンプトコピー → 回答 JSON 貼り付け → 現在説明と修正案（＋出典 URL）の比較画面を経て、ユーザーが確定ボタンを押したときだけ保存・反映され、キャンセルや閉じる操作では一切変更されないこと
- [ ] **失敗・URL 取得不可時の理由通知と非破壊**: 不正 URL、URL 取得不可・別銘柄・情報不足のエラー JSON、構文エラー・スキーマ不正のいずれでも現在の説明を変更せず、理由と対処ヒントが画面に分かりやすく表示されること
- [ ] **詳細起点（即保存）と編集起点（フォーム反映）の両立**: 詳細起点（`mode: 'save'`）では確定時に `applyExplanationCorrection`＋`updateBottle` で永続化・詳細表示即時更新・完了通知表示が行われ、編集起点（`mode: 'applyToForm'`）ではフォームの解説 4 部・出典・`userEditedFields` に反映されて「更新を保存」で確定できること
- [ ] **レスポンシブ比較 UI とモバイル操作性**: スマホ幅では項目別縦並び比較・全画面高さ固定（`h-dvh max-h-dvh`）、タブレット/PC 幅（`md` 以上）では 2 カラム並列比較となり、タップ対象が 44px 以上（`min-h-touch`）であること
- [ ] **非対象ファイル不変**: `src/types/sake.ts`, `src/domain/geminiPrompt.ts`, `src/components/GeminiConsultSection.tsx`, `src/components/GeminiBatchImportModal.tsx`, `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*` に変更がないこと
- [ ] **標準検証**: `npm run verify`（data / types / lint / test / build）が exit 0 であり、抑制コメントや安易な `any` が含まれないこと

---

## 9. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータ（14 本）を読み込んだ状態で、スマホ幅（390px）および PC 幅（1280px）の両方で以下を確認する。

1. **詳細画面からの説明修正（正常系）**:
   - 任意のボトル詳細を開き、「お酒の解説」の「説明を修正する」をタップ。
   - 正しい情報源の URL（例: `https://example.com/official/sake-01`）を入力し、「プロンプトを作成してコピー」を実行。コピー内容に銘柄・種類別軸・指定 URL・4 部構成ルールが含まれ、購入価格や感想メモが含まれていないことを確認。
   - 正常な修正 JSON（指定 URL をあえて `sources` から省いたパターンも含む）を貼り付け、「修正案を確認する」をタップ。
   - 現在の説明と修正案が比較表示され、指定 URL が「指定URL」バッジ付きで新しい出典の先頭に表示されることを確認。
   - 「この内容で説明を保存する」をタップ → 詳細画面の説明と出典が更新され、完了通知が表示されること。ページリロード後も保持され、購入情報・写真・状態が変わっていないこと。
2. **キャンセル時の非破壊確認**:
   - 比較画面まで進んだ状態で「キャンセル」または `×` をタップ → 現在の説明・出典が一切変更されないこと。
3. **URL 取得不可・生成失敗時のエラー表示確認**:
   - ステップ 1 で不正 URL（`not-a-url`, `http://localhost:8080`）を入力 → エラーが表示され次へ進めないこと。
   - ステップ 2 で `{"status":"error","errorCode":"URL_FETCH_FAILED","reason":"指定されたURLは404のため取得できませんでした"}` を貼り付け → 理由と対処ヒントが赤枠表示され、現在の説明が変更されないこと。
   - ステップ 2 で壊れた JSON や自然文を貼り付け → 理由が赤枠表示され、現在の説明が変更されないこと。
4. **編集画面からの説明修正（フォーム反映）**:
   - ボトル編集モーダルを開き、名前やメモを少し編集した状態で「URLから説明を修正」を実行 → 確定すると編集フォームの解説 4 部と出典のみが更新され、他項目の未保存編集内容が維持されること。
   - 編集モーダルを「キャンセル」で閉じれば DB に保存されず、「更新を保存」で保存されること。
5. **新規登録フロー非破壊確認**:
   - 下部ナビの「登録」から新規登録モーダルを開き、「URLから説明を修正」が表示されないこと、および従来の `GeminiConsultSection`（プロンプトコピー・単一／配列 JSON 取り込み）が現行通り動作すること。
6. **バックアップ・同期整合確認**:
   - 説明修正後に「データ管理・設定」からバックアップ書き出しを行い、再度読み込み検証（`validateBackupData`）が正常に通ること。

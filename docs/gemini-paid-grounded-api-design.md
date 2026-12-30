# Web 検索必須ケースの有料 Gemini API（Tier 1＋検索グラウンディング）対応 設計書

作成日: 2026-12-30  
ステータス: 実装完了（PR-0 #128・PR-1 #129・PR-2 #130 マージ済、PR-3 実装 PR 作成済。§9.2 実環境確認待ち）  
開発ゲート: **重**（`AGENTS.md` §4：認証済み Pages Functions 拡張・2 キー課金境界新設・LLM API ポリシー改定・検証ガード改定）  
関連正本: [AGENTS.md](../AGENTS.md) ／ [docs/architecture.md](architecture.md) ／ [docs/requirements.md](requirements.md) ／ [docs/step4-operations.md](step4-operations.md) ／ [docs/verification-checklist.md](verification-checklist.md) ／ [docs/decisions-and-incidents.md](decisions-and-incidents.md)  
先行設計書: [docs/gemini-proxy-design.md](gemini-proxy-design.md)（案 B 完了済・`DEC-024`）

---

## 1. 目的・前提と不変条件

### 1.1 背景と目的
- `DEC-024`（PR #125・#126）により、Gemini API 通信は Cloudflare Pages Functions プロキシ（`/api/gemini`、`gemini-helium` 固定）へ移行され、`localStorage` BYOK は廃止された。
- 一方で、`gemini-helium` の無料枠では Google Search グラウンディング（`tools: [{ googleSearch: {} }]`）が利用できないため、Web 検索の裏付けが必要な機能はコピー方式で運用している。
- 本設計の目的は、**食事相談を無料枠キーのまま維持しつつ、Web 検索が必要なケースのみ有料 API（Tier 1 キー＋Google 検索グラウンディング）でアプリ内実行できるようにする**ことである。

### 1.2 変えてはいけないこと（不変条件）
1. **食事相談の現行動作**:
   - `food_pairing` は引き続き**無料枠キー（`SAKE_GEMINI_API_KEY`）のみ**で動作させ、有料キーへは一切流さない。
   - 食事相談の UI フロー・`GET /api/gemini` の後方互換性・`POST /api/gemini` の `food_pairing` リクエスト／レスポンス契約・HTTP `429` 時の 1 タップコピーフォールバックを変更しない。
2. **プロンプト生成内容**:
   - `src/domain/foodPairingPrompt.ts`・`src/domain/geminiPrompt.ts`・`src/domain/referencePriceEstimate.ts`・`src/domain/explanationCorrection.ts` のプロンプト本文および JSON 取り込み検証・警告ロジックを変更しない。
3. **コピー方式フォールバックの常設**:
   - すべての対象機能でプロンプトコピー方式を常設維持し、API 障害・上限到達・未設定・オフライン時にコピー方式へ即座に切り替えられる状態を保つ。
4. **データ形式・同期・プライバシー境界**:
   - `DB_VERSION = 1`・`BottleRecord`・`PhotoRecord`・`BackupData`・`gas/Code.gs`・4 フェーズ同期・低頻度自動同期を変更しない。
   - `groundingMetadata`（検索クエリ・出典・検索候補 HTML）は画面メモリ上の一時表示のみとし、IndexedDB・バックアップ・同期へ永続化しない。
   - ブラウザ側（`src/`・`dist/`）からの外部 LLM API 直接参照 **0 件**（`MAX_ALLOWED_GEMINI_DIST_FILES = 0`）、外部 LLM SDK 禁止、API キーのブラウザ非保存を維持する。

---

## 2. 対象ケースの特定（全 4 機能の棚卸しと線引き）

アプリ内の全 Gemini 連携機能 4 件について、外部検索／URL 参照の性質・セキュリティ境界・既存基盤の整備状況から対象を特定する。

| 機能（コンポーネント） | プロキシ Action | 外部参照の性質 | 今回の扱い | 利用キー | サーバー強制 `tools` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **食事に合うお酒を相談** (`FoodPairingConsultModal.tsx`) | `food_pairing` | **不要**（手持ち在庫要約＋献立テキストのみ） | **現行維持（変更禁止）** | 無料枠 `SAKE_GEMINI_API_KEY` | なし |
| **相場目安の再推定** (`ReferencePriceEstimateModal.tsx`) | `reference_price` | **Web 検索必須**（国内酒販店・公式・EC・定価・類似相場） | **有料 API 化対象（Phase 1）** | 有料 Tier 1 `SAKE_GEMINI_PAID_API_KEY` | `[{ googleSearch: {} }]` |
| **ボトル登録・一括取り込み（写真付き）** (`GeminiConsultSection.tsx`) | `bottle_registration` | **Web 検索必須**（写真ラベル＋公式/酒販店からのスペック・解説・相場裏付け） | **有料 API 化対象（Phase 1）** | 有料 Tier 1 `SAKE_GEMINI_PAID_API_KEY` | `[{ googleSearch: {} }]` |
| **URL 指定による説明の修正** (`ExplanationCorrectionModal.tsx`) | （未定義） | **指定 URL 本文の直接取得が主**＋不足時のみ Web 検索補足 | **Phase 1 対象外（コピー方式維持）** | — | — |

### 「URL 指定による説明の修正」を Phase 1 対象外とする根拠
1. **必要ツールが異なる（`googleSearch` ではなく `urlContext` が主）**:
   - `explanationCorrection.ts` のプロンプトは「まず指定 URL（1〜3 件）を読み取り、記載された事実のみから記述」と定めており、Google Search Grounding（`googleSearch`）だけでは指定 URL 本文の直接読取が保証されない。実装には `urlContext` ツールの併用と、ページ取得失敗時の `URL_FETCH_FAILED` / `CONTENT_MISMATCH` 挙動の実機検証が別途必要になる。
2. **SSRF・任意 URL 取得に伴うセキュリティ／課金面の再評価が必要**:
   - 現在はクライアント側検証（`validateCorrectionUrl`）でプライベート IP 等を除外しているが、サーバープロキシ経由で任意 URL を扱う場合はプロキシ側での独立した URL 検証・リダイレクト先考慮・長文ページ読込によるトークン課金上限の設計が別途必要となる。
3. **利用頻度と既存コード資産**:
   - `reference_price` と `bottle_registration` は `functions/api/gemini.ts` の型および `src/services/geminiApiService.ts` の呼び出し・`inlineData`・`groundingMetadata` 検証基盤が整備済みである一方、説明修正は利用頻度が低くプロキシ契約も未定義である。
4. **将来の拡張余地**:
   - Phase 1（登録＋相場再推定）の運用が安定した後に説明修正の API 化ニーズが高まった場合、専用設計（`urlContext`＋サーバー側 URL 検証＋トークン上限）の Phase 2 として独立追加できる構成を維持する。

---

## 3. キー分離設計（無料・有料 2 キー物理分離）

### 3.1 キー分離が必須である理由
1. **食事相談の無料枠維持の絶対保証**:
   - Gemini API の課金ティア（Free Tier / Paid Tier 1）は API キーが属する **Google Cloud プロジェクト単位** で決まる。有料キー 1 本へ統合すると `food_pairing` も課金プロジェクトに計上され、「食事相談は無料枠のまま維持」という前提を満たせない。
2. **クォータ・障害・緊急停止の分離**:
   - 無料キーが `429 RESOURCE_EXHAUSTED` に達しても、有料キー側の登録・相場再推定は影響を受けない。
   - 有料キー側で想定外の課金兆候が出た場合、**有料側のみ即停止（`SAKE_GEMINI_ENABLE_GROUNDING` 無効化または `SAKE_GEMINI_PAID_API_KEY` 削除＋再デプロイ）**しても、食事相談（無料枠）は無停止で継続できる。
3. **相互フォールバックの明示禁止**:
   - 無料キー枯渇時に有料キーへ自動切替する設計は**禁止**する（意図しない課金発生を防ぐため）。
   - 有料キー未設定・無効時に無料キーへ自動切替する設計も**禁止**する（無料枠ではグラウンディング不可のため失敗が確定しており、無料枠の無駄消費になる）。

### 3.2 環境変数・Secrets 構成（Cloudflare Pages）

| 環境変数 / Secret | 種別 | Production | Preview | ローカル | 用途 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `SAKE_ACCESS_TEAM_DOMAIN` / `SAKE_ACCESS_AUD` | 環境変数 | 設定済 | 設定済 | 未設定 | Cloudflare Access JWT（RS256）検証 |
| `SAKE_GEMINI_API_KEY` | **Secret** | **設定済（無料プロジェクト）** | **未設定** | 未設定 | `food_pairing` 専用（現行維持） |
| `SAKE_GEMINI_PAID_API_KEY` | **Secret** | **設定（Tier 1 課金プロジェクト）** | **未設定** | 未設定 | `reference_price` / `bottle_registration` 専用（新設） |
| `SAKE_GEMINI_ENABLE_GROUNDING` | 環境変数 | **`"true"`（有効化時）** | **未設定** | 未設定 | 有料グラウンディング機能の即時キルスイッチ（`"true"` 以外は全面無効） |

- **同一プロジェクト誤設定の防止**: 運用手順書（`docs/step4-operations.md`）に「無料キー用プロジェクト（課金未紐づけ）と有料 Tier 1 キー用プロジェクト（課金紐づけ済）を必ず別プロジェクトで作成し、異なるキーを設定すること」を明記する。さらに、プロキシ側でも万一 `SAKE_GEMINI_PAID_API_KEY === SAKE_GEMINI_API_KEY` の同一文字列が設定されていた場合は有料アクションを fail-closed（`503` または `403`）とする安全弁を検討・採用する。
- **Preview 環境の完全遮断**: Preview 環境には `SAKE_GEMINI_API_KEY`・`SAKE_GEMINI_PAID_API_KEY`・`SAKE_GEMINI_ENABLE_GROUNDING` のいずれも設定しない（無料枠消費・有料課金消費ともに構造上遮断）。

### 3.3 アクション別ルーティングと `GET /api/gemini` 契約（後方互換維持）

#### `POST /api/gemini` のキー解決表
| `action` | 実行条件 | 使用キー | 未充足時の応答 |
| :--- | :--- | :--- | :--- |
| `food_pairing` | `SAKE_GEMINI_API_KEY` が非空 | `SAKE_GEMINI_API_KEY` | `503 proxy_unconfigured`（現行不変） |
| `reference_price` | `SAKE_GEMINI_ENABLE_GROUNDING === 'true'` かつ `SAKE_GEMINI_PAID_API_KEY` 非空（かつ無料キーと不一致） | `SAKE_GEMINI_PAID_API_KEY` | フラグ無効時は `403 action_disabled`、フラグ有効かつキー未設定時は `503 paid_proxy_unconfigured` |
| `bottle_registration` | 同上 | `SAKE_GEMINI_PAID_API_KEY` | 同上 |

#### `GET /api/gemini` 応答（後方互換＋2 系統状態）
- `enabledActions` は環境変数に応じて動的に構築する：
  - 無料キーあり → `'food_pairing'` を含める
  - 有料有効条件を満たす → `'reference_price'`, `'bottle_registration'` を含める
  - `enabledActions.length === 0`（Preview 等）→ 現行どおり **`503 proxy_unconfigured`**（fail-closed）
- 利用可能時（`200`・`Cache-Control: no-store`）:
  ```json
  {
    "ok": true,
    "available": true,
    "modelId": "gemini-helium",
    "enabledActions": ["food_pairing", "reference_price", "bottle_registration"],
    "tiers": {
      "freeConfigured": true,
      "paidGroundedEnabled": true
    }
  }
  ```
- **UI 有効化の単一正本**: クライアント側の静的フラグ `ENABLE_GROUNDED_GEMINI_API_UI`（現在 `false` 固定）に代わり、**サーバー側 `GET /api/gemini` の `enabledActions` を唯一の真実**として各機能の API UI を出し分ける。これにより再ビルドなしで Cloudflare の環境変数切替だけで即座に有効化／緊急停止できる。

---

## 4. 費用上限と暴走防止（4 層の多層防御）

Google Cloud の「予算アラート」は通知のみであり自動停止しない。また Cloudflare Pages Functions のインメモリ変数は Isolate 再起動で初期化される。これら現実的制約を踏まえ、追加インフラ（KV/D1 等）を増やさずに実効的な上限を担保する **4 層防御** を採用する。

### 第 1 層：認証・環境境界（アクセス主体の限定）
- 全エンドポイントで Cloudflare Access JWT（RS256）検証を必須化（本人以外のアクセスを排除）。
- `Origin` 同一オリジン検証（CSRF 緩和）。
- Preview 環境への有料 Secret 非設定（検証・誤操作からの課金ゼロ化）。

### 第 2 層：Google Cloud 側ハードキャップ＋予算アラート（真の日次／月次上限）
1. **API クォータ上限の引き下げ（物理ハードキャップ・必須）**:
   - 有料 Tier 1 プロジェクトの Google Cloud Console（IAM と管理 → 割り当てとシステム上限 → Generative Language API）で、個人利用に見合う低い値へ手動制限を設定する：
     - **1 日あたりのリクエスト上限（RPD）**: 目安 **30〜50 回/日**（酒ボトル登録・相場確認の個人利用として十分かつ暴走時でも日額被害を極小化）
     - **1 分あたりのリクエスト上限（RPM）**: 目安 **5 回/分**
   - 上限到達時は Google 側が物理的に `429 RESOURCE_EXHAUSTED` を返し、アプリは既存の 1 タップコピー方式フォールバックへ安全着地する。
2. **月額予算アラート（検知・必須）**:
   - Google Cloud Billing で月額予算（例: 月 500 円 または 1,000 円）としきい値通知（50% / 80% / 100%）を設定する。
3. **緊急キルスイッチ**:
   - 想定外通知を受けた場合は Cloudflare Pages Production の `SAKE_GEMINI_ENABLE_GROUNDING` を削除（または `"false"`）して再デプロイするだけで、無料枠の食事相談を生かしたまま有料 API のみ即時遮断できる。

### 第 3 層：プロキシ側のリクエスト単位ハード制約（`functions/api/gemini.ts`）
1. **アクション別ボディサイズ上限（ストリーム逐次キャンセル維持）**:
   - 既存の 256 KiB ストリーム上限（PR #125 修正）をテキスト系アクションで**絶対に緩めない**ため、クライアントは画像送信を伴う `bottle_registration` のみリクエストヘッダー `X-Sake-Gemini-Action: bottle_registration` を付与する。
   - サーバー側は「有料グラウンディング有効 **かつ** `X-Sake-Gemini-Action === 'bottle_registration'`」のときのみストリーム読込上限を **10 MiB**（画像 Base64 8 MiB＋JSON オーバーヘッド）とし、それ以外（`food_pairing`・`reference_price`・未有効時）は **256 KiB** で即 `reader.cancel()`＋`413` を返す。
   - 10 MiB で読み込んだ場合も、JSON パース後に `body.action !== 'bottle_registration'` かつ実バイト数 > 256 KiB であれば `413` で拒否する（ヘッダー偽装対策）。
2. **入力・画像・出力トークン上限のサーバー強制**:
   - `food_pairing`: プロンプト最大 40,000 文字、画像不可、タイムアウト 30 秒、`tools` なし（現行不変）。
   - `reference_price`: プロンプト最大 8,000 文字、画像不可、タイムアウト 60 秒、`tools: [{ googleSearch: {} }]` 固定。
   - `bottle_registration`: プロンプト最大 12,000 文字、`images` 必須（`image/jpeg` / `image/webp` のみ、Base64 形式検証、単体 1〜3 枚・`allowBatch: true` は **1 枚固定**、合計 Base64 上限 8 MiB）、タイムアウト 単体 60 秒 / 一括 90 秒（Cloudflare Proxy 100 秒上限内）、`tools: [{ googleSearch: {} }]` 固定。
   - モデル ID は `gemini-helium` 固定。クライアントからの `model` / `tools` / `generationConfig` 指定は一切無視する。
   - `tools: [{ googleSearch: {} }]` 利用時は **`responseMimeType: "application/json"` を併用しない**（既存制約の維持）。
   - **出力トークン上限（`generationConfig.maxOutputTokens`）**: サーバー側で有料アクションに上限を設定し、思考・出力の暴走による過大課金を防ぐ（初期値目安：`reference_price` 4,096、`bottle_registration` 8,192。`gemini-helium` は思考トークンも含むため PR-1 実環境確認で不足がないか確認する）。
3. **自動リトライ完全禁止・黙殺再送禁止**:
   - サーバー側・クライアント側ともに自動リトライは行わない。
   - 上流が `googleSearch` 不可（400/403 等）を返しても、**検索なしでの再送は禁止**し `grounding_unavailable` エラーで即終了する。
4. **Isolate 内バースト抑止（補助）**:
   - 同一 Isolate 内のスライディングウィンドウで有料アクションの瞬間連打（例: 60 秒あたり最大 6 回）を検知した場合は `429 quota_exceeded`（`shouldSuggestFallback: true`）で遮断する。
   - ※Isolate 再起動でリセットされる補助ガードであり、厳密な日次上限は第 2 層（Google Cloud RPD クォータ）が担う役割分担とする。

### 第 4 層：クライアント側の暴走防止
- 有料 API 呼び出しは**ユーザーの明示的なボタン押下（1 クリック＝1 リクエスト）のみ**で発火し、`useEffect` や入力変更による自動発火・ループ実行を禁止する。
- 通信中は実行ボタンを無効化（二重送信防止）し、モーダル閉鎖・アンマウント・キャンセル押下時は `AbortController` で中断する。

---

## 5. 失敗時のコピー方式フォールバック常設

すべての失敗パターンで**入力中のフォーム値・追加済み写真・既存の相場目安を一切破壊せず**、コピー方式へフォールバックできることを必須条件とする。

| 失敗・非稼働シナリオ | サーバー応答 / 状態 | クライアント挙動 |
| :--- | :--- | :--- |
| Preview 環境・有料キー未設定・`SAKE_GEMINI_ENABLE_GROUNDING !== 'true'` | `GET /api/gemini` の `enabledActions` に対象アクション不在（または `503` / `403`） | 初期表示はコピー方式。API タブは非表示（または無効＋理由案内）とし、コピー方式でそのまま完結できる |
| オフライン・Access 未認証（`403`）・ローカル開発（`404` / HTML 200） | `fetchGeminiProxyStatus` が `available: false` | 自動でコピー方式を既定化 |
| RPD/RPM クォータ到達・Isolate バースト制限 | `429 quota_exceeded` | エラー表示＋**1 タップ「プロンプトをコピーして切替」**（入力・写真保持のままコピー方式タブへ移動＋クリップボードコピー） |
| 検索グラウンディング不可 | `502` / `403` `grounding_unavailable` | 検索なし再送せずエラー表示＋1 タップコピー方式切替 |
| タイムアウト（60s / 90s）・上流 5xx・ネットワーク障害 | `504 timeout` / `502 server_error` / `network_error` | 「もう一度試す」と「プロンプトをコピーして切替」を併記（自動リトライなし） |
| 応答 JSON 不正・必須項目欠落・`truncated: true` | `200` だがクライアント検証失敗または切り詰め警告 | 既存データは一切変更しない。生応答テキストを編集欄へ保持して手動修正・再検証またはコピー方式切替を可能にする |

### 非破壊・手動確定の不変条件
- **相場目安再推定**: API 応答が検証通過しても自動保存せず、必ず Step 3（現在値 vs 新規提案の比較画面）へ遷移してユーザー確定後にのみ保存／フォーム反映する。
- **ボトル登録（単体）**: 既存 `mergeGeminiPayloadIntoBottle` で `userEditedFields`（手編集項目）の上書き保護を維持したままフォームへ反映し、ユーザーが「登録する / 保存する」を押すまで保存しない。
- **ボトル登録（一括）**: 既存 `GeminiBatchImportModal` へ渡し、送信した集合写真を切り抜き元として引き継ぎ、ユーザー確認後にのみ一括登録する。

---

## 6. プライバシー表示とデータ保護要件

1. **課金区分・送信先・送信内容の明示**:
   - **登録モーダル（API タブ選択時）**:
     - 「選択した写真（リサイズ・圧縮・EXIF 除去済み）と登録用プロンプトを、認証済みサーバー経由で Google の Gemini API（`gemini-helium`・有料枠・Web 検索付き）へ送信します。購入価格・購入情報・感想メモは送信されません。」と明示する。
     - **送信ボタン直上の必須注意（`AGENTS.md` §6）**: 「※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください」をコピー方式・API 方式の双方で常に表示する。
   - **相場再推定モーダル（API タブ選択時）**:
     - 「写真なしで、登録済みの公開情報のみを認証済みサーバー経由で Google の Gemini API（`gemini-helium`・有料枠・Web 検索付き）へ送信します。購入価格・感想メモ・現在の相場目安金額は送信されません。」と明示する。
   - **データ管理画面の連携ステータスカード（`GeminiApiSettingsPanel.tsx`）**:
     - 無料枠（食事相談）と有料枠・Web 検索（登録・相場再推定）の 2 系統の稼働状態を明示表示する（API キー入力 UI は一切復活させない）。
2. **写真送信の安全制約**:
   - 送信対象は Canvas 再エンコード済みの `PhotoRecord`（`image/jpeg` / `image/webp`、長辺 1600px・EXIF 完全除去済み）のみとし、未処理 `File` は送信しない。
   - 単体登録は最大 3 枚（既定は代表写真 1 枚選択）、複数本一括は `cropBox` 座標整合のため **1 枚固定**。
3. **検索グラウンディングメタデータの扱い**:
   - `functions/api/gemini.ts` 側で `candidate.groundingMetadata` を最小限の検証済み構造（`webSearchQueries` 最大 12 件、`groundingChunks` の `http/https` 出典 URL 最大 12 件、上限 64 KiB 内の `searchEntryPoint.renderedContent`）へ正規化して返却する。
   - クライアント側は画面メモリ上での一時表示のみとし、`searchEntryPoint` は `iframe sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"` に隔離する（親 DOM への直接挿入禁止、IndexedDB・バックアップ・同期への保存禁止）。
   - `hasSearchQueries === false` の場合は「※今回は Web 検索が実行されませんでした。内容・相場を目視確認するか、プロンプトコピー方式で再確認してください。」の注意を表示する。
4. **Tier 1 規約とサーバーログ非出力**:
   - Paid Tier 1 プロジェクト経由の送信データは Google のモデル学習・人間レビュー対象外となる。
   - `functions/api/gemini.ts` のログ・エラー応答に API キー文字列・`AIza...` パターン・`?key=`・画像 Data URL / Base64・プロンプト本文を一切出力しない（`sanitizeProxyErrorMessage` 適用）。

---

## 7. 検証ガード（`scripts/verify-data.ts`）とポリシー（`AGENTS.md`）の改定方針

- **`ALLOWED_GEMINI_API_SOURCE_FILES`**: 変更なし（`functions/api/gemini.ts` 単一ファイルのみ）。
- **`MAX_ALLOWED_GEMINI_DIST_FILES`**: 変更なし（**0 ファイル**）。
- **`ALLOWED_GEMINI_API_EXECUTE_CALLERS` の精緻化（ファイル×シンボル単位）**:
  - 既存のフラットな実行許可集合をファイル別許可シンボルマップへ強化し、意図しないアクション呼び出しを機械的に遮断する：
    - `src/components/FoodPairingConsultModal.tsx`: `generateFoodPairingWithGemini`, `fetchGeminiProxyStatus`
    - `src/components/ReferencePriceEstimateModal.tsx`（PR-2 で追加）: `generateReferencePriceEstimateWithGemini`, `fetchGeminiProxyStatus`
    - `src/components/GeminiConsultSection.tsx`（PR-3 で追加）: `generateBottleRegistrationWithGemini`, `photoRecordToGeminiInlineImage`, `fetchGeminiProxyStatus`
    - `src/components/GeminiApiSettingsPanel.tsx`: `fetchGeminiProxyStatus` のみ（実行シンボル禁止維持）
  - `ExplanationCorrectionModal.tsx`・`syncService.ts`・`src/storage/*`・`gas/`・`public/` からの参照禁止は引き続き維持する。
- **`AGENTS.md` §1 / §2 / §6**:
  - PR-1 の時点で「`food_pairing`＝無料枠キー（`SAKE_GEMINI_API_KEY`）、`reference_price` / `bottle_registration`＝有料 Tier 1 キー（`SAKE_GEMINI_PAID_API_KEY`）＋`SAKE_GEMINI_ENABLE_GROUNDING="true"`＋Google Search Grounding 固定、説明修正はコピー方式のみ」を正本として先行反映し、コードと正本の乖離を防ぐ（PR #125 レビュー教訓の適用）。

---

## 8. PR 分割案（全 4 PR：PR-0 設計書 ＋ 実装 3 PR）

変更リスクとレビュー粒度を分離するため、以下の 4 PR で段階的に進める。

### PR-0（本 PR・docs-only）: 設計書作成・レビュー承認
- **対象**: `docs/gemini-paid-grounded-api-design.md` のみ（コード・既存設定無変更）。
- **完了条件**: 設計レビュー承認・マージ、`npm run verify` exit 0。

### PR-1（サーバー側 2 キー分離・有料グラウンディングプロキシ・ポリシー整合・単体テスト）
- **対象**:
  - `functions/api/gemini.ts`:
    - 2 キー分離（`SAKE_GEMINI_API_KEY` vs `SAKE_GEMINI_PAID_API_KEY`＋`SAKE_GEMINI_ENABLE_GROUNDING === 'true'`、相互フォールバック禁止、同一キー設定時 fail-closed）
    - `GET /api/gemini` の動的 `enabledActions`＋`tiers` 返却
    - `POST /api/gemini` のアクション別ボディサイズ上限（`X-Sake-Gemini-Action: bottle_registration`＋有効時のみ 10 MiB、テキスト系 256 KiB 厳守、ストリーム逐次キャンセル）
    - `reference_price` / `bottle_registration` の入力・画像検証、`tools: [{ googleSearch: {} }]` 強制、`maxOutputTokens` 固定、タイムアウト（60s / 90s）、`groundingMetadata` 正規化返却、`grounding_unavailable` 分類、Isolate 内バースト抑止
  - `src/services/geminiApiService.ts`: `X-Sake-Gemini-Action` ヘッダー送信・`tiers` 型対応・エラーコード `paid_proxy_unconfigured` 整合
  - `AGENTS.md` §1 / §2 / §6（2 キー分離と有料アクション許可条件の先行整合）
  - `tests/geminiProxyFunction.test.ts`・`tests/geminiApiService.test.ts`
- **特徴**: 既存 UI・食事相談の動作は一切変えず、課金・セキュリティ・サイズ上限境界を独立レビューできる。

### PR-2（相場目安再推定 UI 再接続・ステータスカード 2 系統化・ガード更新・E2E）
- **対象**:
  - `src/components/ReferencePriceEstimateModal.tsx`: `GET /api/gemini` の `enabledActions.includes('reference_price')` に応じた API タブ表示、`generateReferencePriceEstimateWithGemini` 接続、`groundingMetadata` 一時表示、Step 3 手動確定保護、エラー時 1 タップコピーフォールバック、有料枠・非公開除外のプライバシー明示
  - `src/components/GeminiApiSettingsPanel.tsx`: 無料枠（食事相談）と有料枠・Web 検索（登録・相場再推定）の 2 系統ステータス表示へ更新
  - `scripts/verify-data.ts`・`tests/verifyData.test.ts`: ファイル×シンボル単位許可リストへ強化し `ReferencePriceEstimateModal.tsx` を追加
  - `e2e/reference-price-api.spec.ts`・`e2e/food-pairing-api.spec.ts`（食事相談の無料枠維持・無回帰確認を含む）
- **特徴**: 画像を伴わない軽量アクション（`reference_price`）から先に UI 接続し、グラウンディング表示・フォールバック・2 系統ステータスを検証する。

### PR-3（ボトル登録・一括取り込み UI 再接続・E2E・正本文書現行化）
- **対象**:
  - `src/components/GeminiConsultSection.tsx`: `GET /api/gemini` の `enabledActions.includes('bottle_registration')` に応じた API タブ表示、送信写真選択（単体最大 3 枚・一括 1 枚固定）、写真送信・有料枠・背景写り込みの明示通知、EXIF 除去済み `inlineData` 送信、`userEditedFields` 保護、`cropBox` 切り抜き元引き継ぎ、`groundingMetadata` 一時表示、エラー時 1 タップコピーフォールバック
  - `src/storage/geminiSettingsStorage.ts`: 静的フラグ `ENABLE_GROUNDED_GEMINI_API_UI` の整理（サーバー `enabledActions` 主導へ統一）
  - `scripts/verify-data.ts`・`tests/verifyData.test.ts`: `GeminiConsultSection.tsx` を許可リストへ追加
  - `e2e/registration-api.spec.ts`（EXIF 除去送信・手編集保護・複数本 1 枚固定＋`cropBox`・`429`/`grounding_unavailable`/`503` フォールバック）
  - `docs/architecture.md`・`docs/requirements.md`・`docs/step4-operations.md`（2 キー設定・Google Cloud RPD/RPM 上限・予算アラート・緊急停止手順）・`docs/verification-checklist.md`・`docs/decisions-and-incidents.md`（`DEC-025` 追記）・`docs/gemini-paid-grounded-api-design.md`（ステータス更新）

---

## 9. 完了条件・条件付き実環境確認（PR-3 マージ後・1 回のみ）

### 9.1 自動検証（各 PR 共通）
- `npm run verify`（6 ステップ、`verify:dist` の `dist/` 内 Gemini 直接参照 **0 ファイル**）が exit 0 であること。
- `npm run test:e2e`（Playwright 全件）および CI 視覚証跡（`visual-evidence.yml`）が通過すること。

### 9.2 実環境確認チェックリスト（PR-3 マージ後・1 回のみ、`docs/verification-checklist.md` §5 該当）
1. **Cloudflare Pages Production 設定**:
   - `SAKE_GEMINI_API_KEY`（無料プロジェクト）・`SAKE_GEMINI_PAID_API_KEY`（有料 Tier 1 プロジェクト）・`SAKE_GEMINI_ENABLE_GROUNDING = "true"` を設定し、Preview 環境にはいずれも未設定であることを確認。
2. **Google Cloud 課金安全弁**:
   - 有料プロジェクト側で Generative Language API の RPD（例: 30〜50 回/日）・RPM（例: 5 回/分）上限および月額予算アラートを設定済みであることを確認。
3. **本番（Access 認証済み）確認**:
   - `GET /api/gemini` が `200` + `Cache-Control: no-store` で `enabledActions: ["food_pairing", "reference_price", "bottle_registration"]` を返すこと。
   - 食事相談が引き続き無料枠キー側で動作すること（有料プロジェクト側のリクエスト数が増えないことを Google Cloud 指標で確認）。
   - 相場再推定・ボトル登録（単体・写真付き）が有料キー＋Google 検索グラウンディング付きで応答し、検索クエリ・出典が一時表示され（DB・バックアップへ非保存）、手動確定まで保存されないこと。
   - DevTools ネットワーク欄に外部 LLM エンドポイント直通信および API キーが一切現れないこと。
4. **Preview / 緊急停止 fail-closed 確認**:
   - Preview 環境（シークレットウィンドウ・閲覧のみ）で `/api/gemini` が `503 proxy_unconfigured` となり、全機能が自動的にコピー方式へフォールバックすること。

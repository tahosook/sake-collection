# Gemini API Pages Functions プロキシ移行 設計書（案 B）

作成日: 2026-12-28  
ステータス: 実装完了（PR-0 #124・PR-1 #125・PR-2 #126 マージ済。§9.2 実環境確認待ち）  
開発ゲート: **重**（`AGENTS.md` §4：認証済み Pages Functions 新設・LLM API ポリシー改定・キー管理方式変更・検証ガード改定）  
関連正本: [AGENTS.md](../AGENTS.md) ／ [docs/architecture.md](architecture.md) ／ [docs/requirements.md](requirements.md) ／ [docs/verification-checklist.md](verification-checklist.md) ／ [docs/decisions-and-incidents.md](decisions-and-incidents.md)

---

## 1. 目的とスコープ

### 1.1 背景
- `DEC-022`（PR #117 / #118）にて「食事に合うお酒を相談」にブラウザ直呼び出し（`localStorage` BYOK）の Gemini API（`gemini-helium` 固定）を導入し、`DEC-023`（PR #120〜#123）で写真 `inlineData`・`googleSearch` グラウンディング基盤を整備した。
- 実キー確認の結果、`gemini-helium` の無料枠では Google Search グラウンディングが利用不可と判明したため、登録・相場再推定は `ENABLE_GROUNDED_GEMINI_API_UI = false` によるコピー方式運用とした（PR #123）。
- 今後の運用一貫性とセキュリティ強化（API キーのブラウザ非露出・端末ごとの手動キー入力廃止・将来 Tier 1 課金キーへの安全な差し替え基盤の確保）のため、Gemini API 通信を **Cloudflare Pages Functions プロキシ（`/api/gemini`）** へ移行し、`localStorage` BYOK を廃止する（**案 B**）。

### 1.2 案 B のスコープ（今回やること）
1. **Access JWT 検証の共通化**: `functions/api/sync-config.ts` の Cloudflare Access JWT（RS256）検証を `functions/_lib/accessJwt.ts` へ抽出し、`/api/sync-config` と `/api/gemini` で単一正本を共有する。
2. **`/api/gemini` プロキシ新設**: `functions/api/gemini.ts` を追加し、認証済みリクエストに対してのみサーバー側 Secret（`SAKE_GEMINI_API_KEY`）で `generativelanguage.googleapis.com`（`gemini-helium` 固定）を呼び出す。
3. **利用対象機能（無料枠のまま）**:
   - **食事に合うお酒を相談**: Pages Functions プロキシ経由の API 実行＋プロンプトコピー方式併存。
   - **ボトル登録（単体・複数本一括）・相場目安再推定**: 引き続きコピー方式運用（`ENABLE_GROUNDED_GEMINI_API_UI = false`、サーバー側も許可アクションを `food_pairing` のみに制限）。
   - **URL 指定による説明の修正**: 引き続きコピー方式のみ（API 非対応）。
4. **`localStorage` BYOK の廃止**: クライアント側の API キー入力・保存・削除 UI および `apiKey` 保存を撤去し、既存端末に残留する旧キー（`sake-collection:gemini-api-settings:v1`）を自動削除する。
5. **ポリシー・検証ガードの改定**: `AGENTS.md` §1/§2/§6 および `scripts/verify-data.ts` を改定し、ブラウザ側ビルド成果物（`dist/`）からの外部 LLM API 参照を再び **0 件** へ引き締める。

### 1.3 変えてはいけないこと（不変条件）
- 在庫データ形式（`DB_VERSION = 1` / `BottleRecord` / `PhotoRecord` / `BackupData`）および 4 フェーズ同期・低頻度自動同期・`gas/Code.gs` を変更しない。
- 各機能のプロンプト本文（`foodPairingPrompt.ts` / `geminiPrompt.ts` / `referencePriceEstimate.ts` / `explanationCorrection.ts`）および取り込み検証・警告の意味論を変更しない。
- `functions/api/sync-config.ts` の外部仕様（URL・応答 JSON・403/500 fail-closed・`Cache-Control: no-store`）を変更しない。
- `public/sw.js` のバイパス方針（`/api/*` および非 GET は完全素通し）を壊さない（コード変更不要）。
- 外部 LLM SDK（`@google/genai` 等）や他社 LLM API は引き続き導入しない。

---

## 2. `/api/gemini` プロキシ設計（`functions/api/gemini.ts`）

### 2.1 エンドポイントとプロトコル

| メソッド・パス | 用途 | 認証 | 応答ヘッダ |
| :--- | :--- | :--- | :--- |
| `GET /api/gemini` | プロキシ利用可否・有効アクション・モデル ID の軽量確認（トークン非消費） | Access JWT 必須 | `Cache-Control: no-store` |
| `POST /api/gemini` | Gemini `generateContent` プロキシ実行 | Access JWT 必須 | `Cache-Control: no-store` |
| その他メソッド | `405 Method Not Allowed`（fail-closed） | — | `Cache-Control: no-store` |

#### `GET /api/gemini` 応答形式
- 利用可能時（`200`）:
  ```json
  {
    "ok": true,
    "available": true,
    "modelId": "gemini-helium",
    "enabledActions": ["food_pairing"]
  }
  ```
- `SAKE_GEMINI_API_KEY` 未設定時（Preview 環境等・`503` fail-closed）:
  ```json
  {
    "ok": false,
    "available": false,
    "code": "proxy_unconfigured",
    "error": "Gemini API proxy is not configured on this environment"
  }
  ```
- ローカル開発（`vite` / `vite preview`）等で `/api/gemini` が存在しない（`404`）または Access 未認証（`403`）の場合、クライアントはエラーを騒がせずコピー方式を既定として動作する。

#### `POST /api/gemini` リクエスト／レスポンス形式
- **リクエスト JSON（アクション明示型）**:
  ```ts
  export type GeminiProxyAction =
    | 'food_pairing'
    | 'reference_price'
    | 'bottle_registration';

  export interface GeminiProxyRequest {
    action: GeminiProxyAction;
    prompt: string;
    /** 将来 Tier 1（案 C）の bottle_registration 用予約フィールド */
    images?: Array<{ mimeType: 'image/jpeg' | 'image/webp'; data: string }>;
    /** 将来 Tier 1（案 C）の bottle_registration 用予約フィールド */
    allowBatch?: boolean;
  }
  ```
- **サーバー側の強制制約（クライアント信頼禁止）**:
  1. **アクション許可リスト**: 案 B 時点では `enabledActions` を `['food_pairing']` に限定し、それ以外の `action` は **`403`（`action_disabled`）** で即拒否する（将来 Tier 1 移行時のみ環境変数 `SAKE_GEMINI_ENABLE_GROUNDING === 'true'` 等で `'reference_price'` / `'bottle_registration'` を開放可能）。
  2. **モデル ID 固定**: クライアントからのモデル指定は一切受け付けず、サーバー側で `gemini-helium` をハードコード固定する。
  3. **ツール強制制御**: クライアントからの `tools` / `generationConfig` 指定は一切受け付けない。`food_pairing` では `tools` なし、将来の `reference_price` / `bottle_registration` ではサーバー側が `tools: [{ googleSearch: {} }]` を強制付与する（`responseMimeType: "application/json"` は併用しない）。
  4. **入力検証・サイズ上限**:
     - `Content-Type` が `application/json` であること。
     - CSRF 緩和のため、ブラウザ送信の `Origin` が存在する場合はリクエスト URL のオリジンと一致すること（不一致は `403`）。
     - `prompt` は非空文字列かつ上限文字数内（例: `food_pairing` 最大 40,000 文字）。
     - リクエストボディ上限チェック（案 B のテキストのみ時は 256 KiB、将来画像対応時は 10 MiB 相当）。
  5. **自動リトライ禁止・タイムアウト制御**: 無料枠消費を抑止するため上流への自動リトライは一切行わず、`AbortController` でタイムアウト（`food_pairing`: 30 秒、将来グラウンディング: 60〜90 秒、Cloudflare Proxy の 100 秒応答開始上限内）を設定する。
- **レスポンス JSON（統一契約）**:
  - 成功（`200`）:
    ```json
    {
      "ok": true,
      "text": "応答テキスト（thought: true パート除外済み）",
      "modelId": "gemini-helium",
      "finishReason": "STOP",
      "truncated": false
    }
    ```
    （※将来グラウンディング有効アクション時のみ検証済み `groundingMetadata` を任意添付）
  - 失敗（`4xx` / `5xx`）:
    ```json
    {
      "ok": false,
      "error": {
        "code": "quota_exceeded | grounding_unavailable | invalid_api_key | model_not_found | payload_too_large | timeout | network_error | server_error | request_error | blocked_or_empty | invalid_input | proxy_unconfigured | action_disabled | unauthorized",
        "message": "ユーザー向け日本語メッセージ（キー・クエリ・Data URL サニタイズ済み）",
        "httpStatus": 429,
        "retryable": false,
        "shouldSuggestFallback": true
      }
    }
    ```
  - 上流 Gemini API への送信は引き続き `x-goog-api-key` ヘッダーのみを使用（URL クエリ禁止）。エラー詳細からは API キー文字列・`AIza...` パターン・`?key=`・画像 Data URL を必ずマスクし、`console.error` にもキーやユーザー入力本文を出力しない。

### 2.2 セキュリティヘッダ・Service Worker 整合
- `public/_headers` に以下を追加し、`scripts/verify-data.ts`（`verifySecurityHeadersContent`）および `tests/securityHeaders.test.ts` で `/api/gemini` の `Cache-Control: no-store` を機械検査する。
  ```text
  /api/gemini
    Cache-Control: no-store
  ```
- `public/sw.js` はすでに `url.pathname.startsWith('/api/')` および非 GET メソッドを完全バイパスしているため改修不要（`tests/pwaPolicy.test.ts` に `/api/gemini` GET/POST バイパス確認を追加）。

---

## 3. Access JWT 検証の共通化（`functions/_lib/accessJwt.ts`）

現在 `functions/api/sync-config.ts` に内包されている Access JWT 検証ロジックを、Cloudflare Pages Functions の非公開共有モジュール **`functions/_lib/accessJwt.ts`**（アンダースコア始まりディレクトリのため HTTP ルートとして公開されない）へ抽出する。

### 3.1 抽出する責務
- 型定義：`PagesFunction`, `AccessAuthEnv`（`SAKE_ACCESS_TEAM_DOMAIN?: string`, `SAKE_ACCESS_AUD?: string`）, `AccessAuthResult`
- 検証関数：
  - `normalizeTeamDomain(domainInput: string)`
  - `getAccessJwks(certsUrl: string, forceRefresh?: boolean)`（1 時間メモリキャッシュ＋`kid` 不一致時 1 回強制再取得＋テスト用リセット対応またはモジュール分離維持）
  - `verifyCloudflareAccessJwt(jwt: string, teamDomain: string, expectedAud: string)`（RS256・`kid`・`exp`・`nbf`・`iss`・`aud`・署名検証）
  - `authenticateAccessRequest(request: Request, env: AccessAuthEnv, logPrefix: string)`:
    - `SAKE_ACCESS_TEAM_DOMAIN` / `SAKE_ACCESS_AUD` 欠損 → `500` fail-closed（`Cache-Control: no-store`）
    - `Cf-Access-Jwt-Assertion` ヘッダー欠損 → `403` fail-closed（`Cache-Control: no-store`）
    - 署名・クレーム検証失敗 → `403` fail-closed（`Cache-Control: no-store`）
    - JWKS 取得障害・例外 → `500` fail-closed（`Cache-Control: no-store`）
    - 検証通過 → `{ ok: true }`
  - `jsonNoStoreResponse(body: unknown, status: number): Response`（全応答への `Content-Type: application/json`＋`Cache-Control: no-store` 強制ヘルパー）

### 3.2 `sync-config.ts` との互換性
- `functions/api/sync-config.ts` は `authenticateAccessRequest` と `jsonNoStoreResponse` を利用する形にリファクタする。
- 既存の `tests/syncConfigFunction.test.ts`（9 ケース：一時 RSA 鍵ペアによる RS256 実署名・JWKS ローテーション・環境変数欠損 500・JWT 不正 403・全応答 `no-store`）が **無修正で全通過** することを必須条件とする。

---

## 4. キー管理方式（Cloudflare Secrets・Preview 未設定 fail-closed）

| 環境 | `SAKE_ACCESS_TEAM_DOMAIN` / `SAKE_ACCESS_AUD` | `SAKE_GEMINI_API_KEY` | `SAKE_GEMINI_ENABLE_GROUNDING`（将来予約） | `/api/gemini` 挙動 |
| :--- | :---: | :---: | :---: | :--- |
| **Production** | 設定済み | **設定する（Secret）** | 未設定（案 B では `false` 扱い） | 食事相談 API のみ `200` 稼働 |
| **Preview** | 設定済み | **意図的に未設定** | 未設定 | **`503`（`proxy_unconfigured`）で fail-closed** → UI はコピー方式へ案内 |
| **ローカル開発** | 未設定 | 未設定 | 未設定 | `/api/gemini` 不在または `403`/`503` → コピー方式で動作 |

### 4.1 運用・緊急対応ルール（`docs/step4-operations.md` へ反映予定）
- **Preview 分離の徹底**: Preview 環境は本番 GAS 共有時の教訓（`docs/step4-operations.md` §6.7）と同様に、**Preview 環境の Secrets には `SAKE_GEMINI_API_KEY` を登録しない**。将来 Production へ Tier 1 課金キーを登録しても、Preview からの誤実行・課金消費を構造上遮断できる。
- **キー漏洩・無料枠停止・緊急遮断**: Cloudflare Pages Production の `SAKE_GEMINI_API_KEY` を削除または差し替えて再デプロイするだけで全端末に即反映でき、全端末での手動再入力が不要になる。

---

## 5. `localStorage` BYOK の廃止とクリーンアップ

### 5.1 廃止するもの
- `localStorage` への API キー保存（`apiKey` フィールド・`saveGeminiApiSettings`・`clearGeminiApiSettings`・`isValidGeminiApiKeyFormat` 等のクライアント側キー管理 API）。
- `src/components/GeminiApiSettingsPanel.tsx` の API キー入力欄・表示トグル・保存・削除 UI。
- `FoodPairingConsultModal.tsx` 内のインライン API キー入力パネル。
- `src/services/geminiApiService.ts` からの `generativelanguage.googleapis.com` 直接呼び出しおよび `apiKey` 引数。

### 5.2 残すもの・置き換えるもの
- **既存端末の残留キー自動消去（必須マイグレーション）**:
  - 過去に BYOK を設定済みだった端末の `localStorage` に残っている旧キー **`sake-collection:gemini-api-settings:v1`**（平文 `apiKey` を含む）は、アプリ起動時または相談モーダル／設定読込時に自動 `removeItem` して確実に消去する（削除関数 `purgeLegacyGeminiApiKeyStorage()` を用意し、単体テスト＋E2E で検証）。
- **相談方式の記憶（非秘匿 UI 設定のみ）**:
  - ユーザーの優先相談方式（`'api' | 'prompt_copy'`）のみを保持する軽量ストレージ（新キー例：`sake-collection:gemini-ui-prefs:v1`、スキーマ `{ schemaVersion: 1, preferredMode: 'api' | 'prompt_copy' }`）へ分離し、API キー等の秘匿情報は構造上保存できない型にする。
- **データ管理画面のステータス表示**:
  - `DataManagementView.tsx` の旧キー設定カードは、軽量な「Gemini API 連携ステータス」（利用モデル `gemini-helium` 固定・認証済みサーバー経由・現在の対象は食事相談のみ・登録/相場はコピー方式運用・任意の「接続状態を確認（`GET /api/gemini`）」ボタン）へ置き換える。
- **食事相談モーダル（`FoodPairingConsultModal.tsx`）の初期方式解決**:
  - モーダルオープン時に `GET /api/gemini` でプロキシ利用可否を確認（軽量・トークン非消費）：
    - `200`（`available: true`）: 保存済み `preferredMode ?? 'api'` を採用。
    - `503`（`proxy_unconfigured`：Preview 等）/ `403` / `404`（ローカル） / オフライン: 自動で `'prompt_copy'` を既定とし、API タブ選択時は「この環境ではプロキシ未設定／オフラインのため利用できません」と表示してコピー方式を案内する。
  - HTTP `429` やエラー時の **1 タップ「プロンプトをコピーして切替」** フォールバックは現行のまま維持する。

---

## 6. `AGENTS.md` §1・§2・§6 および検証ガードの改定方針

実装 PR（PR-1 / PR-2）にて以下のとおり正本ルールと機械検査を改定する（本 docs-only PR では改定せず設計合意のみ行う）。

### 6.1 `AGENTS.md` §1 改定案
> - アプリから外部 LLM の API を直接呼ばない方針を原則とし、例外として **Cloudflare Pages Functions（`functions/api/gemini.ts` 単一ファイルのみ）** 経由で、Cloudflare Access JWT 検証を通過した認証済みリクエストに対してのみ **Gemini REST API（`generativelanguage.googleapis.com`、`gemini-helium` 固定）** の呼び出しを許可する（無料枠超過・プロキシ未設定・オフライン時等のフォールバック用にプロンプトコピー方式を維持）。現在の許可対象機能は **「食事に合うお酒を相談」** のみとし（登録・相場再推定・説明修正はコピー方式運用、将来 Tier 1 キー等で登録・相場を有効化できる拡張口はサーバー側許可リストで制御）、ブラウザ側コード（`src/`・`dist/`）・GAS・Service Worker・他社 LLM API・外部 LLM SDK は禁止する。

### 6.2 `AGENTS.md` §2・§6 および `scripts/verify-data.ts` 改定案
- **`ALLOWED_GEMINI_API_SOURCE_FILES`**:
  - 現行: `['src/services/geminiApiService.ts']`
  - 改定後（PR-2 完了時）: **`['functions/api/gemini.ts']`**（ブラウザ側 `src/` からの直呼び出しを再び全面禁止）
- **`MAX_ALLOWED_GEMINI_DIST_FILES`**:
  - 現行: `1`
  - 改定後（PR-2 完了時）: **`0`**（クライアントビルド成果物 `dist/` に `generativelanguage.googleapis.com` が一切含まれないことを機械検査）
- **呼び出し元許可リストの分離（API 実行と状態確認を明確分離）**:
  従来の単一 `ALLOWED_GEMINI_API_CALLERS` を廃止し、責務別に以下 2 つの許可リストへ分離して `verify:data` で機械検査する（import された関数名／参照シンボルが許可区分に収まっていることも検査）。
  - **`ALLOWED_GEMINI_API_EXECUTE_CALLERS`（`POST /api/gemini` による生成実行）**:
    - 案 B 時点: **`['src/components/FoodPairingConsultModal.tsx']` のみ**。
    - 登録（`GeminiConsultSection.tsx`）・相場再推定（`ReferencePriceEstimateModal.tsx`）・説明修正（`ExplanationCorrectionModal.tsx`）・設定／ステータス画面（`GeminiApiSettingsPanel.tsx` / `DataManagementView.tsx`）・`syncService.ts`・`src/storage/*`・`gas/`・`public/` からの実行呼び出しはすべて拒否する。
  - **`ALLOWED_GEMINI_API_STATUS_CALLERS`（`GET /api/gemini` によるトークン非消費の稼働確認）**:
    - 案 B 時点: **`['src/components/FoodPairingConsultModal.tsx', 'src/components/GeminiApiSettingsPanel.tsx']`**（`DataManagementView.tsx` が状態確認を直接行う場合はその置換先ファイルのみ）。
  - **登録・相場再推定の扱い（休眠コードと実呼び出し元の分離）**:
    - `GeminiConsultSection.tsx` および `ReferencePriceEstimateModal.tsx` は案 B 時点では **いずれの許可リストにも含めず**、`src/services/geminiApiService.ts` からの実行・状態確認呼び出しを持たない（`generateBottleRegistrationWithGemini` / `generateReferencePriceEstimateWithGemini` および `inlineData` / `groundingMetadata` 関連関数・型自体は `src/services/geminiApiService.ts` に保持し、UI 側の休眠呼び出し配線は PR-2 で切り離す）。
    - 将来 Tier 1（案 C）で有効化する際に、サーバー側 `SAKE_GEMINI_ENABLE_GROUNDING = "true"` と併せて `ALLOWED_GEMINI_API_EXECUTE_CALLERS` へ両ファイルを明示追加する。
- **`AGENTS.md` §6（キー保管）**:
  - Gemini API キーは **Cloudflare Pages Production Secrets（`SAKE_GEMINI_API_KEY`）のみ** に保管し、Preview 環境には設定しない（fail-closed）。ブラウザの `localStorage`・IndexedDB・バックアップ・同期・`VITE_GEMINI_*`・リポジトリには一切保持しない。
- **`verifySecurityHeadersContent`**:
  - `public/_headers` および `dist/_headers` に `/api/gemini` の `Cache-Control: no-store` が存在することを必須検査に追加。

---

## 7. 将来 Tier 1 キー差し替えで案 C へ移行できる設計

案 B でプロキシへ移行したあと、将来 Tier 1（課金アカウント紐づけ＋月 5,000 検索無料枠）で登録・相場再推定の API を有効化（案 C）したくなった場合、**アーキテクチャ変更なし・最小差分**で移行できる構造を保つ。

| 要素 | 案 B 時点の状態 | 案 C（Tier 1）移行時の差分 |
| :--- | :--- | :--- |
| **API キー保管** | Production Secret `SAKE_GEMINI_API_KEY`（無料枠キー）、Preview 未設定 | Production の Secret 値を Tier 1 キーへ差し替えるだけ（全端末ゼロ操作） |
| **プロキシ許可アクション** | `functions/api/gemini.ts` に `reference_price` / `bottle_registration` の型とハンドラ境界を予約し、既定 `enabledActions = ['food_pairing']` で他は `403 action_disabled` | Cloudflare Production 環境変数 `SAKE_GEMINI_ENABLE_GROUNDING = "true"` を設定（または許可リスト解放）し、サーバー側で `tools: [{ googleSearch: {} }]` を自動付与 |
| **クライアント API 基盤** | `src/services/geminiApiService.ts` に `photoRecordToGeminiInlineImage`・`validateAndPrepareInlineImages`・`extractGeminiGroundingMetadata`・登録/相場呼び出し関数を `/api/gemini` 向けに整合させたまま保持（`GeminiConsultSection.tsx` / `ReferencePriceEstimateModal.tsx` からの実呼び出しは切り離し、`ALLOWED_GEMINI_API_EXECUTE_CALLERS` 非掲載） | `ALLOWED_GEMINI_API_EXECUTE_CALLERS` へ登録・相場コンポーネントを明示追加し、`GET /api/gemini` の `enabledActions` に応じて UI の API タブ／ボタンを再接続・有効化 |
| **課金安全弁** | 無料枠のため 429 で自動停止 | Google Cloud 予算アラート＋必要に応じてプロキシ側ソフト回数制限を追加（既存の 1 タップコピー方式フォールバックをそのまま活用） |
| **データプライバシー** | 食事相談テキストのみ（非公開除外済み） | Tier 1 規約により写真・在庫データともモデル学習・人間レビュー対象外へ自動昇格 |

---

## 8. PR 分割計画

設計承認後、以下の **実装 2 PR**（本 docs-only PR を含め計 3 PR）で段階的に安全移行する。

### PR-0（本 PR・docs-only）: 設計書作成・承認
- 対象: `docs/gemini-proxy-design.md` のみ（コード・既存設定無変更）。
- 完了条件: 設計レビュー承認・マージ、`npm run verify` exit 0。

### PR-1（サーバー側基盤）: Access JWT 共通化・`/api/gemini` プロキシ・`_headers`・単体テスト
- 対象:
  - `functions/_lib/accessJwt.ts`（`sync-config.ts` から抽出）
  - `functions/api/sync-config.ts`（共通ヘルパー利用へリファクタ、挙動不変）
  - `functions/api/gemini.ts`（GET 状態確認 / POST `food_pairing` プロキシ / 将来 `reference_price`・`bottle_registration` 拡張予約 / `SAKE_GEMINI_API_KEY` 未設定 `503` fail-closed / `no-store` / エラー分類＆キーサニタイズ）
  - `public/_headers`（`/api/gemini` `Cache-Control: no-store` 追加）
  - `scripts/verify-data.ts`（移行過渡期として `functions/api/gemini.ts` を `ALLOWED_GEMINI_API_SOURCE_FILES` に追加し、`/api/gemini` `no-store` 検査を追加）
  - `tests/geminiProxyFunction.test.ts`（新規：RS256 実署名・`exp`/`nbf`/`iss`/`aud`・JWKS ローテーション・未設定 `503`・JWT 欠損 `403`・`food_pairing` 正常/429/タイムアウト・未許可アクション `403`・キー非露出・`no-store`）
  - `tests/securityHeaders.test.ts`・`tests/pwaPolicy.test.ts`・`tests/verifyData.test.ts`
- 特徴: 既存クライアント UI 挙動は不変のまま、サーバー側セキュリティ境界と認証共通化を独立レビューできる。

### PR-2（クライアント移行・BYOK 廃止・検証ガード引き締め・E2E・ドキュメント現行化）
- 対象:
  - `src/services/geminiApiService.ts`（`/api/gemini` 呼び出しへ切替、`generativelanguage.googleapis.com` 直参照と `apiKey` 引数を完全削除、`inlineData` / `groundingMetadata` 型と関数は `/api/gemini` 向けに整合保持）
  - `src/storage/geminiSettingsStorage.ts`（`apiKey` 保存廃止、`sake-collection:gemini-ui-prefs:v1` へ分離、旧 `sake-collection:gemini-api-settings:v1` 自動削除マイグレーション追加）
  - `src/components/FoodPairingConsultModal.tsx`・`src/components/DataManagementView.tsx`・`src/components/GeminiApiSettingsPanel.tsx`（またはプロキシ状態カードへ簡素化）・`src/components/ReferencePriceEstimateModal.tsx`・`src/components/GeminiConsultSection.tsx`（`geminiApiService.ts` からの休眠呼び出しを切り離し、コピー方式固定・両許可リスト非掲載）
  - `scripts/verify-data.ts`（`ALLOWED_GEMINI_API_SOURCE_FILES` を `functions/api/gemini.ts` のみ・`MAX_ALLOWED_GEMINI_DIST_FILES = 0` へ引き締め、呼び出し元検査を `ALLOWED_GEMINI_API_EXECUTE_CALLERS` / `ALLOWED_GEMINI_API_STATUS_CALLERS` の 2 区分へ分離）
  - `tests/geminiApiService.test.ts`・`tests/geminiSettingsStorage.test.ts`・`tests/verifyData.test.ts`
  - `e2e/helpers/testEnv.ts`・`e2e/food-pairing-api.spec.ts`（`/api/gemini` モックへ移行・旧 `localStorage` キー自動削除検証・`503` Preview 未設定フォールバック検証）
  - `AGENTS.md`・`docs/architecture.md`・`docs/requirements.md`・`docs/step4-operations.md`・`docs/verification-checklist.md`・`docs/decisions-and-incidents.md`（`DEC-024` 追記）

---

## 9. 完了条件

### 9.1 自動検証（PR-1 / PR-2 共通）
- `npm run verify`（6 ステップすべて）が exit 0 であること。
  - PR-2 完了時点で `verify:dist` の `dist/` 内 Gemini API 直接参照ファイル数が **0** であること。
  - `verify:data` / `verify:dist` で `/api/gemini` の `Cache-Control: no-store` が検査通過すること。
- `tests/syncConfigFunction.test.ts`（既存 9 ケース無変更）および `tests/geminiProxyFunction.test.ts` が全通過すること。
- `npm run test:e2e`（Playwright 全件）および CI 視覚証跡（`visual-evidence.yml`）が通過すること。

### 9.2 条件付き実環境確認（PR-2 マージ後・1 回のみ、`docs/verification-checklist.md` §5 該当）
`functions/` および `public/_headers` を変更するため、マージ後に以下を 1 回確認する：
1. **Cloudflare Pages Secrets 設定**: Production のみに `SAKE_GEMINI_API_KEY` を設定し、Preview 環境には未設定であることを確認。
2. **本番（Access 認証済み）確認**:
   - `GET /api/gemini` が `200` + `Cache-Control: no-store` で `enabledActions: ["food_pairing"]` を返すこと。
   - 食事相談をアプリ内実行でき、応答が表示されること（DevTools ネットワーク欄に `generativelanguage.googleapis.com` も API キーも一切現れないこと）。
   - 旧 `localStorage` キー（`sake-collection:gemini-api-settings:v1`）が自動削除されていること。
3. **fail-closed 確認**:
   - 未認証アクセスが Access または `403` で遮断されること。
   - Preview 環境（シークレットウィンドウ・閲覧のみ）で `/api/gemini` が `503`（`proxy_unconfigured`）となり、食事相談が自動的にコピー方式へフォールバックすること。
4. **エッジヘッダ確認**: `/api/gemini` の実配信応答に `Cache-Control: no-store` および必須セキュリティヘッダが付与されていること。

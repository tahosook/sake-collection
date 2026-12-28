# sake-collection 検証・実機確認運用チェックリスト（正本）

作成日: 2026-12-18  
関連ルール: [AGENTS.md](../AGENTS.md) ／ 要件定義: [docs/requirements.md](requirements.md) ／ システム仕様: [docs/architecture.md](architecture.md) ／ 公開・運用手順: [docs/step4-operations.md](step4-operations.md)

本書は、`sake-collection` において**通常 PR の毎回の実機確認を原則不要（条件付き実確認のみ）**とするための検証責務分担・チェックリスト・条件付き実機／実環境確認トリガーを定める正本です。

> [!IMPORTANT]
> **不変条件（データ形式・同期・GAS・秘匿情報）**
> 本チェックリストの運用・自動検証整備によって、データ形式（`DB_VERSION = 1` / `BottleRecord` / `PhotoRecord` / `BackupData`）、4 フェーズ同期プロトコル、`gas/Code.gs`・`gas/appsscript.json`、およびセキュリティ境界（Cloudflare Access / Functions JWT 検証 / GAS 合言葉認証）を変更しません。テスト・証跡・PR コメントには実データ・実写真・実 GAS URL・合言葉・トークン・Access 設定値を一切含めません。

---

## 1. 基本方針：実機確認の原則不要化と条件付き実施

1. **通常 PR（UI・ロジック・ドメイン・ストレージ・テスト・ドキュメント変更）**  
   - **実機確認は不要**です。標準検証 `npm run verify`（6 ステップ）、追加のセキュリティ／インフラ自動テスト、Playwright による主要フロー UI テスト、および PR 固定コメントに添付されるモバイル／デスクトップのスクリーンショット証跡をもって完了判断を行います。
   - 特にプレビュー環境（`*.sake-collection-cs2.pages.dev`）は本番 GAS と同一バックエンドを共有しているため、通常の UI・機能確認でプレビュー URL を開かない運用を原則とします（詳細は [docs/step4-operations.md](step4-operations.md) §3.3・§6.7 参照）。
2. **条件付き実機・実環境確認**  
   - ブラウザ／OS 固有 API、Cloudflare エッジ配信、Access 認証設定、GAS デプロイ、PWA インストール・オフライン挙動など、ローカル・CI のヘッドレスブラウザでは再現できない領域に変更が及ぶ場合のみ、§4 のトリガー表に従って限定的に実施します。

---

## 2. 検証レイヤー構成

| レイヤー | 実行コマンド／トリガー | 主な担保対象 | 導入状況 |
| :--- | :--- | :--- | :---: |
| **第 1 層：標準静的・ロジック検証** | `npm run verify`（CI `verify.yml` ＋ PR 前実行） | `verify:data`（サンプルデータ整合性・禁止コメント・許可外画像/JSON・許可リスト外 LLM API/SDK 禁止（`functions/api/gemini.ts` のみ・`dist/` 0 件）・呼び出し元許可リスト 2 区分（`ALLOWED_GEMINI_API_EXECUTE_CALLERS` / `ALLOWED_GEMINI_API_STATUS_CALLERS`）・秘匿情報（`VITE_GAS_` / `VITE_GEMINI_` / Google API キー形式）/他アプリ識別子・GAS 定数一致・`/api/gemini` `no-store`）、`verify:types`、`verify:lint`、`verify:test`（ドメイン・ストレージ・同期・PWA ポリシー・GAS `node:vm`・Functions Access JWT 検証）、`verify:build`、`verify:dist` | 実装済 |
| **第 2 層：Functions・ヘッダ自動検証** | `npm run verify:test` / `npm run verify:dist` に組込 | `functions/api/sync-config.ts` の Access JWT 署名・クレーム・fail-closed 検証（メモリ内一時 RSA 鍵生成）、`public/_headers` および `dist/_headers` の必須セキュリティヘッダ・キャッシュヘッダ検査 | 実装済 |
| **第 3 層：視覚証跡（PR 固定コメント）** | CI 1 ワークフロー内 2 ジョブ分離（`capture`: `contents: read` / `comment`: `needs: capture`・`pull-requests: write`・同一リポジトリ PR 限定・非 checkout） | サンプルデータ＋外部通信全遮断の `vite preview` 上で主要画面のモバイル（`390x844`）／デスクトップ（`1280x800`）スクリーンショット撮影、許可リスト無害化済みマニフェスト表＋Artifact リンクを PR 固定コメントへ自動添付 | 実装済 |
| **第 4 層：ブラウザ主要フロー UI テスト** | `npm run test:e2e`（CI Playwright 実行） | 一覧・まとめ表示・詳細・状態遷移・まとめて開封・本数調整・手動登録/編集・バックアップ復元・クリップボード＆Gemini 往復・写真 EXIF 除去・モック GAS による自動同期 | 実装済 |

---

## 3. `sake-collection` 固有項目の検証マッピング（6 項目）

| # | 固有項目 | 自動検証で担保する範囲 | 条件付き実機／実環境確認に残す範囲 | 状態 |
| :-: | :--- | :--- | :--- | :---: |
| **1** | **Functions JWT 検証**（`functions/api/sync-config.ts`） | Vitest で `onRequestGet` を直接呼び出し、一時生成 RSA 鍵ペアによる RS256 署名検証・`exp`/`nbf`/`iss`/`aud` 検証・JWKS ローテーション再取得・環境変数未設定時 500・JWT 欠損/不正時 403・全応答 `Cache-Control: no-store` の fail-closed 挙動を検証 | Cloudflare Access の Application / AUD / Team Domain 変更、または `functions/` 変更時のみ実環境で疎通確認 | 実装済（`tests/syncConfigFunction.test.ts`） |
| **2** | **セキュリティヘッダ配信**（`public/_headers`） | `verify:dist`＋Vitest で `public/_headers` および `dist/_headers` の存在と、`X-Content-Type-Options: nosniff`・`X-Frame-Options: DENY`・`Referrer-Policy`・`Permissions-Policy`・`/api/sync-config` `no-store`・`/sw.js` 等 `no-cache` を機械検査（`vite preview` が `_headers` を配信しない制約を補完） | `public/_headers`・`functions/`・Cloudflare Pages 設定変更時のみ実 URL に対してエッジ配信ヘッダを確認 | 実装済（`scripts/verify-data.ts`・`tests/securityHeaders.test.ts`） |
| **3** | **プレビューの本番 GAS 共有** | Playwright テスト・スクリーンショット撮影はすべてローカル静的配信（`vite preview`）＋外部ネットワーク遮断＋モック GAS（RFC 2606 `.invalid` ドメイン）で完結させ、CI や日常開発でプレビュー URL へ接続しない | やむを得ずプレビュー URL を開く場合（Access / Functions / `_headers` 確認）はシークレットウィンドウを使用し、同期禁止・登録/編集/削除禁止（サンプルデータ状態または閲覧のみ）を厳守 | 実装済（`docs/step4-operations.md` §6.7・`e2e/`） |
| **4** | **クリップボードと Gemini 往復** | Playwright で単体登録・一括取り込み（`cropBox`）・説明修正・相場再推定・食事ペアリング相談のプロンプトコピー（非公開情報除外・背景注意表示の構造確認）、ダミー JSON 貼り付け反映、`userEditedFields` 上書き保護を検証 | iOS Safari / Android Chrome の OS クリップボード許可仕様・実 Gemini アプリとの往復導線を大きく変更した場合のみ実機確認 | 実装済（`e2e/gemini-clipboard.spec.ts`） |
| **5** | **写真の EXIF 除去**（`src/domain/photoUtils.ts`） | Playwright（実 Chromium Canvas）で実行時にメモリ生成した擬似 EXIF（APP1 `0xFFE1` + `Exif\0\0` + ダミー GPS）入り JPEG を `<input type="file">` へ投入し、IndexedDB 保存後の `PhotoRecord.dataUrl` から APP1/EXIF マーカーが完全消失し、長辺 1600px 以下 JPEG・`contentHash`/`byteSize` 一致となることを検証（`cropBox` 切り出し含む） | iOS HEIC 自動変換・実カメラ撮影の EXIF Orientation 回転など OS 固有デコード処理を変更した場合のみ実機確認 | 実装済（`e2e/photo-exif.spec.ts`・`tests/photoAndBatchStorage.test.ts`） |
| **6** | **低頻度自動同期**（`useAutoSync.ts` / `autoSyncService.ts`） | Vitest（ポリシー・サービス・排他）に加え、Playwright で外部通信遮断＋架空モック URL の `page.route` 応答により、サンプルデータ読み込み時非発火・設定未保存時非発火・`dirty` 時 `visibilitychange(hidden)` Push 発火＆`syncDirty` クリア・失敗時 UI 非ブロック＆クールダウンを検証 | 実スマホ PWA のバックグラウンドサスペンドや OS による通信打ち切りに関わる変更時のみ実機確認 | 実装済（`e2e/auto-sync.spec.ts`・`tests/autoSync*.test.ts`） |
| **7** | **食事相談 `/api/gemini` プロキシ移行・BYOK 廃止**（`functions/api/gemini.ts` / `geminiSettingsStorage.ts` / `geminiApiService.ts` / `FoodPairingConsultModal.tsx` / `GeminiApiSettingsPanel.tsx`） | Vitest（RS256 実署名・`503` fail-closed・`403 action_disabled`・ストリーム 256 KiB 上限・旧 `localStorage` キー自動削除・`preferredMode` のみ保存・`ALLOWED_GEMINI_API_EXECUTE_CALLERS` / `ALLOWED_GEMINI_API_STATUS_CALLERS` シンボル検査）に加え、Playwright で `/api/gemini` モックにより旧キー自動削除・Preview `503` フォールバック・`200` 相談成功・外部 LLM 直通信ゼロ・非公開情報除外・HTTP `429` フォールバック・バックアップ非混入・登録/相場再推定のコピー方式固定を検証 | PR-2 マージ後に 1 回のみ、Production Secrets 設定・Preview `503` fail-closed・`GET /api/gemini` `no-store`・実応答・DevTools での外部直通信/キー非露出を確認 | 実装済（`e2e/food-pairing-api.spec.ts`・`e2e/reference-price-api.spec.ts`・`e2e/registration-api.spec.ts`・`tests/gemini*.test.ts`） |

---

## 4. 通常 PR の完了・マージ前チェックリスト

実機確認を行わずにマージ判断を行うため、PR ごとに以下を確認します（軽ゲートは「標準検証」と「差分確認」のみ）。

- [ ] **標準検証コマンド**: CI およびローカルで `npm run verify`（6 ステップすべて）が exit 0 であること。
- [ ] **設計条件照合**: PR 本文の「設計条件チェックリスト」（軽を除く）の全項目に対応箇所・検証方法が記載されていること。
- [ ] **UI テスト**: UI・画面・フローに関わる変更で `npm run test:e2e`（Playwright 主要フロー）が exit 0 であること。
- [ ] **視覚証跡確認**: PR 固定コメントの撮影マニフェスト表が全対象画面 `captured` であり、必要に応じ Artifact のモバイル／デスクトップ画像で文字切れ・重なり・はみ出し・タップ領域破綻がないこと。
- [ ] **秘匿情報・実データ非混入**: サンプルデータ・コード生成画像・架空 `.invalid` ドメインのみを使用し、実データ・実写真・実 GAS URL・合言葉・トークン・他アプリ識別子が含まれていないこと。
- [ ] **条件付き実機確認の要否判定**: 下記 §5 のトリガーに該当しないこと（該当する場合は対象項目のみ実施して PR に記録）。

> [!NOTE]
> **Dependabot による自動依存更新 PR の扱い**: Dependabot PR は PR 本文の「設計条件チェックリスト」記入対象外とします。CI（`Verify` および `Visual Evidence`）通過と差分確認後に人間が手動マージします（自動マージ禁止。詳細は [docs/step4-operations.md](step4-operations.md) §6.8）。なお、`vite`（`vite.config.ts` の SW 注入連携）や `idb` 等の `major` 更新で §5 のトリガーに波及する変更が含まれる場合は、マージ後の条件付き確認要否を検討します。

---

## 5. 条件付き実機・実環境確認トリガー

以下のいずれかに該当する変更を行う PR のみ、該当行の確認を実施します。該当しない変更では実機確認を要求しません。

| 変更領域・トリガー | 確認内容と手順 |
| :--- | :--- |
| **`functions/` または Cloudflare Access 設定変更** | 本番または条件付きプレビューで未認証遮断（Access 画面リダイレクト）・本人ログイン・`/api/sync-config` 自動取得・`Cache-Control: no-store` を確認（[docs/step4-operations.md](step4-operations.md) §3.4・§6.7） |
| **`public/_headers` または Pages ホスティング設定変更** | 実配信 URL に対して応答ヘッダ（`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `/api/sync-config` `no-store`, `/sw.js` `no-cache`）がエッジから配信されていることを確認（[docs/step4-operations.md](step4-operations.md) §3.5） |
| **`gas/Code.gs` または `gas/appsscript.json` 変更** | `clasp push` / `clasp deploy` 後に `curl -L` による GET `METHOD_NOT_ALLOWED`・不正合言葉 POST `UNAUTHORIZED` の fail-closed 疎通を確認（[docs/step4-operations.md](step4-operations.md) §6.4） |
| **`public/sw.js` / `manifest.webmanifest` / `vite.config.ts` SW 注入変更** | スマホ実機（iOS Safari / Android Chrome）でホーム画面追加後の standalone 起動・機内モードオフライン起動・Cache Storage 非汚染を確認（[docs/step4-operations.md](step4-operations.md) §5 シナリオ 6） |
| **画像入力／Canvas デコード変更（`photoUtils.ts` / ファイル選択 UI 等）** | 実機（特に iOS Safari）でカメラ撮影／ライブラリ選択（HEIC 含む）による取り込み・回転向き・EXIF 除去を確認 |
| **クリップボード処理・Gemini 相談導線の大幅変更** | 実機ブラウザでコピー操作→Gemini アプリ貼り付け→JSON コピー→アプリ戻り貼り付けの一連が OS 制約に引っかからないことを確認 |
| **自動同期のライフサイクル・排他・通信基盤変更** | 実機 PWA でバックグラウンド移行・復帰時の動作、および事前ローカルバックアップ取得後の実同期に異常がないことを確認 |
| **Gemini API プロキシ（`/api/gemini` 初回導入・認証/Secret 変更時）** | マージ後に 1 回のみ、Production のみに `SAKE_GEMINI_API_KEY` を設定（Preview は未設定）し、Access 認証済み本番で `GET /api/gemini` `200` + `no-store`・食事相談実応答・DevTools 上の外部直通信/キー非露出・旧 `localStorage` キー自動削除、Preview で `503 proxy_unconfigured` によるコピー方式自動フォールバックを確認 |

---

## 6. CI 証跡・テストのセキュリティおよび無害化ルール

公開リポジトリ（`tahosook/sake-collection`）で安全な自動証跡運用を維持するため、以下を厳守します。

1. **実行ジョブとコメント投稿ジョブの分離（1 ワークフロー内 2 ジョブ分離）**:
   - `capture` ジョブには読み取り権限（`contents: read`）のみを与え、`pull-requests: write` 権限を付与しません。
   - `comment` ジョブは `needs: capture` とし、同一リポジトリからの PR のみ（`github.event.pull_request.head.repo.full_name == github.repository`）実行して `pull-requests: write` 権限のみを持ちます。PR ブランチのコードを `actions/checkout` せず、ダウンロードした Artifact のみから無害化済み Markdown を生成し、常に Job Summary へ出力したうえで固定コメントを更新します（Dependabot 発 PR 等の read-only `GITHUB_TOKEN` に起因する HTTP `403`（`Resource not accessible by integration`）の場合のみ、PR コメント投稿・更新をスキップして正常終了します。rate limit 等のその他 `403` および `403` 以外の API エラーは失敗させます）。
2. **許可リスト方式の無害化**:
   - コメント生成側が Artifact から受け取るマニフェストは固定スキーマ・許可リスト（固定 `screenId`・固定 `viewport`・`^[a-z0-9-]+\.png$` ファイル名・固定ステータス・数値範囲・PNG マジックバイト確認）のみを受け入れ、自由記述文字列やエラーログを PR コメントへ転記しません。
   - PR 番号・コミット SHA・Actions Run URL は GitHub イベントコンテキストから取得します。
3. **外部通信の遮断**:
   - Playwright の視覚証跡・UI テストは `vite preview` に対して実行し、テストコード側で未許可の外部オリジン（実 GAS URL・外部 LLM API・Cloudflare 本番等）へのリクエストを即座に遮断します。

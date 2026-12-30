# sake-collection 開発ルール

本書が `sake-collection` における開発・運用ルールの正本。現行システムの仕様正本は [docs/architecture.md](docs/architecture.md)、要件の正本は [docs/requirements.md](docs/requirements.md)、公開・運用手順の正本は [docs/step4-operations.md](docs/step4-operations.md)、検証・実機確認運用チェックリストの正本は [docs/verification-checklist.md](docs/verification-checklist.md) とする。
※ `docs/archive/` 配下の履歴設計書・過去監査レポートは導入時の経緯記録であり、通常の仕様確認・コード探索では原則除外して上記正本 5 文書（＋[docs/decisions-and-incidents.md](docs/decisions-and-incidents.md)）のみを参照する（過去の設計経緯・不採用案を調査する場合を除く）。

## 1. 基本原則

- スタックは React＋TypeScript＋Vite＋Tailwind CSS＋PWA（ローカルファースト）。
- 正本データは端末内 IndexedDB に保存する。リポジトリ内で管理するのは、酒の種類・種類別属性の定義と、開発・受入確認用のサンプルデータのみであり、ユーザーのコレクションデータとは完全に分離する。定義やサンプルデータの更新によって既存のコレクションデータを壊さない（スキーマ互換性と移行方針を必ず検討する）。
- アプリから外部 LLM の API を直接呼ばない方針を原則とし、例外として **Cloudflare Pages Functions プロキシ（`functions/api/gemini.ts` 単一ファイルのみ）** を通じ、Cloudflare Access JWT 検証を通過した認証済みリクエストに対してのみ **Gemini REST API（`generativelanguage.googleapis.com`、`gemini-helium` 固定）** の呼び出しを許可する（無料枠超過・プロキシ未設定・オフライン時等のフォールバック用にプロンプトコピー方式を常設）。キーは 2 系統に物理分離し、相互フォールバックを禁止する：**「食事に合うお酒を相談」（`food_pairing`）** は無料枠キー（`SAKE_GEMINI_API_KEY`、`tools` なし）を維持し、Web 検索必須の **「相場目安の再推定」（`reference_price`）** と **「ボトル登録・一括取り込み（写真付き）」（`bottle_registration`）** のみ `SAKE_GEMINI_ENABLE_GROUNDING === "true"` かつ有料 Tier 1 キー（`SAKE_GEMINI_PAID_API_KEY`、無料キーと別プロジェクト・`tools: [{ googleSearch: {} }]` 固定）で許可する（未有効時は `403 action_disabled`、クライアントの `model` / `tools` / `generationConfig` 指定は無視。UI 再接続は PR-2 / PR-3 で順次実施）。ブラウザ側コード（`src/`・`dist/`）・説明修正（URL 指定）・`functions/api/gemini.ts` 以外の Pages Functions・GAS・Service Worker・他社 LLM API・外部 LLM SDK は禁止する。
- 言語：画面の文言は日本語、コードの識別子は英語。

## 2. 完了条件

- 変更の完了条件は、リポジトリの標準検証コマンド `npm run verify` の exit 0（`verify:data` → `verify:types` → `verify:lint` → `verify:test` → `verify:build` → `verify:dist` の 6 ステップ。内訳の正本は [docs/architecture.md](docs/architecture.md)）および [docs/verification-checklist.md](docs/verification-checklist.md) に定める自動 UI・証跡確認の完了とする（UI・視覚証跡ワークフロー導入後は CI の通過および PR 固定コメントの証跡確認を完了条件に含める）。
- 「データ検証（`verify:data` / `verify:dist`）」では、サンプルデータ・スキーマ整合性に加え、リポジトリ内およびビルド成果物 `dist/` への許可された静的アセット・JSON 以外の混入防止、許可リスト（`functions/api/gemini.ts` 単一ファイルのみ。ビルド後 `dist/` は **0 ファイル**）以外の外部 LLM API 直呼び出し・呼び出し元許可リスト 2 区分（`ALLOWED_GEMINI_API_EXECUTE_CALLERS` / `ALLOWED_GEMINI_API_STATUS_CALLERS`）外の参照およびシンボル違反・LLM SDK 禁止、秘密情報（`VITE_GAS_`・`VITE_GEMINI_`・Google API キー形式等）・他アプリ識別子の混入防止、GAS `VALID_CATEGORIES` / `VALID_STATUSES` と型定義の一致、セキュリティヘッダ（`/api/gemini` の `Cache-Control: no-store` を含む）を検査する。
- `@ts-ignore`・`@ts-expect-error`・`@ts-nocheck`・`eslint-disable` や安易な `any` で検証を逃げない。抑制コメント（`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable`）は `verify:data` で検出し（TS 抑制コメントは `verify:lint` でも禁止）、明示的 `any` は `verify:lint`（`@typescript-eslint/no-explicit-any`）でエラーにする。

## 3. テスト方針

- 恒常テストはロジックテスト（Vitest：データ検証・ドメイン関数・ストレージ・同期ハンドラー・Functions JWT 検証・`_headers` 検証）およびブラウザ E2E・視覚証跡テスト（Playwright：主要ユーザーフローとスクリーンショット証跡）の 2 層で構成する。
- 特に次のロジック・フローは恒常テストの対象とする：在庫のまとめ表示のグループ化、一覧の並び順、購入価格と相場目安の分離、取り込み JSON の検証、状態遷移（開封日・飲み切り日などの自動処理と一覧からの除外）、代表写真の扱いと写真と瓶の関連付け、写真の EXIF 除去、クリップボード＆Gemini 往復、同期マージ（LWW・論理削除・空端末保護・冪等性）、低頻度自動同期、Functions の Access JWT 検証およびセキュリティヘッダ配信。
- UI のソース文字列テストは計画・PR の条件にしない（見た目はコード確認・レビュー・PR 固定コメントの Playwright スクリーンショット証跡で担保し、毎回の実機確認は原則不要とする）。
- ドメイン側のプロンプト生成・警告文についても、日本語文面の完全一致アサーションは増やさず、構造・不変条件・エラーコードをテストする（既存文面テストは、文面変更で落ちた箇所から順次構造・不変条件検証へ置き換える）。

## 4. PR とマージ・開発プロセス（ゲート 3 段階）

- 実装はブランチ＋PR を必須とし、`main` への直接 push・force push・hard reset は禁止する。1 PR は `npm run verify` が通る単位で切る。
- マージはマージコミットのみ（squash・rebase 不可）、マージしたブランチは自動削除する。
- マージの判断はユーザーが行い、実装担当エージェントはマージおよび `main` への直接 push を行わない。
- 実機・実環境確認は原則不要とし、[docs/verification-checklist.md](docs/verification-checklist.md) に定める条件付きトリガー（Access / Functions / `_headers` / GAS / Service Worker / 実機画像入力・OS 固有動作の変更時）に該当する場合のみ実施する。
- 計画・設計・レビューの重さは、変更規模に応じた次のゲート 3 段階に沿って運用する：
  - **重（新機能・同期・GAS・バックアップ・認証・データ形式の変更）**：要件確認→設計（完了条件・不変条件・設計条件チェックリストを確定）→ PR 実装→ `npm run verify` exit 0 → 2 者レビュー（§5）→ マージ。
  - **中（単一機能内に閉じ、データ形式・同期・保存先を変えず、直し方が既存決定から一意で、失敗してもデータ損失がない場合だけ）**：独立した長文設計書は必須とせず、簡潔な設計メモまたは PR 本文の設計条件チェックリストで進める。レビューは ChatGPT のレビューを必須とし、再レビューは 1 回まで（＋検証担当の独立検証）で打ち止め可とする。
  - **軽（コードを触らないものだけ：ドキュメント整理・誤字修正等）**：設計書不要。変更意図の明記と `npm run verify` exit 0 をもって進める。
- PR 本文には（軽を除き）「設計条件チェックリスト」を含め、各項目に設計条件・対応箇所・検証方法・意図的に残した未対応／未決事項を明記する。設計条件自体の変更や方針転換が必要な場合は設計へ戻し、実装担当が独断で条件を書き換えない。なお、Dependabot による自動依存更新 PR は「設計条件チェックリスト」記入の対象外とするが、CI 通過・差分確認後の手動マージ（自動マージ禁止）を維持する（詳細は [docs/step4-operations.md](docs/step4-operations.md) §6.8）。

## 5. レビュー

- 原則のレビューは、**重**の PR では 2 者レビュー（ChatGPT 等＋Grok 等、Grok 依頼など外部中継が必要なものはユーザーが実施）、**中**は ChatGPT のレビューを必須とし再レビューは 1 回まで（＋検証担当の独立検証）で打ち止め可、**軽**はセルフレビュー可とする。省略・簡略化した場合は PR または作業記録に理由を残す。
- 依頼文は PR の URL とチェックリスト照合を中心にした簡潔な形とする（レビュアーが差分を読めていない兆候がある場合のみ差分テキストを補う）。
- レビュー指摘は 1 件ずつコードで根拠を確認し、妥当／重複／不要（確認できないものは「未検証」）に仕分け、ユーザーの承認を得てから同じ PR への追加コミットで修正する。
- 再レビューは修正コミットを示し、範囲は前回指摘の解消とデグレ確認に絞る。前提として `npm run verify` の exit 0 を確認する。

## 6. 写真・データとプライバシー

- 本リポジトリは公開（Public）である。酒の実写真や実コレクションデータ、実在の保有本数など個人を特定・推定できる情報、合言葉・トークン・API キー（Gemini API キーを含む）・GAS 実 URL・Spreadsheet/Drive/Script/Deployment ID 等の秘匿情報は一切コミットしない（PR 本文・ログ・ドキュメントにも出さず、`<...>` プレースホルダで表記する）。
- Gemini API キーは **Cloudflare Pages Production Secrets のみ** に保管し、無料枠用 `SAKE_GEMINI_API_KEY`（`food_pairing` 専用）と有料 Tier 1 用 `SAKE_GEMINI_PAID_API_KEY`（`reference_price` / `bottle_registration` 専用、別 Google Cloud プロジェクト）を分離する。Preview 環境には両 Secret および `SAKE_GEMINI_ENABLE_GROUNDING` を設定しない（未設定時は `503` fail-closed）。ブラウザの `localStorage`（残留旧キーは自動削除）・IndexedDB・バックアップ・クラウド同期・環境変数埋め込み（`VITE_GEMINI_*`）・リポジトリには一切含めない。プロキシからの上流 API 呼び出し時は URL クエリパラメータではなく HTTP ヘッダー `x-goog-api-key` で送信する。
- 写真は非公開の Google Drive フォルダ＋端末内 IndexedDB に保存する。Cloudflare Access（画面側境界）と GAS 合言葉認証（データ側境界）は独立した境界として混同せず、Access の許可アドレス等もリポジトリに記載しない。
- 実データを使ったローカル検証は `.gitignore` 対象のルート直下 `local-data/` のみに置き、`npm run verify`（`scripts/verify-data.ts`）で Git 未追跡および `dist/` 等への混入防止を検査する。画面キャプチャ・自動証跡・サンプルデータは生成画像・ダミーデータのみを使い、PR 固定コメントへの自動添付は実行ジョブ（読み取り専用）とコメント投稿ジョブの分離および許可リスト方式の無害化を必須とする。
- 写真の扱い（長辺リサイズ・圧縮・EXIF 除去、端末内保存容量、一覧での効率的な写真読み込み、削除時に不要データが残らないこと）は変更時の必須確認事項とする。
- ローカルデータおよび同期データはスキーマのバージョンを持たせ、データ構造の変更時は後方互換性と移行で既存データを壊さない。
- Gemini に写真を送る際は、背景の写り込みに注意する旨を登録の流れの中で示す。

## 7. 役割分担と境界

- 特定のモデル名・人格名に固定せず、以下の役割分担で進める：
  - **設計**：目的・完了条件・不変条件・設計条件チェックリストを定める。
  - **実装**：設計条件に沿ってブランチ上で実装し、`npm run verify` exit 0 を確認して PR を作成する。
  - **レビュー**：設計条件チェックリストと差分の照合、妥当性検証を行う。
  - **検証・仲介・マージ実行**：`npm run verify` の独立実行、レビュー指摘のコード検証・仕分け、ユーザー承認後のマージ実行を担う。
  - **最終判断・マージ承認**：ユーザー。
- 先行アプリ（Smart Closet）のリポジトリ・公開先・同期先には一切触れない。

## 8. 作業開始前・PR 作成前の確認

- 作業の開始時と PR 作成前に、作業ディレクトリ・Git のリモート URL・ブランチが `sake-collection` のものであることを確認する。

## 9. 運用・保守手順および記録の置き場所

- デプロイ手順・プレビュー環境での本番 GAS 共有に関する安全ルール・条件付き実環境確認手順の正本は [docs/step4-operations.md](docs/step4-operations.md) とし、日常 PR の実機確認不要化チェックリストおよび条件付き実機確認トリガーの正本は [docs/verification-checklist.md](docs/verification-checklist.md) とする。
- GAS の再デプロイ手順（`clasp` 運用・`gas/appsscript.json` 確認・疎通確認・復旧手順）および合言葉変更・漏洩時の緊急対応手順も [docs/step4-operations.md](docs/step4-operations.md) に従う。
- 実データ検証用ディレクトリはルート直下 `local-data/` に限定し、`verify:data` で機械検査する。
- 本番・プレビュー環境で発生した障害・インシデントおよび設計・運用上の重要な判断の記録先は [docs/decisions-and-incidents.md](docs/decisions-and-incidents.md) とする（§6 の秘匿情報・実データ非記載ルールを厳守する）。

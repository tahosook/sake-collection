# sake-collection 公開・運用手順書

作成日: 2026-11-10
対象: ステップ4（クラウド同期と本人限定公開）
正本設計書: [docs/architecture.md](architecture.md)（自動同期の詳細設計は [docs/archive/auto-sync-design.md](archive/auto-sync-design.md)、導入時の経緯は [docs/archive/step3-4-design.md](archive/step3-4-design.md) を参照）

本書は、sake-collection のクラウド同期バックエンド（Google Drive / Sheets / GAS）およびホスティング・アクセス制御（Cloudflare Pages + Access）の初期構築、公開設定、受入確認、完全分離検証、および日常の運用・保守手順を定める正本手順書です。

> [!CAUTION]
> **秘匿情報・個人情報の取り扱いに関する厳守事項**
> 本リポジトリは公開（Public）です。本書内の手順を実行する際、個人のメールアドレス、Google リソースの実 ID、実際の合言葉（Passphrase）、GAS デプロイ URL の実値をコミットしたり、PR 本文・Issue・ログに出力したりすることは絶対に避けてください。本書中ではすべて `<...>` 形式のプレースホルダで表記しています。

---

## 目次

1. [全体アーキテクチャとセキュリティ境界](#1-全体アーキテクチャとセキュリティ境界)
2. [Google 側バックエンドリソースの構築手順](#2-google-側バックエンドリソースの構築手順)
   - [2.1 Google Drive フォルダの作成](#21-google-drive-フォルダの作成)
   - [2.2 Google スプレッドシートの作成](#22-google-スプレッドシートの作成)
   - [2.3 Google Apps Script (GAS) の作成と設定](#23-google-apps-script-gas-の作成と設定)
   - [2.4 GAS Web アプリのデプロイ](#24-gas-web-アプリのデプロイ)
3. [Cloudflare Pages + Access の公開手順](#3-cloudflare-pages--access-の公開手順)
   - [3.1 Cloudflare Pages プロジェクトの作成](#31-cloudflare-pages-プロジェクトの作成)
   - [3.2 Cloudflare Access（Zero Trust）の設定](#32-cloudflare-accesszero-trustの設定)
   - [3.3 Pages Secret 環境変数の登録](#33-pages-secret-環境変数の登録)
   - [3.4 Access 保護と設定自動取得の疎通確認](#34-access-保護と設定自動取得の疎通確認)
   - [3.5 セキュリティヘッダ（public/_headers）の配信確認](#35-セキュリティヘッダpublic_headersの配信確認)
4. [先行アプリとの完全分離チェックリスト（6項目）](#4-先行アプリとの完全分離チェックリスト6項目)
5. [ステップ4 受入確認手順（設計書 §7）](#5-ステップ4-受入確認手順設計書-7)
6. [日常運用・保守ガイド](#6-日常運用保守ガイド)
   - [6.1 同期の基本操作](#61-同期の基本操作)
   - [6.2 バックアップとリストア](#62-バックアップとリストア)
   - [6.3 合言葉（パスフレーズ）の変更手順](#63-合言葉パスフレーズの変更手順)
   - [6.4 GAS コードの更新手順（clasp による再デプロイ）](#64-gas-コードの更新手順clasp-による再デプロイ)
   - [6.5 合言葉漏洩時の緊急対応・データ復旧手順](#65-合言葉漏洩時の緊急対応データ復旧手順)
   - [6.6 トラブルシューティング（FAQ）](#66-トラブルシューティングfaq)
   - [6.7 プレビュー環境の本番 GAS 共有ルールと実機確認の運用基準](#67-プレビュー環境の本番-gas-共有ルールと実機確認の運用基準)
   - [6.8 依存関係の自動更新（Dependabot）と GitHub セキュリティ設定](#68-依存関係の自動更新dependabotと-github-セキュリティ設定)

---

## 1. 全体アーキテクチャとセキュリティ境界

sake-collection は、端末内 IndexedDB を正本とする**ローカルファースト PWA** です。複数端末間のデータ同期と写真のバックアップのために、Google Workspace（Sheets / Drive / GAS）と Cloudflare（Pages / Access / Functions）を組み合わせたゼロトラスト構成を採用しています。

```mermaid
flowchart TD
    subgraph Client["クライアント端末（PC / スマホ PWA）"]
        IDB[("端末内 IndexedDB\n(正本データ + 写真)")]
        UI["sake-collection UI\n(手動同期 / 自動同期 / 復元)"]
        SyncClient["Sync Orchestrator\n(4フェーズ同期)"]
        UI --> SyncClient
        SyncClient <--> IDB
    end

    subgraph CF["Cloudflare (本人限定公開境界)"]
        Pages["Cloudflare Pages\n(静的ホスティング: HTML/JS/CSS)"]
        Access["Cloudflare Access\n(メールログインコード認証・本人のみ許可)"]
        Func["Pages Functions\nGET /api/sync-config"]
        Access --> Pages
        Access --> Func
    end

    subgraph Google["Google Cloud (個人保管領域)"]
        GAS["Google Apps Script\n(sake-collection-sync)"]
        Sheet[("Google Sheets\n(sake-collection-db)")]
        Drive[("Google Drive フォルダ\n(sake-collection-photos)")]
        GAS <--> Sheet
        GAS <--> Drive
    end

    Client -- "① アクセス (メールログインコード認証)" --> Access
    SyncClient -- "② 接続設定自動取得\n(JWT 検証済 fail-closed)" --> Func
    SyncClient -- "③ 同期・画像送受信\n(合言葉 fail-closed POST)" --> GAS
```

### 主要なセキュリティ原則
1. **GitHub 公開リポジトリへの平文非保持**:
   - GAS URL や合言葉などの秘密情報は、ソースコード・ビルド成果物（`dist/`）に一切含めません（`VITE_*` 環境変数の使用禁止）。
2. **多層防御（2つの独立した境界）**:
   - **画面側境界（Cloudflare Access）**: ユーザー本人のメールアドレス宛に送信されるワンタイムログインコード（PIN）による認証。未認証アクセスは Pages Functions も含めて `403 Forbidden` / ログインリダイレクト。
   - **データ側境界（GAS Web アプリ）**: Access を万一バイパスされた場合でも、共有シークレット（`SYNC_PASSPHRASE`）による定数時間比較の fail-closed 認証で保護。
3. **写真の完全非公開保護**:
   - 写真が保存される Google Drive フォルダは「リンクを知っている全員」を禁止（制限付き）とし、GAS 経由でのみ中継・取得されます。

---

## 2. Google 側バックエンドリソースの構築手順

Google アカウントにログインした状態で、以下の手順を順番に実施します。

### 2.1 Google Drive フォルダの作成
酒の写真（リサイズ済み画像）を非公開で保管する専用フォルダを作成します。

1. Google Drive（`https://drive.google.com/`）を開きます。
2. 左上の「＋ 新規」>「新しいフォルダ」をクリックします。
3. フォルダ名に **`sake-collection-photos`** と入力して作成します。
4. 作成したフォルダを右クリックし、「共有」>「共有」を開きます。
5. **一般的なアクセス** が **「制限付き」**（自分のみアクセス可能）になっていることを確認します（「リンクを知っている全員」には絶対にしないでください）。
6. ブラウザのアドレスバーの URL から、フォルダ ID をコピーして安全に控えます。
   - URL 例: `https://drive.google.com/drive/folders/<DRIVE_FOLDER_ID>`

### 2.2 Google スプレッドシートの作成
コレクションのメタデータ（ボトル情報・写真メタ情報・同期メタ情報）を保管する専用スプレッドシートを作成します。

1. Google スプレッドシート（`https://sheets.google.com/`）を開きます。
2. 「空白のスプレッドシート」を作成します。
3. タイトルに **`sake-collection-db`** と入力します。
4. アドレスバーの URL から、スプレッドシート ID をコピーして安全に控えます。
   - URL 例: `https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID>/edit`
5. ※シート（`Bottles`, `Photos`, `SyncMeta`）の作成やヘッダーの設定は、初回同期時に GAS が自動作成するため手動での作成は不要です。

### 2.3 Google Apps Script (GAS) の作成と設定
同期 API を処理する Web アプリケーションプロジェクトを作成します。

1. Google Apps Script（`https://script.google.com/`）を開きます。
2. 左上の「新しいプロジェクト」をクリックします。
3. プロジェクト名を **`sake-collection-sync`** に変更します。
4. **マニフェストファイル（`appsscript.json`）の反映**:
   - 左メニューの「プロジェクトの設定」（歯車アイコン）をクリックします。
   - 「「appsscript.json」マニフェスト ファイルをエディタで表示する」にチェックを入れます。
   - 左メニューの「エディタ」（＜＞アイコン）に戻り、`appsscript.json` を開きます。
   - リポジトリ内の `gas/appsscript.json` の内容をコピーして貼り付け、保存します。
5. **コードファイル（`Code.gs`）の反映**:
   - `コード.gs`（または `Code.gs`）を開きます。
   - リポジトリ内の `gas/Code.gs` の内容をすべてコピーして貼り付け、保存します。
6. **スクリプトプロパティの設定**:
   - 左メニューの「プロジェクトの設定」（歯車アイコン）をクリックします。
   - 画面下部の「スクリプト プロパティ」セクションで「スクリプト プロパティを追加」をクリックし、以下の **3つ** のプロパティを登録します。

| プロパティ名 | 値 | 説明 |
| :--- | :--- | :--- |
| `SYNC_PASSPHRASE` | `<強力なランダム合言葉>` | 32文字以上のランダム文字列（例: `openssl rand -hex 24` で生成） |
| `SPREADSHEET_ID` | `<SPREADSHEET_ID>` | 手順 2.2 で控えたスプレッドシート ID |
| `DRIVE_FOLDER_ID` | `<DRIVE_FOLDER_ID>` | 手順 2.1 で控えた Google Drive フォルダ ID |

### 2.4 GAS Web アプリのデプロイ
1. エディタ右上の「デプロイ」>「新しいデプロイ」をクリックします。
2. 種類の選択（歯車アイコン）で **「ウェブアプリ」** を選択します。
3. 設定項目を以下のように入力します：
   - **説明**: `sake-collection sync backend v1`
   - **次のユーザーとして実行**: **「自分」**（あなたの Google アカウント）
   - **アクセスできるユーザー**: **「全員」**（Anyone）
     - ※アクセス制御は GAS 側のコード内で `SYNC_PASSPHRASE` による fail-closed 認証（定数時間比較）で行われます。
4. 「デプロイ」をクリックします。
5. 初回デプロイ時は「アクセスを承認」画面が表示されるため、自分のアカウントを選択し、警告画面が出た場合は「詳細」>「sake-collection-sync（安全ではないページ）に移動」をクリックして権限を承認します。
6. デプロイ完了画面に表示される **ウェブアプリ URL** をコピーして安全に控えます。
   - URL 形式: `https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec`

---

## 3. Cloudflare Pages + Access の公開手順

Cloudflare ダッシュボードにログインし、本番およびプレビュー環境のホスティングとアクセス制御を構築します。

### 3.1 Cloudflare Pages プロジェクトの作成
1. Cloudflare ダッシュボード > **Workers & Pages** > **Create application** > **Pages** タブ > **Connect to Git** をクリックします。
2. GitHub アカウントを連携し、リポジトリ **`tahosook/sake-collection`** を選択します。
3. ビルド構成を以下のように設定します：
   - **Project name**: `sake-collection`
   - **Production branch**: `main`
   - **Framework preset**: `None`（または `Vite`）
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. ※環境変数（Secrets）はこの段階では登録せず、まずは「Save and Deploy」をクリックして初回のビルド・デプロイを走らせます。
5. デプロイ完了後、割り当てられたドメイン（`https://sake-collection-cs2.pages.dev`）を確認します。

### 3.2 Cloudflare Access（Zero Trust）の設定
本番環境（`sake-collection-cs2.pages.dev`）およびすべてのプレビュー環境（`*.sake-collection-cs2.pages.dev`）を、Cloudflare Access による本人限定アクセスで保護します。実際の構成として、**本番用（手動作成）とプレビュー用（Pages 自動生成）の2件の Access Application** を設定・運用します。

1. **本番用 Access Application の手動作成（apex ドメイン用）**:
   - Zero Trust ダッシュボード > **Access** > **Applications** を開きます。
   - **「Add an application」** > **「Self-hosted」** を選択します。
   - **Application configuration**:
     - **Application name**: `sake-collection-production`（任意の識別名）
     - **Application domain**: `sake-collection-cs2.pages.dev`
   - **Policies**:
     - **Policy name**: `Allow Owner Only`
     - **Action**: `Allow`
     - **Configure rules**:
       - **Selector**: `Emails`
       - **Value**: `<本人のメールアドレス>`（リポジトリには実アドレスを記載せず Cloudflare 側で設定）
   - 保存してアプリケーションを作成します。

2. **プレビュー用 Access Application の生成（Pages 設定）**:
   - Cloudflare ダッシュボード > **Workers & Pages** > **`sake-collection`** を開きます。
   - **Settings** > **General** を開き、画面下部の **Access policy** セクションまでスクロールします。
   - **「Enable access policy」**（プレビューデプロイへのアクセス制御）をクリックして有効化します。
   - ※これにより、Zero Trust 側にプレビュー用の Access Application（Application domain: `*.sake-collection-cs2.pages.dev`）が自動生成されます。
   - Zero Trust > **Access** > **Applications** を開き、自動生成されたプレビュー用 Application の Policies にて、本番用と同様に本人メールアドレス限定の Allow ポリシー（Selector: `Emails`、Value: `<本人のメールアドレス>`）が適用されていることを確認します。

3. **認証（ログイン）方式の実態（メール宛ログインコード送信方式）**:
   - Cloudflare Access の認証画面は、メールアドレスを入力するとワンタイムログインコード（PIN）がメール送信され、そのコードを入力して認証する方式（One-time PIN）となります（Google ログインボタンは表示されません）。

4. **Audience Tag (AUD) の取得（環境ごとに別値）**:
   - AUD は Application ごとに別々の値となります。本番用 Application（apex）の AUD と、プレビュー用 Application の AUD の両方を控えます。
   - Zero Trust > **Access** > **Applications** から、本番用 Application（`sake-collection-cs2.pages.dev`）およびプレビュー用 Application（`*.sake-collection-cs2.pages.dev`）それぞれの **Overview** 画面を開き、表示されている Audience Tag（AUD）文字列をコピーして安全に控えます。

5. **チームドメイン（Team Domain）の確認**:
   - Zero Trust > Settings > Custom Pages または Overview から、自組織のチームドメインを確認して控えます。
   - 例: `<your-team-name>.cloudflareaccess.com`

### 3.3 Pages Secret 環境変数の登録
Pages Functions（`/api/sync-config`）が Access JWT の完全検証を行い、GAS URL と合言葉を安全にクライアントへ返すための環境変数を設定します。
実装（`functions/api/sync-config.ts`）は環境ごとに単一の AUD を検証する仕様となっているため、`SAKE_ACCESS_AUD` は環境ごとにその環境に対応する Application の AUD を登録します（Production 環境には本番用 Application の AUD、Preview 環境にはプレビュー用 Application の AUD）。

1. Cloudflare ダッシュボード > **Workers & Pages** > **`sake-collection`** を開きます。
2. **Settings** > **Environment variables** を開きます。
3. 以下の環境変数を **Encrypt（Secret）** として登録します。

| 変数名 | タイプ | 設定する値 | 対象環境 |
| :--- | :---: | :--- | :--- |
| `SAKE_GAS_URL` | Secret | 手順 2.4 で控えた GAS ウェブアプリ URL (`https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec`) | **Production と Preview の両方** |
| `SAKE_GAS_PASSPHRASE` | Secret | 手順 2.3 で設定した `SYNC_PASSPHRASE` と同一の文字列 | **Production と Preview の両方** |
| `SAKE_ACCESS_TEAM_DOMAIN` | Secret | 手順 3.2 で確認したチームドメイン (`<your-team-name>.cloudflareaccess.com`) | **Production と Preview の両方** |
| `SAKE_ACCESS_AUD` | Secret | 手順 3.2 で控えた本番用 Application（apex 用）の AUD | **Production 環境のみ** |
| `SAKE_ACCESS_AUD` | Secret | 手順 3.2 で控えたプレビュー用 Application（`*.sake-collection-cs2.pages.dev` 用）の AUD | **Preview 環境のみ** |

※Cloudflare Pages の Environment variables 画面では、変数ごとに「Production」と「Preview」で個別の値を登録できます。`SAKE_GAS_URL`, `SAKE_GAS_PASSPHRASE`, `SAKE_ACCESS_TEAM_DOMAIN` の3点は両環境共通の値を設定し、`SAKE_ACCESS_AUD` のみそれぞれの環境に対応する AUD を登録してください。
※ **重要**: Preview 環境は Production と同一の本番 GAS（`SAKE_GAS_URL`）を共有しています。誤書き込みや自動同期による本番データ汚染を防ぐため、通常の確認で Preview URL は開かず、[§6.7 プレビュー環境の本番 GAS 共有ルールと実機確認の運用基準](#67-プレビュー環境の本番-gas-共有ルールと実機確認の運用基準) を必ず遵守してください。

4. 設定保存後、最新のデプロイメントに対して **「Retry deployment」**（再デプロイ）を実行し、環境変数を反映させます。

### 3.4 Access 保護と設定自動取得の疎通確認
本番 URL とハッシュ付き個別 Preview URL の両方で、未認証アクセスが確実に遮断され、本人のみアクセスできることを確認します。

1. **未認証アクセスの遮断確認（本番 URL およびハッシュ付き Preview URL）**:
   - Cloudflare Pages の **Deployments** 一覧から、直近のプレビューデプロイの個別ハッシュ付き URL（例: `https://<deployment-hash>.sake-collection-cs2.pages.dev`）をコピーします。
   - ブラウザのシークレットウィンドウを開き、以下の2つの URL に順にアクセスします：
     - 本番 URL: `https://sake-collection-cs2.pages.dev`
     - ハッシュ付き Preview URL: `https://<deployment-hash>.sake-collection-cs2.pages.dev`
   - 両方の URL で、ページ本体が表示されることなく即座に Cloudflare Access の認証画面（メールアドレス入力画面）へリダイレクトされることを確認します。
   - 許可されていない別のアドレスを入力してログインコード送信を試みてもコードが届かない、またはコード認証でアクセスが拒否（403 Forbidden または Access Denied）されることを確認します。
2. **本人ログインと自動設定取得の確認**:
   - 本人のメールアドレスを入力して受信したワンタイムログインコードを入力し、sake-collection のメイン画面が表示されることを確認します（本番 URL および Preview URL の両方）。
   - 画面下部「データ管理」タブを開き、最上部の同期カードのバッジが **「接続可能」**（緑色）になっていることを確認します。
   - 「⚙️ 同期設定・バックアップ・初期化を開く」を展開し、同期接続設定のステータスが **「自動取得済」** になっていることを確認します。
   - 「接続テスト (ping)」ボタンをクリックし、**「接続成功！（サーバー上: ボトル X本、写真 Y枚）」** と表示されることを確認します。

> **実地確認実績（2026-11-11）**:
> 本構成（本番手動 Self-hosted＋プレビュー Pages 自動生成、環境別 AUD、メール宛ワンタイムログインコード認証）にて、実データを用いた新規登録 →「今すぐ同期」→ 空のブラウザ（スマートフォン）からの復元までの一連のフローが正常に完了することを確認済みです。

### 3.5 セキュリティヘッダ（`public/_headers`）の配信確認
`public/_headers` または `functions/`・Pages 設定を変更した場合のみ、実配信 URL に対してエッジから期待するセキュリティ／キャッシュヘッダが配信されていることを確認します（`vite preview` は `_headers` を解釈しないため、ローカル・CI の自動検査に加えて変更時のみ実環境で確認します）。

1. Cloudflare Access 認証済みブラウザの DevTools > Network タブで、以下を確認します：
   - トップページ（`/` または `/index.html`）および静的アセットの応答ヘッダに以下が含まれること：
     - `X-Content-Type-Options: nosniff`
     - `X-Frame-Options: DENY`
     - `Referrer-Policy: strict-origin-when-cross-origin`
     - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
   - `/index.html`・`/`・`/sw.js`・`/manifest.webmanifest` が `Cache-Control: no-cache` であること。
   - `/api/sync-config` が `Cache-Control: no-store` であること。
2. 未認証アクセス（`curl -I https://sake-collection-cs2.pages.dev/api/sync-config` 等）で、設定値 JSON が返らず Access 認証リダイレクトまたは拒否応答になることをあわせて確認します。

---

## 4. 先行アプリとの完全分離チェックリスト（6項目）

本プロジェクトは先行する Smart Closet のアーキテクチャを踏襲していますが、データ・認証・クラウドインフラは完全に独立しています。運用開始前に、以下の6項目がすべて独立していることを目視・設定値で確認します。

| # | 検査項目 | 確認内容 | 判定 |
| :-: | :--- | :--- | :-: |
| 1 | **Git リポジトリ** | GitHub 上のリポジトリが `tahosook/sake-collection` であり、コミット履歴・ブランチが完全に分離していること。 | [ ] 独立確認 |
| 2 | **Google Drive フォルダ** | フォルダ名が `sake-collection-photos` であり、固有のフォルダ ID を持ち、共有設定が「制限付き」であること。他アプリのフォルダと一切混同していないこと。 | [ ] 独立確認 |
| 3 | **Google スプレッドシート** | ファイル名が `sake-collection-db` であり、固有のシート ID を持つこと。他アプリのシートと共有していないこと。 | [ ] 独立確認 |
| 4 | **GAS プロジェクト** | プロジェクト名が `sake-collection-sync` であり、固有のデプロイ URL を持つこと。スクリプトプロパティの合言葉・各リソース ID が専用のものであること。 | [ ] 独立確認 |
| 5 | **Cloudflare Pages** | プロジェクト名が `sake-collection` であり、`sake-collection-cs2.pages.dev` で稼働していること。環境変数が `SAKE_*` プレフィックスで管理されていること。 | [ ] 独立確認 |
| 6 | **Cloudflare Access** | `sake-collection-cs2.pages.dev` 用の手動作成 Application と `*.sake-collection-cs2.pages.dev` 用の Pages 生成 Application の2件であり、対象ドメインが本番および個別プレビュー URL に限定され、他アプリと分離した固有の AUD（本番・プレビューそれぞれ別値）を持っていること。 | [ ] 独立確認 |

---

## 5. ステップ4 受入確認手順（設計書 §7）

すべてのリソースが構築された後、設計書 §7 に定める以下の受入シナリオを実施します。

### シナリオ 1: 本人限定アクセスの確認（本番 URL およびハッシュ付き Preview URL）
1. Cloudflare Pages のデプロイ一覧から、ハッシュ付きの個別 Preview URL（`https://<deployment-hash>.sake-collection-cs2.pages.dev`）を取得します。
2. シークレットウィンドウを開き、本番 URL（`https://sake-collection-cs2.pages.dev`）およびハッシュ付き Preview URL の両方に未認証でアクセスします。
3. いずれの URL でもコンテンツが表示されず、即座に Cloudflare Access の認証画面（メールアドレス入力画面）へリダイレクトされることを確認します。
4. 許可リストに含まれない別のアカウント・アドレスでログインを試みてもアクセスが拒否されることを確認します。
5. 本人のメールアドレス宛に届いたワンタイムログインコードで認証し、本番・Preview の両方で正常にアプリが表示されることを確認します。

### シナリオ 2: 飲んだ記録での「また買いたい」絞り込み確認
1. アプリ上で「飲んだ記録」タブを開きます。
2. 検索バーの下にある「また買いたいのみ」（SVG ハート付きチップ）をタップして ON にします。
3. `wantToBuyAgain: true` のボトルのみが表示され、種類フィルタやテキスト検索と掛け合わせても正しく動作することを確認します。
4. ボトル詳細モーダルの状態変更パネルを開き、日付の手修正や空欄化（クリア）が正常に保存できることを確認します。

### シナリオ 3: 初回同期（PC 端末からクラウドへ）
1. PC ブラウザ（ログイン済み）で酒のデータを新規登録します（カメラまたはファイルから写真を1枚以上添付）。
2. 「データ管理」タブの「今すぐ同期」ボタンをクリックします。
3. 進捗バーが進み、「ボトル情報を同期中...」→「写真を送信中 (1/1)...」→「データを確定中...」を経て「同期が完了しました」と表示されることを確認します。
4. Google スプレッドシート（`sake-collection-db`）を開き、`Bottles`, `Photos`, `SyncMeta` シートが作成され、登録したボトルと写真のメタデータが記録されていることを確認します。
5. Google Drive（`sake-collection-photos`）を開き、アップロードされた画像ファイルが作成されていることを確認します。

### シナリオ 4: 新規空端末からのワンタップ完全復元（スマホ受入確認）
1. スマートフォン（iPhone / Android）のブラウザで `https://sake-collection-cs2.pages.dev` を開きます。
2. Cloudflare Access の認証画面が表示されるので、本人のメールアドレス宛に届いたワンタイムログインコードでログインします。
3. データ0件の状態で開くと、トップ画面最上部に **「クラウドからデータを復元（今すぐ同期）」** の目立つ案内バナーが表示されていることを確認します。
4. バナー内のボタンをタップします。
5. 同期オーケストレーターが自動的に設定を取得し、Google 側からボトルデータと写真を一括ダウンロードして IndexedDB に復元することを確認します。
6. 復元完了後、PC 側で登録したお酒の一覧・写真がスマートフォン上でも鮮明に表示されることを確認します。

### シナリオ 5: 写真差し替え・削除時の双方向整合と Drive ゴミ箱移動
1. PC 端末で登録済みボトルの詳細を開き、「編集」から添付写真を削除（または別写真に差し替え）して保存します。
2. 「今すぐ同期」を実行します。
3. Google Drive のゴミ箱を確認し、外された古い写真ファイルが Drive のゴミ箱（`setTrashed(true)`）に移動していることを確認します。
4. 「データ管理」>「バックアップを書き出す（JSON）」を実行し、出力された JSON 内でボトルの `photoIds` と写真リストが完全に双方向一致している（未参照のゴミ写真が残っていない）ことを確認します。

### シナリオ 6: PWA（ホーム画面追加・オフライン起動・同期非汚染）の受入確認（`docs/archive/pwa-design.md` §6.2）
1. **Cloudflare Access ログインと Service Worker 登録の確認**:
   - スマートフォン（iOS Safari / Android Chrome）で `https://sake-collection-cs2.pages.dev` を開きます。
   - Access セッション切れ時は通常どおりメール宛ワンタイムログインコード認証画面が表示され、認証後にアプリが開くこと（認証ループや白画面にならないこと）を確認します。
2. **ホーム画面への追加と Standalone 起動の確認**:
   - iOS Safari の「共有」＞「ホーム画面に追加」、または Android Chrome の「ホーム画面に追加（アプリをインストール）」を実行します。
   - ホーム画面に `sake-collection` のアイコン（ボトル＆猪口モチーフ）が追加され、タップするとブラウザのアドレスバーがない `standalone` 画面で起動することを確認します。
3. **オフライン起動と手元データの閲覧・操作・同期エラー表示の確認**:
   - スマートフォンを**機内モード（オフライン）**に切り替えます。
   - アプリを一度完全に終了（タスクキル）し、ホーム画面のアイコンから再度起動します。
   - オフライン状態でも即座にアプリ画面が立ち上がり、「いま家にある酒」の一覧・写真・詳細・「飲んだ記録」・検索・絞り込みがすべて通常どおり閲覧・操作できることを確認します。
   - オフラインのまま「データ管理」タブの「今すぐ同期」をタップした際、画面がクラッシュせず、既存のエラーバナーに「オフラインまたは通信エラーのため同期できません。通信環境の良い場所で再度お試しください。（手元のデータは端末内に保存されています）」と日本語で表示されることを確認します。
4. **オンライン復帰後の通常同期と Cache Storage 非汚染の確認**:
   - 機内モードを解除（オンライン復帰）し、「今すぐ同期」をタップして通常どおり同期が完了することを確認します。
   - PC ブラウザの DevTools > Application > Cache Storage を確認し、キャッシュされているのが静的アセット（HTML / JS / CSS / アイコン / Manifest）のみであり、`/api/sync-config` のレスポンス（合言葉）や GAS の通信データが一切含まれていないことを確認します。

---

## 6. 日常運用・保守ガイド

### 6.1 同期の基本操作
- **低頻度自動同期（日常の意識しない同期）**:
  - 接続設定（`syncConfig`）が保存済みで、オンラインかつサンプルデータ未読み込みの端末では、以下のタイミングで UI をブロックせずに自動同期が動作します（`src/hooks/useAutoSync.ts` / `src/services/autoSyncService.ts`）：
    - **起動時・フォアグラウンド復帰時（`visibilitychange` → `visible`）**：前回同期（`meta.lastSyncAt`）から **1 時間以上**経過している場合に同期を実行します（未送信変更ありは Push、なしは Pull）。
    - **バックグラウンド移行時（`visibilitychange` → `hidden`）**：端末内に未送信変更（`meta.syncDirty` 等）がある場合のみ 1 時間待機せず Push を実行します。
    - 同期失敗時はエラーダイアログ等で操作を邪魔せず、`syncDirty` を保持したまま **5 分間の失敗クールダウン**後に再試行可能になります。
- **手動同期・即時確認**:
  - 自動同期が動作している間も、データ管理タブの **「今すぐ同期」** ボタン・進捗表示・最終同期日時の表示はすべて利用でき、同じ排他制御（`isSyncInProgress`）で二重実行を防ぎます。変更を即座に他端末へ反映したい場合や同期結果・エラー詳細を確認したい場合は「今すぐ同期」をタップしてください。
- **オフラインでの利用**:
  - sake-collection は PWA のため、通信圏外（居酒屋・酒蔵・電波の届かない酒屋など）でも通常通り写真撮影・登録・記録閲覧が可能です。
  - オフライン中の変更は IndexedDB に `syncDirty` として保存され、オンライン復帰後にアプリを起動／再表示（前回同期から 1 時間以上経過時）またはバックグラウンドへ移行した際の自動同期、あるいは「今すぐ同期」によってクラウドへ反映されます。

### 6.2 バックアップとリストア
クラウド同期に加えて、月1回程度または大量登録後にローカル JSON バックアップを書き出しておくことを推奨します。

1. 「データ管理」タブを開き、「⚙️ 同期設定・バックアップ・初期化を開く」を展開します。
2. 「データバックアップ (JSON)」カードの **「バックアップを書き出す（JSON）」** をタップします。
   - カーソル逐次走査とチャンク `Blob` 化により省メモリで処理され、書き出し確定前に欠損写真参照の自動修復および全件の自己検証が実行されます（不正レコードがあり検証に失敗した場合はファイル出力されずエラーが表示されます）。
3. `sake-collection-backup-YYYYMMDD.json` がダウンロードされます（写真の画像データもすべて含まれます）。
4. 復元時は、同カードの **「バックアップを読み込む（復元）」** からファイルを選択します。
   - ファイル選択直後はスキーマと参照整合性の検証のみが行われ、端末内データは変更されません。検証に成功すると、ファイル名・作成日時・バックアップ件数・現在の端末件数・注意事項を表示する確認画面が開きます。
   - 確認画面で「この内容で復元する」を押したときのみ復元が実行されます（「キャンセル」で中止すれば既存データは一切変更されません）。

#### バックアップ復元後の同期に関する仕様・制約
- **復元内容のクラウド反映（巻き戻り防止）**: 復元したボトルと写真は最新の更新日時で保存され（次回同期時にはサーバー時刻とのクロックスキュー補正も自動実施）、復元前にその端末内に存在していたバックアップ外のボトルは削除記録となります。そのため、復元後に「今すぐ同期」を実行すると復元内容がクラウド側へ反映され、クラウドの古い版や削除記録に巻き戻ることはありません。
- **他端末での追加分との合流**: サーバー側へ無条件全置換フラグは設けていないため、復元前にこの端末内に存在しなかったクラウド側の別ボトルがある場合は、次回同期の和集合マージによって合流します。
- **大量削除ガードとの兼ね合い**: GAS 側には合言葉漏洩時の全データ消去や分割削除を防ぐため、単発要求および直近 24 時間のスライディングウィンドウ累積で、既存有効ボトルの過半数かつ 5 本以上（または 3 本以上からの全件 0 本化）、24 時間あたり累積 20 本を超えるボトル削除、あるいは 24 時間あたり累積 20 件を超える Drive ゴミ箱移動をブロックする安全装置（`MASS_DELETE_BLOCKED`）があります。非常に古いバックアップの復元によって大量の削除記録が生じる場合は安全装置により同期が停止するため、本人の正規操作であることを確認したうえで Q6 の一時許可手順（`MASS_DELETE_OVERRIDE`）で 1 回限り解除するか、段階的に整理して対処してください。

### 6.3 合言葉（パスフレーズ）の変更手順
合言葉を更新する場合は、以下の順序で変更します。

1. 新しい合言葉（32文字以上のランダム文字列）を用意します。
2. **GAS 側の更新**:
   - GAS エディタ > プロジェクトの設定 > スクリプト プロパティ > `SYNC_PASSPHRASE` を新しい合言葉に編集して保存します。
3. **Cloudflare Pages 側の更新**:
   - Cloudflare Pages > `sake-collection` > Settings > Environment variables > Production および Preview の `SAKE_GAS_PASSPHRASE` を新しい合言葉に更新して保存します。
   - 最新のデプロイを再デプロイ（Retry deployment）します。
4. **端末側の反映**:
   - 「自動取得済（`source: 'auto'`）」の端末では、次回同期（手動の「今すぐ同期」および自動同期のいずれも `executeFullSync()` 経由）で旧合言葉での `UNAUTHORIZED` エラーを検知すると、自動的に Cloudflare Pages Functions（`/api/sync-config`）から新しい合言葉を **1回だけ再取得** して同期を再試行します。
   - 手動で即時反映したい場合は、「⚙️ 同期設定・バックアップ・初期化を開く」＞「同期接続設定」内の **「サーバーから再取得」** ボタンをタップしてください。
   - ※ローカル開発環境（`localhost`）等で手動入力（`source: 'manual'`）している端末は、「同期接続設定」の手動入力欄から合言葉を更新して **「設定を保存」** を押してください。

### 6.4 GAS コードの更新手順（clasp による再デプロイ）
`gas/Code.gs` や `gas/appsscript.json` を変更した際は、clasp（Google Apps Script CLI）を使用してプロジェクトへの反映と版更新を行います。
※ `gas/appsscript.json` の `webapp` 設定（`executeAs`: 自分 / `access`: 全員）はマニフェスト側の宣言として保持します。ただし、デプロイ側の設定（実行アカウント・アクセス権限）は別管理であり、`clasp deploy` による版更新で引き継がれる保証はありません。そのため、デプロイ後の疎通確認による検証と、不一致時の GUI での設定確認・復旧手順を運用上の歯止めとします。

#### 1. 初回セットアップ（端末ごと・初回のみ）
1. Google アカウントで clasp にログインします（未ログイン時）:
   ```bash
   npx clasp login
   ```
2. `.clasp.json.sample` をコピーして `.clasp.json` を作成します:
   ```bash
   cp .clasp.json.sample .clasp.json
   ```
3. 作成した `.clasp.json` を開き、`scriptId` に sake-collection-sync のスクリプト ID を設定します:
   ```json
   {
     "scriptId": "<YOUR_SCRIPT_ID>",
     "rootDir": "./gas"
   }
   ```
   ※ `.clasp.json` および `.clasprc.json` は `.gitignore` に登録されており、実スクリプト ID や認証トークンを Git にコミットしないよう管理対象外となっています。

#### 2. コードの反映 (push)
リポジトリの `gas/` ディレクトリの内容を Google Apps Script プロジェクトへ反映します:
```bash
npx clasp push
```
※ `.claspignore` の設定により、`Code.gs` と `appsscript.json` のみがプロジェクトへ送信されます。

#### 3. Web アプリの版更新 (deploy)
既存の Web アプリ デプロイメントを新バージョンへ更新します（Web アプリ URL を変えずに最新コードを反映）:

1. 現在のデプロイ一覧を確認し、Web アプリの Deployment ID を取得します:
   ```bash
   npx clasp deployments
   ```
   表示される一覧から、Web アプリとしてデプロイされている Deployment ID（長い英数字文字列）を確認します。
2. 既存の Deployment ID を指定して再デプロイ（新バージョンへの版更新）を実行します:
   ```bash
   npx clasp deploy -i <DEPLOYMENT_ID> -d "Update: <変更内容の説明>"
   ```
   ※ `-i <DEPLOYMENT_ID>` を指定して更新することで、**Web アプリ URL (`https://script.google.com/macros/s/.../exec`) を維持したまま最新コードが有効化されます**。Cloudflare Pages 側の環境変数（`SAKE_GAS_URL`）を再設定する必要はありません。
   ※ ブラウザの GAS エディタ（`https://script.google.com/`）の「デプロイを管理」画面から新バージョンを選択して保存する方法でも同様に更新可能です。

#### 4. 反映後の疎通確認 (fail-closed 検証)
デプロイ完了後、Web アプリのエンドポイントに対して直接リクエストを送り、適切な拒否応答が返ることを確認します。

1. **GET リクエストの拒否確認（メソッド制限）**:
   Web アプリ URL にブラウザまたは curl で直接 GET アクセスし、POST 以外が確実に拒否されることを確認します:
   ```bash
   curl -L "<GAS_WEB_APP_URL>"
   ```
   レスポンスとして、以下の JSON が返ることを確認します（`doGet` は認証を行わず、メソッド不許可の案内を返します）:
   ```json
   {"ok":false,"errorCode":"METHOD_NOT_ALLOWED","message":"sake-collection 同期 API です。POST メソッドのみ許可されています。"}
   ```

2. **POST リクエストでの合言葉認証確認（fail-closed 認証）**:
   不正な合言葉を含む POST リクエストを送り、未認証アクセスが確実に遮断されることを確認します:
   ```bash
   curl -L "<GAS_WEB_APP_URL>" \
     -H "Content-Type: application/json" \
     -d '{"action":"ping","passphrase":"invalid-passphrase"}'
   ```
   レスポンスとして、以下の認証エラー JSON が返ることを確認します:
   ```json
   {"ok":false,"errorCode":"UNAUTHORIZED","message":"認証に失敗しました（合言葉が正しくありません）"}
   ```

3. **期待した JSON が返らない場合の確認・復旧手順**:
   もしデプロイ後の疎通確認で期待した JSON（GET で `errorCode: "METHOD_NOT_ALLOWED"`）が返らず、404 エラー（HTML ページ）やアクセス拒否等になる場合は、デプロイ側の公開設定が外れている可能性があります:
   1. ブラウザで Google Apps Script エディタ（`https://script.google.com/`）を開き、対象プロジェクトを開きます。
   2. 画面右上の「デプロイ」>「デプロイを管理」を開きます。
   3. 対象の Web アプリ デプロイを選択し、編集（鉛筆アイコン）をクリックします。
   4. **次のユーザーとして実行**:「自分」
   5. **アクセスできるユーザー**:「全員」
   になっていることを確認し、必要なら設定を直して新しいバージョンで保存し直します。
   6. 保存後、再度上記ステップ 1・2 の疎通確認を実行し、期待する JSON が返ることを確認します。

### 6.5 合言葉漏洩時の緊急対応・データ復旧手順

GAS の合言葉（`SYNC_PASSPHRASE`）が漏洩した、または漏洩の疑いがある場合は、被害拡大の遮断とデータ保全のため以下の順序で直ちに対応してください。

#### Step 1: 初動遮断（最優先・数分以内）
1. 新しい強力なランダム合言葉（32文字以上、例: `openssl rand -hex 24`）を生成します。
2. **GAS スクリプトプロパティの即時変更**:
   - Google Apps Script エディタ（`https://script.google.com/`）> `sake-collection-sync` > **プロジェクトの設定**（歯車アイコン）> **スクリプト プロパティ** を開きます。
   - `SYNC_PASSPHRASE` を新しい合言葉に編集して保存します（保存した瞬間から、漏洩した旧合言葉による全リクエストは `UNAUTHORIZED` で遮断されます）。
   - あわせて、`MASS_DELETE_OVERRIDE` プロパティが意図せず残っていないか確認し、存在する場合は直ちに削除します。
3. **（必要時）Web アプリ公開の一時停止**:
   - 不正アクセスの調査中にエンドポイント自体を完全に止めたい場合は、**デプロイ** > **デプロイを管理** > 対象デプロイの編集（鉛筆アイコン）で **「アクセスできるユーザー」** を一時的に **「自分のみ」** へ変更して保存します。

#### Step 2: 被害範囲の確認
1. **Google スプレッドシート（`sake-collection-db`）の確認**:
   - 「ファイル」>「変更履歴」>「変更履歴を表示」を開き、覚えのない日時の書き換え・削除がないか確認します。
   - ※ GAS 側にはスキーマ検証・未来日時ガード（+24時間超を `INVALID_TIMESTAMP` で拒否）・単発および 24 時間累積の大量削除ガード（`MASS_DELETE_BLOCKED`）が組み込まれており、単発または 24 時間以内の分割削除による全件消去・大量削除や永久 LWW 乗っ取りは遮断されます（`+24h` 以内の内容改ざんや 24 時間ウィンドウを跨ぐ低速削除の有無は変更履歴で確認してください）。
2. **Google Drive（`sake-collection-photos` とゴミ箱）の確認**:
   - `sake-collection-photos` フォルダおよび Drive の **ゴミ箱** を開き、不審な新規ファイル作成や大量のゴミ箱移動がないか確認します（GAS は物理削除ではなく `setTrashed(true)` を用いるため、30日以内であればゴミ箱から復元可能です）。
3. **Cloudflare Access ログの確認**:
   - Cloudflare Zero Trust ダッシュボード > **Logs** > **Access** を開き、本人以外のログイン試行や不正アクセスがないか確認します（`SAKE_GAS_PASSPHRASE` だけでなく Cloudflare Access 側の設定異常がないかも点検します）。

#### Step 3: データの復旧（改ざん・削除があった場合）
1. **Sheets 変更履歴からの復元**:
   - 被害が確認された場合は、Google スプレッドシートの変更履歴から被害直前の版を選択して復元します。
2. **Drive ゴミ箱からの写真復元**:
   - Drive のゴミ箱に移動された写真ファイルがあれば、対象ファイルを選択して **「復元」** を実行します。
3. **ローカル JSON バックアップからの復旧**:
   - Sheets 履歴復元で不足がある場合は、本人端末に保持している最新データまたは正常なローカル JSON バックアップをアプリから復元し（確認画面で内容を確認）、Step 4 完了後に同期します。

#### Step 4: 新合言葉の展開と疎通確認
1. Step 1-3 で Web アプリを一時停止していた場合は、GAS エディタ > **デプロイを管理** から対象デプロイの **「次のユーザーとして実行: 自分」「アクセスできるユーザー: 全員」** を元に戻して保存します。
2. Cloudflare Pages > `sake-collection` > **Settings** > **Environment variables**（Production・Preview の両方）で `SAKE_GAS_PASSPHRASE` を新しい合言葉に更新して保存し、最新デプロイに対して **「Retry deployment」** を実行します。
3. §6.4 手順 4 の fail-closed 疎通確認（旧合言葉や不正な合言葉での POST が `UNAUTHORIZED` を返すこと）を実施します。
4. 本人の各端末（PC・スマホ PWA）でアプリを開き、「今すぐ同期」（自動再取得が動作）または「⚙️ 同期設定・バックアップ・初期化を開く」＞「サーバーから再取得」＞「接続テスト (ping)」で正常接続を確認します。

#### Step 5: インシデント記録
- 対応完了後、発生日時・原因・被害有無・実施した復旧手順・再発防止策を、**実データ・実合言葉・実 URL・実 ID を一切含めない形**で `docs/decisions-and-incidents.md` に記録します。

### 6.6 トラブルシューティング（FAQ）

#### Q1. 「同期設定を確認中...」または設定自動取得でエラーになる
- **原因 1**: Cloudflare Access のセッションが切れている可能性があります。ブラウザを再読み込みし、認証画面が表示されたら本人のメールアドレス宛のログインコードで再認証してください。
- **原因 2**: Pages の環境変数（`SAKE_ACCESS_TEAM_DOMAIN` または `SAKE_ACCESS_AUD`）が誤っている可能性があります。手順 3.2 と 3.3 を確認してください。

#### Q2. 接続テスト (ping) で「合言葉が違います」と表示される
- **原因**: GAS のスクリプトプロパティ `SYNC_PASSPHRASE` と、Pages の環境変数 `SAKE_GAS_PASSPHRASE`（または手動入力された合言葉）が一致していません。両者の文字列が完全一致しているか再確認してください。

#### Q3. 「指定されたサーバーは sake-collection 用ではありません」と表示される
- **原因**: GAS のデプロイ URL に他アプリの URL が誤って指定されている可能性があります。GAS プロジェクト `sake-collection-sync` の正しい URL が設定されているか確認してください。

#### Q4. 「サンプルデータが読み込まれています」と表示されて同期できない
- **原因**: サンプルデータ混入防止ガードが働いています。受入確認用サンプルデータが残った状態でクラウド同期を実行することは、クラウドの個人データ汚染を防ぐため禁止されています。
- **対処法**: 「データ管理」>「全データを削除して初期化」を実行してから、クラウドからの復元または実データの登録を行ってください。

#### Q5. 写真の同期中に通信が切れた
- **動作**: sake-collection の同期クライアントはレジューム機能を備えています。アップロードは1枚ごとに即時保存され、ダウンロードは最大3枚ずつのチャンクでキャッシュされています。通信が安定した場所で再度「今すぐ同期」を押せば、中断した続きから自動的に再開されます。

#### Q6. 「安全保護のため〜同期を中止しました」「大量削除の一時許可〜」「Google Drive への一時的なアクセスエラー」「シートのデータが破損しているため〜」と表示された
- **原因**: GAS 側の保護ガード（`MASS_DELETE_BLOCKED`（単発／24 時間累積ガード）・`MASS_DELETE_OVERRIDE_INVALID`・`MASS_DELETE_OVERRIDE_EXPIRED`・`DRIVE_TEMPORARY_ERROR`・`CORRUPTED_SHEET_DATA` 等）が動作し、データ破壊を防ぐため処理を安全停止しています。
- **対処法**:
  - **`Google Drive への一時的なアクセスエラー` の場合**: Drive 側の `driveFileId` は消去されずに保護されています。少し時間をおいて再度「今すぐ同期」を押してください。
  - **`シートのデータが破損` の場合**: Google スプレッドシート（`sake-collection-db`）および意図しない編集・削除がないかを確認してください。
  - **`安全保護のため〜`（`MASS_DELETE_BLOCKED`：単発または 24 時間以内の累積削除ガード）の場合**:
    1. **身に覚えがない場合（最優先）**: 合言葉（`SYNC_PASSPHRASE`）が漏洩しているおそれがあります。同期を続行せず、直ちに [§6.5 合言葉漏洩時の緊急対応・データ復旧手順](#65-合言葉漏洩時の緊急対応データ復旧手順) を実施し、`sake-collection-db` の変更履歴と Drive のゴミ箱を確認してください。
    2. **ご自身の正規操作（まとめ削除・古いバックアップ復元）の場合（`MASS_DELETE_OVERRIDE` による 1 回限り一時許可）**:
       - 同期エラー表示の直下に現れる「**大量削除の安全保護が働いた場合の対処**」パネルを開きます。
       - パネル内の **「一時解除コードを生成してコピー」** をタップします（`<token>|<expiresAtIso>` 形式（32 桁ランダムトークン＋15 分後の有効期限 UTC）がクリップボードへコピーされ、トークンはこの画面のインメモリ状態にのみ保持されます）。
       - Google Apps Script エディタ（`https://script.google.com/`）＞ `sake-collection-sync` ＞ **プロジェクトの設定** ＞ **スクリプト プロパティ** を開き、キー名 **`MASS_DELETE_OVERRIDE`** にコピーした値（`<token>|<expiresAtIso>`）を貼り付けて保存します（有効期限の上限は GAS 側で最大 60 分に制限されています）。
       - アプリへ戻り **「一時許可で 1 回だけ同期する」** をタップします（自動同期では一時解除コードは一切送信されません）。
       - 同期完了後、GAS 側の `MASS_DELETE_OVERRIDE` は自動削除され、24 時間累積削除ログ（`deletionWindowLog`）もリセットされます（アプリ側のメモリ保持トークンも成功・失敗を問わず即座に破棄されます）。
    3. **補助案**: 削除本数が上限未満であれば、一時許可を使わずに数本ずつ日を分けて小分けに同期する運用も可能です。
  - **`MASS_DELETE_OVERRIDE_INVALID` / `MASS_DELETE_OVERRIDE_EXPIRED` の場合**: GAS のスクリプトプロパティ `MASS_DELETE_OVERRIDE` が未設定・期限切れ・形式不正（`<token>|<expiresAtIso>`、有効期限 60 分以内）である可能性があります。アプリ側で一時解除コードを生成し直し、GAS 側の値を貼り付け直してから再実行してください。

#### Q7. 起動やバックグラウンド移行時に自動同期が走っていないように見える
- **動作**: 自動同期は通信量や誤同期を防ぐため、①接続設定（`syncConfig`）が未保存（初回同期・設定自動取得前）、②サンプルデータ読み込み中、③オフライン、④起動・復帰時は前回同期から 1 時間未満（かつバックグラウンド移行時の未送信変更なし）、⑤直前の自動同期失敗から 5 分間のクールダウン中、⑥手動同期等がすでに実行中、のいずれかに該当する場合は静かにスキップします（ローカルの変更は `syncDirty` として安全に保持されます）。
- **対処法**: 直ちに反映したい場合や具体的なエラー内容を確認したい場合は、「データ管理」タブから **「今すぐ同期」** を実行してください。

---

### 6.7 プレビュー環境の本番 GAS 共有ルールと実機確認の運用基準

#### 1. 日常開発における実機確認・プレビュー確認の省略方針
- 通常 PR の変更確認は、[docs/verification-checklist.md](verification-checklist.md) に基づき、`npm run verify`（6 ステップ）、CI の Playwright UI テスト、および PR 固定コメントのスクリーンショット証跡で完了とします。
- 本書 §5（ステップ 4 受入確認手順）は初期構築・大型基盤変更時の総合受入シナリオであり、通常 PR ごとに実施する必要はありません。実機・実環境確認は [docs/verification-checklist.md](verification-checklist.md) §5 の条件付きトリガーに該当する場合のみ実施します。

#### 2. プレビュー環境が本番 GAS を共有していることに伴う厳守ルール
§3.3 のとおり、Preview 環境（`*.sake-collection-cs2.pages.dev`）の `SAKE_GAS_URL` および `SAKE_GAS_PASSPHRASE` は Production 環境と**同一の本番 GAS** を参照しています。さらに本アプリは起動・復帰時（1 時間経過後）および `syncDirty` 状態のバックグラウンド移行時に低頻度自動同期を実行します。誤操作による本番シート・Drive の汚染を防ぐため、以下を厳守します。

1. **通常の UI・機能確認で Preview URL を開かない**:
   - 画面レイアウト・操作確認は CI の Playwright 証跡・ローカル `vite preview`（外部通信遮断＋モック環境）で行います。
2. **やむを得ず Preview URL を開く場合（Access / Functions / `_headers` 等の条件付き確認時）の禁止事項**:
   - 必ずシークレットウィンドウ（または検証専用の隔離ブラウザプロファイル）で開き、通常利用中の端末ブラウザで Preview URL を開かないでください（通常端末の IndexedDB や既存同期設定と混在するのを防ぐため）。
   - **「今すぐ同期」および「クラウドからデータを復元」を実行しないでください**。
   - **ボトルの新規登録・編集・削除・バックアップ復元を行わないでください**（ローカル変更により `syncDirty` が立ち、タブ切り替え・バックグラウンド移行の `visibilitychange` で自動同期が本番 GAS へ Push されるのを防ぐため）。
   - Preview 上で画面遷移のみ目視したい場合は、「データ管理」から**サンプルデータを読み込んだ状態**（`isSampleDataLoaded: true` により手動同期・自動同期ともにガードで停止する状態）に留めるか、空端末状態のまま「接続テスト (ping)」や `/api/sync-config` 応答ヘッダの確認のみに限定してください。
3. **実 GAS 書き込みを伴う変更の確認**:
   - 同期・GAS に影響する変更で実エンドポイント確認が必要な場合は、Preview ではなく、事前にローカル JSON バックアップを取得した上で本番デプロイ手順（§6.4 `clasp` 手順＋`curl -L` fail-closed 確認）に従って実施してください。

---

### 6.8 依存関係の自動更新（Dependabot）と GitHub セキュリティ設定

依存更新 PR を自動で受け取りつつ、既存検証を弱めず安全に運用するため、[.github/dependabot.yml](../.github/dependabot.yml) および CI ワークフロー（`verify.yml`・`visual-evidence.yml`）で以下を構成しています。

- **対象・スケジュール・PR 上限**:
  - `npm`: 週次（月曜 `08:00` `Asia/Tokyo`）、`open-pull-requests-limit: 3`。
  - `github-actions`: 週次（月曜 `08:15` `Asia/Tokyo`）、`open-pull-requests-limit: 3`（グループ化せず個別 PR）。
- **`npm` グループ化・除外方針（`minor` / `patch` のみ単一グループ化、`major` は個別 PR）**:
  - `npm-dependencies`: `patterns: ["*"]`（`idb` を含む全 `npm` パッケージの `minor` / `patch` 更新を 1 つの PR に統合）
  - **個別 PR 対象**: 全パッケージの `major` 更新（`ignore` 対象を除く）。
  - **除外（`ignore`）**: `typescript` の `major` 更新（`version-update:semver-major`）は `typescript-eslint` の制約により意図的に自動 PR 対象外とする（TODO: `typescript-eslint` の制約が解けたら TypeScript 7 へ更新し、`ignore` 解除を検討する）。
- **不変条件（絶対制約）**:
  - 既存の検証（`Verify` の `npm run verify` 6 ステップおよび `Visual Evidence` `capture` ジョブのビルド・Playwright E2E・証跡撮影・Artifact 生成）は Dependabot PR でも一切スキップ・緩和しません。
  - **自動マージ禁止**: `allow_auto_merge: false` を維持し、auto-merge ワークフローは追加しません。すべての更新 PR は CI 通過後に人間が差分を確認して手動マージします。
  - **PR 固定コメントの read-only token HTTP `403` 限定フォールバックと Step Summary 維持**: `visual-evidence.yml` の `comment` ジョブは `sanitizeManifestAndBuildComment` の厳格検証を通した結果を常に Job Summary（`core.summary.addRaw`）へ出力し、Dependabot 初回 PR 等の read-only `GITHUB_TOKEN` に起因する HTTP `403`（`Resource not accessible by integration`）の場合のみ PR コメントの投稿・更新をスキップして正常終了します（rate limit 等のその他 `403` および `403` 以外の API エラーは従来どおり失敗させます）。
  - **`concurrency` 制御**: `verify.yml`（`main` push は非キャンセル）と `visual-evidence.yml` の双方に PR 単位の `concurrency` を設定し、Dependabot の rebase や連続 push 時の重複ランを抑制します。
- **GitHub UI チェックリスト（リポジトリファイル追加だけでは有効化されない項目）**:
  - **Settings > Advanced Security**: `Dependabot alerts` および `Dependabot security updates` を Enable（導入時は未有効のため GitHub UI から有効化）。
  - **Settings > General**: `Allow auto-merge` が OFF のままであることを確認。
  - **Settings > Actions > General**: `Workflow permissions` が `Read repository contents and packages permissions`、`Allow GitHub Actions to create and approve pull requests` が OFF のままであることを確認。
  - **Settings > Branches (`main`)**: Required status checks は `verify` のみを対象とし、PR コメント専用ジョブ `comment` は required checks に含めない。
- **将来の機械的 PR 本文チェック導入時の fail-closed 免除設計基準**:
  - 現時点で本リポジトリに機械的な PR 本文チェックは未導入のため新設しません。将来導入する場合は、`dependabot[bot]`（`type === 'Bot'`）かつ同一リポジトリ発の `dependabot/*` ブランチであることを検証した上で、`git diff --name-status --no-renames -z` の厳密照合により以下の **両方** のみを免除対象とします（条件逸脱や取得失敗時は fail-closed で免除しません）:
    1. `npm` 更新: `dependabot/npm_and_yarn/*` かつ変更がルート直下の `package.json` / `package-lock.json` の `M` 変更のみ。
    2. `github-actions` 更新: `dependabot/github_actions/*` かつ変更が既存の `.github/workflows/*.yml` の `M` 変更のみ。

---

### 6.9 Gemini API プロキシ（`/api/gemini`）の 2 キー分離・費用上限・緊急対応

- **キー保管の境界（無料・有料 2 キー物理分離）**:
  - `SAKE_GEMINI_API_KEY`（**無料枠プロジェクト**・食事相談 `food_pairing` 専用）と `SAKE_GEMINI_PAID_API_KEY`（**有料 Tier 1 プロジェクト**・相場再推定 `reference_price` / ボトル登録 `bottle_registration` 専用）を Cloudflare Pages の **Production 環境 Secrets のみ** に設定します。必ず別の Google Cloud プロジェクトで発行してください（同一キー誤設定時はプロキシが有料側を fail-closed 停止します）。
  - `SAKE_GEMINI_ENABLE_GROUNDING` は Production 環境で `"true"` を設定したときのみ有料グラウンディング機能が有効になります（相互フォールバック禁止）。
  - **Preview 環境には両 Secret および `SAKE_GEMINI_ENABLE_GROUNDING` を意図的に設定しません**（未設定時は `/api/gemini` が `503 proxy_unconfigured` で fail-closed し、UI は自動的にコピー方式へフォールバックします）。
  - ブラウザの `localStorage`（旧キー `sake-collection:gemini-api-settings:v1` は起動時・読込時に自動削除）・IndexedDB・バックアップ・同期・リポジトリには一切保管しません。
- **費用上限と暴走防止（Google Cloud 側設定・必須）**:
  - Google Cloud Billing の予算アラートは通知のみであり自動停止しません。有料 Tier 1 プロジェクトの IAM と管理 → 割り当てとシステム上限 → Generative Language API にて、**RPD（目安 30〜50 回/日）** および **RPM（目安 5 回/分）** のクォータ上限を手動で引き下げ、月額予算アラート（例: 月 500 円〜1,000 円、50%/80%/100% 通知）と併用してください。
- **緊急停止・キー漏洩・ローテーション**:
  - 有料 API のみ緊急停止したい場合（食事相談の無料枠は継続）: Cloudflare Pages > `sake-collection` > Settings > Environment variables > Production の `SAKE_GEMINI_ENABLE_GROUNDING` を削除（または `"false"`）して再デプロイします。
  - キー漏洩時: 該当 Secret（無料または有料）を削除・差し替えて再デプロイするだけで全端末に即反映されます（各端末での手動再入力は不要）。

# sake-collection

手持ちのお酒が何本あって、それぞれ何なのかが、開けばすぐ分かるアプリ。  
主目的は「どんなお酒を持っているかを知ること」。ローカルファーストの PWA（本人専用）。

## アプリ

https://sake-collection-cs2.pages.dev/ （Cloudflare Pages で公開中。利用にはログインが必要です）

## ドキュメント

### 1. 現行正本（必読）
- [全体設計書（現行システムの正本 As-Is）](docs/architecture.md)
- [要件定義書](docs/requirements.md)
- 開発ルール：[AGENTS.md](AGENTS.md)

### 2. 運用・判断ログ・監査
- [公開・運用手順書](docs/step4-operations.md)
- [障害・設計判断ログ](docs/decisions-and-incidents.md)
- [コードベース・ドキュメント・AI開発運用 監査レポート（2026-11-29）](docs/codebase-audit-2026-11-29.md)
- [コードベース・ドキュメント・AI開発運用 監査レポート（2026-12-02）](docs/codebase-audit-2026-12-02.md)

### 3. 設計アーカイブ（実装済・履歴記録）
※ 以下は各ステップ／機能導入時の履歴設計書です。現行の全体仕様は [全体設計書](docs/architecture.md) を参照してください。
- [ステップ1 詳細設計・受入条件](docs/step1-design.md)
- [ステップ2 詳細設計・受入条件](docs/step2-design.md)
- [ステップ3の残り・ステップ4 詳細設計](docs/step3-4-design.md)
- [Gemini 一括取り込み 機能詳細設計](docs/gemini-batch-import-design.md)
- [PWA 化 詳細設計書](docs/pwa-design.md)
- [全体点検修正 設計書](docs/audit-fixes-design.md)
- [ワイド画面レイアウト変更 設計書](docs/wide-layout-design.md)
- [一覧からのまとめて開封 機能設計書](docs/bulk-open-design.md)
- [本数の直接調整 機能設計書](docs/bottle-count-adjustment-design.md)
- [説明の修正 機能設計書](docs/explanation-correction-design.md)
- [登録時 Gemini 相談プロンプト 種類ヒント改善 設計書](docs/category-hint-fix-design.md)
- [種類の改定（10種 → 12種）設計書](docs/category-revision-design.md)
- [相場目安の推測許可 機能設計書](docs/reference-price-inference-design.md)
- [食事に合うお酒の相談プロンプト出力 機能設計書](docs/food-pairing-consult-design.md)
- [一覧カード（BottleCard）相場目安表示 設計書](docs/list-reference-price-design.md)
- [全体監査 優先度 B パッケージ（B-1〜B-4）リファクタリング設計書](docs/audit-b-refactor-design.md)
- [自動同期 設計書](docs/auto-sync-design.md)
- [全体監査（2026-12-02）修正パッケージ 1 設計書](docs/audit-fix-package1-design.md)
- [全体監査（2026-12-02）修正パッケージ 2 設計書](docs/audit-fix-package2-design.md)

## 検証

標準検証コマンドは `npm run verify`（データ検証＋型チェック＋lint＋テスト＋ビルド＋成果物検査）。内訳の正本は [docs/architecture.md](docs/architecture.md) §6 を参照。

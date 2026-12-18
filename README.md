# sake-collection

手持ちのお酒が何本あって、それぞれ何なのかが、開けばすぐ分かるアプリ。  
主目的は「どんなお酒を持っているかを知ること」。ローカルファーストの PWA（本人専用）。

## アプリ

https://sake-collection-cs2.pages.dev/ （Cloudflare Pages で公開中。利用にはログインが必要です）

## ドキュメント

### 1. 現行正本（必読）
- [全体設計書（現行システムの正本 As-Is）](docs/architecture.md)
- [要件定義書](docs/requirements.md)
- [検証・実機確認運用チェックリスト](docs/verification-checklist.md)
- 開発ルール：[AGENTS.md](AGENTS.md)

### 2. 運用・判断ログ・監査
- [公開・運用手順書](docs/step4-operations.md)
- [障害・設計判断ログ](docs/decisions-and-incidents.md)
- [コードベース・ドキュメント・AI開発運用 監査レポート（2026-12-03・2回目）](docs/codebase-audit-2026-12-03.md)
- [コードベース・ドキュメント・AI開発運用 監査レポート（2026-11-29）](docs/archive/codebase-audit-2026-11-29.md)
- [コードベース・ドキュメント・AI開発運用 監査レポート（2026-12-02）](docs/archive/codebase-audit-2026-12-02.md)

### 3. 設計アーカイブ（`docs/archive/`・実装済・履歴記録）
※ 以下は各ステップ／機能導入時の履歴設計書です。現行の全体仕様は [全体設計書](docs/architecture.md) を参照してください。
- [ステップ1 詳細設計・受入条件](docs/archive/step1-design.md)
- [ステップ2 詳細設計・受入条件](docs/archive/step2-design.md)
- [ステップ3の残り・ステップ4 詳細設計](docs/archive/step3-4-design.md)
- [Gemini 一括取り込み 機能詳細設計](docs/archive/gemini-batch-import-design.md)
- [PWA 化 詳細設計書](docs/archive/pwa-design.md)
- [全体点検修正 設計書](docs/archive/audit-fixes-design.md)
- [ワイド画面レイアウト変更 設計書](docs/archive/wide-layout-design.md)
- [一覧からのまとめて開封 機能設計書](docs/archive/bulk-open-design.md)
- [本数の直接調整 機能設計書](docs/archive/bottle-count-adjustment-design.md)
- [説明の修正 機能設計書](docs/archive/explanation-correction-design.md)
- [登録時 Gemini 相談プロンプト 種類ヒント改善 設計書](docs/archive/category-hint-fix-design.md)
- [種類の改定（10種 → 12種）設計書](docs/archive/category-revision-design.md)
- [相場目安の推測許可 機能設計書](docs/archive/reference-price-inference-design.md)
- [食事に合うお酒の相談プロンプト出力 機能設計書](docs/archive/food-pairing-consult-design.md)
- [一覧カード（BottleCard）相場目安表示 設計書](docs/archive/list-reference-price-design.md)
- [全体監査 優先度 B パッケージ（B-1〜B-4）リファクタリング設計書](docs/archive/audit-b-refactor-design.md)
- [自動同期 設計書](docs/archive/auto-sync-design.md)
- [全体監査（2026-12-02）修正パッケージ 1 設計書](docs/archive/audit-fix-package1-design.md)
- [全体監査（2026-12-02）修正パッケージ 2 設計書](docs/archive/audit-fix-package2-design.md)
- [全体監査（2026-12-02）修正パッケージ 4 設計書](docs/archive/audit-fix-package4-design.md)
- [Opus 5.5 再監査 指摘 3 件 修正設計書](docs/archive/opus-reaudit-fixes-design.md)
- [監査後続パッケージ 2（検証堅牢化）設計書](docs/archive/audit2-pkg2-validation-hardening-design.md)

## 検証

標準検証コマンドは `npm run verify`（データ検証＋型チェック＋lint＋テスト＋ビルド＋成果物検査）。内訳の正本は [docs/architecture.md](docs/architecture.md) §6 を参照。

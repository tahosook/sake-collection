# sake-collection 障害・設計判断ログ

作成日: 2026-11-19
正本開発ルール: `AGENTS.md` §9
運用手順書: `docs/step4-operations.md`

本書は、`sake-collection` の本番・プレビュー環境で発生した障害・インシデントの記録、および設計・運用上の重要な判断の経緯を残す正本ドキュメントです。

---

## 1. 記録ルール

1. **記録対象**:
   - **障害・インシデント（`INC-xxx`）**: 本番またはプレビュー環境で発生した障害、デプロイ事故、データ不整合、セキュリティ事象（発生日・事象・原因・影響・応急対応・恒久対策・教訓・関連 PR/コミット）。
   - **設計・運用判断（`DEC-xxx`）**: 仕様・データ整合・セキュリティ・運用方針に関わる重要な意思決定（判断日・背景・採用方針・代替案と不採用理由・制約/トレードオフ・関連 PR/コミット）。
2. **プライバシー・秘匿情報の非記載（厳守）**:
   - 本リポジトリは公開（Public）です。実データ（個人の酒データ・写真）、個人のメールアドレス、合言葉（`SYNC_PASSPHRASE` 等）、Google リソースの実 ID（Spreadsheet ID / Drive Folder ID / GAS Script ID / Deployment ID）、実 GAS デプロイ URL は**一切記載しません**。すべて `<...>` 形式のプレースホルダで表記し、`npm run verify`（`verify:data`）で検査します。

---

## 2. 障害・インシデント記録

### INC-001（2026-11-12）: `clasp push` 時の `gas/appsscript.json` `webapp` 設定欠落による本番 GAS 404 事故

- **発生日**: 2026-11-12
- **事象**: PR #21（`a1522ea`, `chore/introduce-clasp`）で `clasp` による GAS デプロイ自動化を導入した直後、`clasp push` を実行した本番 GAS Web アプリのエンドポイントが JSON 応答ではなく 404 HTML ページを返す状態になった。
- **原因**: `gas/appsscript.json` に Web アプリ設定（`webapp.executeAs` および `webapp.access`）が定義されていなかったため、`clasp push` 時にマニフェスト上書きによって Web アプリ公開設定が欠落した。また、`clasp deploy` による版更新でもデプロイ側の実行権限設定がマニフェストのみでは保証されない点を事前手順に織り込めていなかった。
- **影響**: 該当デプロイ更新の間、Web アプリ URL への同期・疎通リクエストが 404 で失敗する状態となった（スプレッドシート・Drive 上の既存データ破損はなし）。
- **応急対応・復旧**: GAS エディタ（GUI）の「デプロイを管理」からWeb アプリ設定（次のユーザーとして実行:「自分」、アクセスできるユーザー:「全員」）を復旧して再確認した。
- **恒久対策（PR #22: `09504ca`, コミット `1be2ce6` / `1874145`）**:
  1. `gas/appsscript.json` に `"webapp": { "executeAs": "USER_DEPLOYING", "access": "ANYONE_ANONYMOUS" }` を明示追加した。
  2. `docs/step4-operations.md` §6.4 に、`clasp` 運用でもマニフェスト確認および反映後の fail-closed 疎通確認（GET で `METHOD_NOT_ALLOWED`、不正合言葉 POST で `UNAUTHORIZED` の JSON が返ること）を必須とし、期待どおりの JSON が返らず 404 等になった場合の GUI 復旧手順を明文化した。
- **教訓**: `clasp push` / `clasp deploy` 前後の `gas/appsscript.json` 差分確認と、デプロイ直後の `curl -L` による fail-closed 疎通確認を省略しない。

---

## 3. 主要な設計・運用判断ログ

### DEC-001（2026-11-19）: バックアップ復元の巻き戻り防止（M1）と合言葉漏洩時全消去ガード（M5）の両立

- **背景**: 全体点検で「バックアップ復元後に同期するとクラウド側の新しい更新日時・削除記録に負けて巻き戻る（M1）」と「合言葉漏洩時に全件削除同期でクラウドデータを消去できる（M5）」が同時に見つかった。
- **採用方針**:
  - サーバー（GAS）側にはクライアント指示で無条件全置換できるバイパスフラグを**設けない**。
  - M1 対策はクライアント側で完結させ、`importBackupData`（`src/storage/db.ts`）で復元レコードの `updatedAt` を既存 DB・バックアップ内最大値より新しい `restoredAt` へ昇格、復元写真の `driveFileId` を `null` 化、復元前にその端末へ存在したバックアップ外ボトルをトームストーン化（同期済み写真は `pendingDeletedPhotos` へ退避）し、さらに復元直後の同期開始時に `ping.serverTime` との比較によるクロックスキュー補正（`bumpLocalRecordsUpdatedAt`）を行う。
  - M5 対策は GAS 側（`gas/Code.gs`）にスキーマ検証・サーバー時刻 `+24h` 超の未来日時拒否（`INVALID_TIMESTAMP`）・大量削除ガード（`MASS_DELETE_BLOCKED`: 既存 5 本以上の過半数かつ 5 本以上削除、既存 3 本以上からの全件 0 本化、Drive 20 件超のゴミ箱移動を拒否）を配置した。なお正規操作「全データを削除して初期化」（`clearDatabase()`）はローカル初期化のみであり次回同期が `isInitialEmptyClient: true` となるため、`MASS_DELETE_BLOCKED` に抵触しない（その後 `DEC-019` で 24 時間累積ガードおよび GAS スクリプトプロパティ経由のワンタイム許可 `MASS_DELETE_OVERRIDE` へ拡張済み）。
- **不採用とした代替案**: リクエストに `forceReplaceAll: true` 等のサーバー側全置換フラグを足す案（合言葉が漏洩した攻撃者も同フラグを送信でき M5 が無力化されるため不採用）。
- **制約・トレードオフ**: 復元前に端末内に無かったクラウド側の別ボトルは和集合マージで合流し、非常に大規模な削除を含む復元は安全装置によりブロックされる（詳細を `docs/step4-operations.md` §6.2 に明記）。
- **関連 PR**: PR #30（`b25b0df`）, PR #32（`df888fc`）

### DEC-002（2026-11-19）: GAS シートの非破壊上書き（`clearContents()` 廃止）と破損行 fail-closed 化（M2）

- **背景**: 従来の `gas/Code.gs` は `clearContents()` でシート全消去後に書き込んでいたため途中失敗でデータと削除記録が消失し、さらに JSON パース不能行を黙殺して次回全書きで恒久欠落させていた。
- **採用方針**:
  - Google Sheets API には SQL トランザクションが存在しないため、`clearContents()` を完全撤去し、事前のセル文字数検証（安全上限 49,000 文字）を通した上でヘッダー＋全行を単一の `setValues` で先頭から一括上書きし、行数が減った場合のみ書き込み成功後に余剰末尾行を `clearContent()` する方式（`writeSheetRowsSafely`）とした。
  - `upload_photo` はシート全体再書きではなく単一行更新／追記（`upsertServerPhotoMeta`）とし、読み込み時は非空行の JSON 破損を `CORRUPTED_SHEET_DATA` で即停止（fail-closed）とした。
- **関連 PR**: PR #30（`b25b0df`）

### DEC-003（2026-11-19）: Drive 3値状態判定（M3）と本番 `gas/Code.gs` 直接実行テスト基盤（D3）

- **背景**: 従来は `DriveApp.getFileById` の全例外を「ファイル不存在」とみなして `driveFileId` を消去しており、またテストの厚い `mergeBottleCollections` と別立てで `gas/Code.gs` 本番実装には恒常テストがなかった。
- **採用方針**:
  - Drive 確認を `'active' | 'missing' | 'error'` の3値に厳格化し、ゴミ箱入りまたは明確な不存在エラー時のみ `'missing'` として扱い、一時エラー時は `DRIVE_TEMPORARY_ERROR` で停止して `driveFileId` を保護する。あわせてクライアント由来キーの辞書はプロトタイプ衝突を防ぐため `Object.create(null)` で構築する。
  - テスト用の別実装・複製は作らず、`node:vm` ハーネス（`tests/helpers/gasTestHarness.ts`）から本番デプロイ対象の `gas/Code.gs` そのものを読み込んで単体テスト（`tests/gasBackend.test.ts`）およびクライアント×GAS 結合テスト（`tests/syncService.test.ts`）を恒常実行する体制とした。
- **関連 PR**: PR #30（`b25b0df`, 修正コミット `86951e9`）, PR #31（`fafc5a2`）

### DEC-004（2026-11-19）: 同期中のローカル編集の絶対保護（S2）

- **背景**: 同期の通信待ち（Phase 1〜3）の間に端末側で行われた編集が、Phase 4 の一括反映で上書き消失する恐れがあった。また、同期中編集の比較を通常の LWW（`mergeBottleRecords`）に委ねると、`updatedAt` 同値（サーバー優先）や他端末の時計進み時にローカル変更が消える問題がレビューで確認された。
- **採用方針**: `executeFullSync` にモジュールレベル排他（`isSyncInFlight`）と開始時スナップショットを導入し、Phase 4（`commitSyncResultToDb`）で同期中のローカル変更を検出したボトルについては通常 LWW に委ねず無条件でローカル版を保持して `hasPendingLocalChanges: true` を返し、`pendingDeletedPhotos` も送信済み分のみ差分クリアしてユーザーに再同期を案内する方式とした。
- **関連 PR**: PR #31（`fafc5a2`, 修正コミット `b4ce153`）

### DEC-005（2026-11-19）: ルート直下 `local-data/` の走査除外と Git 追跡防止検査の両立（D1）

- **背景**: `AGENTS.md` §6 は実データ置き場として `.gitignore` 対象の `local-data/` を指定しているが、`scripts/verify-data.ts` が `local-data/` まで走査していたため規則どおり配置すると `npm run verify` が失敗していた。
- **採用方針**: リポジトリルート直下の `local-data/` のみファイルシステム走査から除外しつつ、`git ls-files -- local-data` の結果が 0 件であることを `verify:data` で強制検査し、`dist/` など他階層への混入監視も維持する方式とした。
- **関連 PR**: PR #33（`ab8d3c2`）

### DEC-006（2026-11-20）: ワイド画面レイアウトの段階的コンテナ拡張

- **背景**: 従来の `max-w-md`（448px）固定では iPad・PC 画面で左右に大きな余白が生じていた。
- **採用方針**: モバイル操作性を損なわないよう、`App.tsx` のコンテナを `max-w-md sm:max-w-2xl md:max-w-4xl lg:max-w-6xl` の段階的レスポンシブ幅とし、一覧グリッドとモーダル類を画面幅に応じて展開する方針とした。
- **関連 PR**: PR #35（`ba9325e`）, PR #36（`3cda266`）

### DEC-007（2026-11-29）: 一覧からのまとめて開封および本数の直接調整の採用方針

- **背景**: 複数本のまとめ買いや飲み切り・整理時に、1 本ずつ詳細画面を開いて状態変更・追加・削除する操作負荷を下げたい要望があった。
- **採用方針**:
  - まとめて開封は一覧上の選択モードとして実装し、単一 IndexedDB トランザクション（`bulkOpenBottlesInDb`）で未開封ボトルのみを原子的に更新する。
  - 本数の直接調整は「増減したい在庫数・開封数」の目標値から決定的な差分計画（`buildBottleCountAdjustmentPlan`：削減は `finished` 既定・FIFO/LIFO＋個体別上書き可能、追加は既存銘柄テンプレート流用）を組み立て、単一トランザクション（`applyBottleCountAdjustmentInDb`）で反映する。また実行後のフィルタ維持状態で `GroupDetailSheet` が閉じる場合は一覧側の通知バナーへフォールバックする。
- **関連 PR**: PR #37（`9227b23`）, PR #38（`e9024e9`）, PR #45（`c2e506c`）, PR #46（`f04ba4a`）, PR #50（`a331b54`）

### DEC-008（2026-11-29）: 登録プロンプト `categoryHint` 廃止と URL 指定による説明修正フローの導入

- **背景**: 登録時の Gemini 相談で `categoryHint` を固定誘導すると判定バイアスが生じる懸念があり、また既存ボトルの解説誤りを公的・公式ページ URL 指定でやり直せる手段が求められていた。
- **採用方針**:
  - 登録時プロンプトから `categoryHint` を廃止して中立な 4 部ガイド方式に一本化し、`CATEGORY_DESCRIPTION_AXES` は種類確定後の説明修正フロー（`explanationCorrection.ts`）でのみ使用する。
  - 説明修正フローには SSRF／プライベート IP を拒否する URL 検証（`validateCorrectionUrl`）と、既存出典 URL との正規化重複排除マージを組み込んだ。
- **関連 PR**: PR #39（`9a567ad`）, PR #40（`dec348b`）, PR #41（`92daf23`）, PR #44（`4075d74`）

### DEC-009（2026-11-29）: 種類の固定 10 種 → 12 種改定と手動移行方針

- **背景**: 発泡性ワイン（`スパークリングワイン`）と梅酒・果実酒（`梅酒・果実酒`）を独立して把握したい実需に対し、自動マイグレーションは LWW 同期競合や「その他」属性欠落による誤判定リスクがあった。
- **採用方針**:
  - `SAKE_CATEGORIES` と `gas/Code.gs` の `VALID_CATEGORIES` を 12 種に拡張（旧データも拒否しない後方互換のため **GAS 側を先行デプロイ** した上でクライアントへ展開し、`verify:data` に 12 種・順序一致検査を組み込んだ）。
  - `hasVintageYearCategory` を `ワイン`・`スパークリングワイン` の 2 種に拡張し、起動時一括変換ではなく編集画面での手動変更時に `wineType` → `sparklingType` 等を自動引き継ぎ（`migrateCategoryAttributesOnChange`）する方針を採用した。
- **関連 PR**: PR #42（`da31dd5`）, PR #43（`8292b79`）

### DEC-010（2026-11-29）: 相場目安の根拠ベース推測許可と専用再推定フロー

- **背景**: 終売品や限定流通品等で同一容量の国内販売情報が見つからない場合、従来の「厳格一致のみ・不明時は空欄」では参考価格が得られず、また推測値と確定市場価格の区別も必要だった。
- **採用方針**: `ReferencePriceInfo` にオプショナルな `estimationBasis?: 'market' | 'inferred'` を追加（既存データや手入力の `undefined` と後方互換）、根拠を `note` に一言添える形での推測を許可し、詳細／編集画面からいつでもやり直せる専用再推定モーダル（`ReferencePriceEstimateModal`）を追加した。
- **関連 PR**: PR #47（`312e67a`）, PR #48（`7bbfe49`）, PR #49（`6e0435a`）

### DEC-011（2026-11-29）: 食事に合うお酒の相談プロンプト出力（読み取り専用）の追加

- **背景**: 在庫本数の増加に伴い、手持ち在庫の中から食事・気分に合う候補を Gemini へ相談したいニーズが生じた。初期要件（`requirements.md` §3）の対象外記述を見直し、本体目的を損なわない範囲で追加を判断した。
- **採用方針**: 外部 LLM API 直呼び出し禁止（`AGENTS.md` §1）および購入情報（`purchaseInfo`）・感想メモ（`tastingNote`）・相場目安・写真 ID 等の非公開情報の除外をドメイン変換層（`foodPairingPrompt.ts`）で型レベルに強制した読み取り専用プロンプト出力機能とし、データモデルや同期基盤は変更しない設計とした。
- **関連 PR**: PR #51（`453a1a3`）, PR #52（`0b2205e`）

### DEC-012（2026-11-29）: コードベース全体監査と実害バグ・SW キャッシュ保護の先行修正（A-1）

- **背景**: 51 PR 蓄積後の全体コードベース・ドキュメント・AI 開発運用監査（`docs/archive/codebase-audit-2026-11-29.md`）により、テスト緑のまま潜伏する UI リセット・画面アンマウント、Access 期限切れ時の SW キャッシュ消失リスク、クロスレイヤー検証不整合が特定された。
- **採用方針**:
  - `BottleFormModal` / `ReferencePriceEstimateModal` の再初期化条件修正、`useCollection` の初回ロード／再取得分離、`public/sw.js` の `install` 失敗時キャッシュ保護（＋ `pwaPolicy.ts` との挙動一致テスト）、URL 検証共通化（`isValidHttpUrl`）、バックアップファイル名のローカル暦日統一、GAS 写真寸法正整数検証・定数時間比較修正・`Object.create(null)` 統一、`functions/api/sync-config.ts` のエラー情報露出削減を実施した。
  - なお、当時未決事項として残した `mergePhotoSyncMetas`（`src/domain/syncMerge.ts`）と `gas/Code.gs` 間の `driveFileId` タイブレーク優先順は、後続の DEC-015（PR #64 `ad3ad58`）にてサーバー優先に統一され解消済み（`getDb()` × `closeDb()` の競合動作は既存テスト契約維持のため現状維持）。
- **関連 PR**: PR #53（`eb6df02`）

### DEC-013（2026-12-02）: 開発ゲートの 3 段階化・検証パイプライン強化・一覧カード相場目安表示（A-2〜A-4＋PR #56）

- **背景**: 機能追加と監査修正を安全かつ過剰なオーバーヘッドなしで回すため、`AGENTS.md` の仕様・プロセス統一、成果物・整合性検査（`verify:data` / `verify:dist`）の強化、および一覧画面での価格帯俯瞰が求められた。
- **採用方針**:
  - 開発・レビューの重さを変更規模に応じたゲート 3 段階（重・中・軽）へ改定し、特定の固定モデル名・人格名に依存しない役割分担および構造・不変条件ベースのテスト方針へ整合させた（`AGENTS.md`、`docs/architecture.md` 現行化）。
  - 静的データ・型一致（GAS `VALID_CATEGORIES` / `VALID_STATUSES`）・抑制コメント禁止・`dist/` 汚染防止検査を `scripts/verify-data.ts`（`verify:data` / `verify:dist`）として標準検証 6 ステップへ統合し、URL・在庫遷移検証も共通化した。
  - `BottleCard` へグループ内相場目安サマリー（同額時は `相場目安 ¥X`、異額時は `¥最小〜¥最大`、購入価格とは完全分離）を追加した（`docs/archive/list-reference-price-design.md`）。
- **関連 PR**: PR #54（`915b87f`）, PR #55（`b6a3fa4`）, PR #56（`2a37823`）

### DEC-014（2026-12-02）: 優先度 B 構造リファクタリングと代表写真限定ロード・ストレージ分割（B-1〜B-4b）

- **背景**: `src/storage/db.ts`、`src/components/BottleFormModal.tsx`、`src/App.tsx` 等の肥大化および一覧表示時の全写真 `dataUrl` 一括読み込みによるメモリ・パフォーマンス負荷を、外部仕様・DB スキーマ・同期プロトコルを変えずに解消する必要があった。
- **採用方針**:
  - **B-1〜B-3**: `ModalShell` / `GeminiWizardModal` / `BottleFormModal` セクション分割、`src/domain/bottleForm.ts`・`CATEGORY_ATTRIBUTE_DEFS` 単一正本化、`useBulkOpenSelection`・`EmptyCollectionBanner` 抽出、デッドコード削除を実施した。
  - **B-4a**: `src/storage/db.ts` を `dbConnection.ts` / `photoStore.ts` / `bottleStore.ts` / `syncStorage.ts` / `backupStorage.ts` へ責務分割し、`db.ts` 互換バレルと `DB_VERSION = 1`・単一トランザクション原子性を維持した。
  - **B-4b**: `collectListPrimaryPhotoIds`・`getPhotosByIds`・`countPhotos` を導入し、一覧では代表写真 ID のみ差分ロード（`useCollection` `primaryPhotoMap`）し、複数枚写真は詳細・編集時のみ `useBottlePhotos` でオンデマンド取得する方式へ移行した（`docs/archive/audit-b-refactor-design.md`）。
- **関連 PR**: PR #57（`acc891c`）, PR #58（`ec019ca`）, PR #59（`555cf96`）, PR #60（`cc52b62`）, PR #61（`fd0a69f`）, PR #62（`0ef6c41`）

### DEC-015（2026-12-02）: バックアップ復元時の削除済み写真除外と同期 `driveFileId` タイブレーク統一

- **背景**: バックアップに `deleted: true` 写真が含まれる場合に復元時の `bottles.photoIds` / `primaryPhotoId` 整合性を保つ必要があり、また DEC-012 で保留されていた `driveFileId` タイブレーク仕様を確定する必要があった。
- **採用方針**:
  - `importBackupData`（`src/storage/backupStorage.ts`）で復元時に `deleted: true` 写真を除外し、残存写真に合わせて `photoIds` と `primaryPhotoId` を整合清掃する方式を採用した。
  - `mergePhotoSyncMetas`（`src/domain/syncMerge.ts`）における双方非 null で異なる `driveFileId` 競合時のタイブレークを `remote.driveFileId ?? local.driveFileId ?? null`（サーバー優先）へ統一し、DEC-012 の未決事項を解消した。
- **関連 PR**: PR #63（`ae8886e`）, PR #64（`ad3ad58`）

### DEC-016（2026-12-02）: 低頻度自動同期の導入（起動・復帰 1 時間間隔＋背景 `dirty` Push）

- **背景**: ローカルファーストと手動「今すぐ同期」 UI を維持したまま、端末間の更新反映をユーザーが毎回意識せずに保てる仕組みが求められた。一方で毎変更直後の即時送信や定期ポーリングによる通信・GAS 負荷増加は避ける必要があった。
- **採用方針**:
  - 既存 `executeFullSync()` を変更・複製せず再利用し、同期プロトコル・`gas/Code.gs`・データ形式は一切変更しない。
  - 起動・フォアグラウンド復帰（`visible`）は `meta.lastSyncAt` から 1 時間経過時のみ実行、バックグラウンド移行（`hidden`）は `meta.syncDirty`（および `pendingDeletedPhotos` / `pendingBackupRestoreAt` フォールバック）が真のときのみ Push 実行する方式とした。
  - 排他は既存 `isSyncInProgress()`（`syncService.ts`）に統一し、接続設定未保存・オフライン・サンプルデータ読み込み時・失敗後 5 分クールダウン中は静かにスキップし UI をブロックしない（`docs/archive/auto-sync-design.md`）。
- **関連 PR**: PR #65（`df9a8a7`）, PR #66（`9673c23`）, PR #67（`afbd899`）

### DEC-017（2026-12-03）: 2026-12-02 全体監査と修正パッケージ 1・2 の実施

- **背景**: 自動同期・リファクタリング完了後の `main`（`afbd899`）を対象に、コードベース品質・文書ドリフト・Gemini 相談プロンプトコストの 3 観点で全体監査を実施した（`docs/archive/codebase-audit-2026-12-02.md`）。
- **採用方針**:
  - **修正パッケージ 1（同期・UI 整合・メモリ負荷）**: `sync_metadata` / 写真同期準備で全写真 `dataUrl` を不要ロードしない軽量メタ読込（`R-M3`）、サンプル入りバックアップ復元時の `pendingBackupRestoreAt` 残留解消（`R-S9`）、`clearAll()` 後の `SyncSection` / `syncConfig` 状態整合（`R-M1`）、`useSyncInProgress` 導入による自動同期中と破壊的操作／空端末復元の排他保護（`R-M2`）、復元確認時の削除済み写真除外カウント（`R-S8`）、詳細ギャラリー代表表示初期位置（`R-M4`）および本数調整編集中リセット防止（`R-S3`）を実施した（`docs/archive/audit-fix-package1-design.md`）。
  - **修正パッケージ 2（Gemini 相談プロンプト最適化）**: 正確さ原則・4 部構成・購入価格分離・取り込み JSON 後方互換を維持したまま、JSON 抽出堅牢化と数値単位文字列の警告付き正規化・登録プロンプト軽量化・7 本超過時先頭 6 本部分取り込み（`C-S2`, `C-M2`, `C-S3`）、解説修正プロンプトの対象外セクション・既知 URL エコー削減と部分 `null` 救済（`C-M3`）、相場再推定の失敗形式・`fetchedDate` 削減（`C-S1`）、食事ペアリング相談の 60 グループ閾値・未開封要約抑制・45 字制限・重複排除（`C-M1`, `C-N1`）および構造ベーステスト置換（`C-Dev-S1`）を完了した（`docs/archive/audit-fix-package2-design.md`）。
- **関連 PR**: PR #68（`0deaa38`）, PR #69（`640edce`）〜PR #72（`a8780f3`）, PR #73（`e208a52`）〜PR #76（`739354e`）

### DEC-018（2026-12-03）: 2026-12-02 全体監査 修正パッケージ 3・4 の完了

- **背景**: 2026-12-02 全体監査の残件（ドキュメント正本同期および堅牢化・バンドル軽量化・重複整理）を、リスク境界に基づきゲート別に分割実施する必要があった（`docs/archive/audit-fix-package4-design.md`）。
- **採用方針**:
  - **修正パッケージ 3（ドキュメント同期）**: 正本設計書・要件・運用手順・判断ログ・過去設計書ステータスを `main`（PR #54〜#67 完了時点）へ現行化した。
  - **修正パッケージ 4（リスク境界ベース 6 PR）**: Phase 1 受信ボトルの `validateBottleRecord` fail-closed 検証（`R-S1`）、全 `readwrite` トランザクションの `runReadWriteTx` ロールバック統一（`R-S4`）、`executeFullSyncInternal` の Phase 1〜4 分割（`R-S6`）、`sampleMeta.ts` 分離と `sampleData.ts` 動的 `import()`（`R-S2`）、`geminiParser.ts` 分離・ドメイン共通化・`gas/**/*.gs` の ESLint 対象化（`R-S6`, `R-S7`, `R-N1`, `R-N2`）、UI 日付入力共通化・流用検索の属性対応・`useSupplementaryPhotos` / `resolvePhotosWithCache` 集約（`R-S5`, `R-S7`, `R-N1`, `R-N3`）を完了した。
- **関連 PR**: PR #77（`431b37f`）, PR #78（`154658a`）, PR #79（`de0ce33`）, PR #80（`07a44a5`）, PR #82（`6f10088`）, PR #83（`8fd3ec3`）, PR #84（`2515414`）, PR #85（`744a2b6`）

### DEC-019（2026-12-03）: Opus 5.5 再監査 3 件対応・脅威モデル境界・GAS `@11` デプロイ

- **背景**: Opus 5.5 による再監査で特定された ①他端末の写真アップロード未完了時の写真消失連鎖（新規 2）、②単一要求単位の大量削除ガードを分割実行で迂回できる脆弱性（M5 残件）、③正規のまとめ削除・古いバックアップ復元で大量削除ガードが解除できない運用課題（新規 1）を、現行プロトコル・`DB_VERSION = 1`・既存シートスキーマとの完全互換を保ったまま解消する必要があった（`docs/archive/opus-reaudit-fixes-design.md`）。
- **採用方針**:
  - **未到着写真参照の退避・合流（新規 2）**: ローカル `bottles.photoIds` に実体なし ID を残すと既存 M4 契約やフォーム／一覧読み込みが崩れるため、ローカル `bottles` は実在写真のみを保持しつつ、除外した未到着写真参照を IndexedDB `meta.pendingRemotePhotos` へ原子的に退避（S2 保護時も維持）し、Phase 1 送信直前に `!b.deleted` ボトルへ合流する方式＋詳細／編集画面での保護案内バナーを採用した。
  - **24 時間累積削除ガード（M5 残件）**: 既存 `SyncMeta` シートにキー `'deletionWindowLog'` を追加し、24 時間スライディングウィンドウで累積全消去（G1）・累積過半数（G2、初期有効本数ベースライン固定で分母縮小・水増しを無効化）・24 時間ボトル削除上限 20 本（G3）・24 時間 Drive ゴミ箱移動上限 20 件（G4）を `withScriptLock` 内で検査する。ログ破損時は `CORRUPTED_SHEET_DATA` で停止し、ログ書き込みはシート確定前に fail-closed で実行する順序とした。
  - **`MASS_DELETE_OVERRIDE` ワンタイム一時許可（新規 1）**: 合言葉のみを持つ攻撃者に利用させないため、`DEC-001` 方針を維持してリクエスト内単純バイパスフラグは採用せず、Google アカウント所有者のみが編集できる GAS スクリプトプロパティ `MASS_DELETE_OVERRIDE`（`<token>|<expiresAtIso>`、最小トークン長 16 文字・最大 TTL 60 分・定数時間比較）＋クライアント側 UI 経由のインメモリ専用トークン（自動同期非送信、`finally` で即破棄）を採用した。GAS 側は `deletionWindowLog` のリセット書き込み成功確認後にプロパティを 1 回限り自動消費する。
  - **本番 GAS デプロイ `@11`**: マニフェスト差分ゼロ（`webapp` 設定一致）を確認した上で既存デプロイ URL 不変のまま `@10` → `@11` へ更新し、fail-closed 疎通を確認した。
- **不採用とした代替案・脅威モデル境界**:
  - `bottles.photoIds` への未到着写真 ID 直接混入は既存 M4 契約および UI 整合を壊すため不採用。
  - 一時許可のトークン値を `SyncMeta` シートやクライアント永続ストレージ（`localStorage` / IndexedDB）へ保存する案はシート履歴残留・XSS／端末残留リスクのため不採用。
  - なお、署名なし LWW の構造的限界である「`+24h` 以内の未来日時による内容上書き改ざん」および「24 時間ウィンドウを跨ぐ超低速な分割削除」は、予防（Cloudflare Access・合言葉秘匿）と事後復旧（Sheets 変更履歴・Drive ゴミ箱 30 日保持・ローカルバックアップ・`docs/step4-operations.md` §6.5 合言葉ローテーション）の責務境界として明示的に位置づけた。
- **関連 PR / デプロイ**: PR #81（`af51abe`）, PR #86（`7d6019c`）, PR #87（`b2ac75c`）, PR #88（`554d6b7`）, PR #89（`558e7a3`）, PR #90（`5faab66`）, 本番 GAS デプロイ `@11`

### DEC-020（2026-12-18）: 実機確認原則不要化と自動検証・視覚証跡・E2E 整備

- **背景**: 毎回の PR ごとにスマホ・ブラウザでの手動実機確認を必須としていたため確認負荷が高く、また Preview 環境が本番 GAS を共有していることから安易な Preview 確認は本番データ汚染リスクを伴っていた。
- **採用方針**:
  - **チェックリスト正本化と条件付き実機確認（PR1）**: [docs/verification-checklist.md](verification-checklist.md) を新設し、通常 PR は実機確認不要、Cloudflare Access / Functions / `_headers` / GAS / Service Worker / 実機画像入力・OS 固有動作の変更時のみ条件付きで確認する運用へ改定。合わせて `docs/step4-operations.md` §6.7 に Preview の本番 GAS 共有に伴う厳守ルールを明文化した。
  - **Playwright 視覚証跡の PR 固定コメント添付（PR2）**: 公開リポジトリでの権限昇格を防ぐため、1 ワークフロー内 2 ジョブ分離（`capture`: `contents: read`＋`persist-credentials: false`、`comment`: `needs: capture`・`pull-requests: write`・同一リポジトリ PR 限定・PR コード非 checkout）および固定スキーマ＋許可リスト無害化（PNG マジックバイト検証・自由テキスト非転記）を導入した。
  - **Functions JWT・`_headers` 静的/結合検証（PR3a）**: `tests/syncConfigFunction.test.ts` でメモリ内一時 RSA 鍵ペアによる RS256 実署名・fail-closed・`exp/nbf/iss/aud`・`no-store` を検証し、`scripts/verify-data.ts` と `tests/securityHeaders.test.ts` で `public/_headers` および `dist/_headers` の必須ヘッダを機械検査化した。
  - **Playwright 主要フロー E2E テスト（PR3b）**: データ形式・同期・GAS・本番認証を変更せず、主要コレクション操作・クリップボード＆Gemini 往復・合成 EXIF JPEG による Canvas EXIF 除去検証・RFC 2606 `.invalid` モック GAS での低頻度自動同期結合テストを `e2e/` へ実装し、外部通信全遮断で CI 実行する体制とした。あわせて E2E 検証で判明した `src/App.tsx` の `BottleDetailModal` と `ReferencePriceEstimateModal` 間の React `key` 衝突（同一ボトル ID が同一親要素配下で重複し相場再推定保存時に詳細モーダルの幽霊 DOM が残存する不具合）を `reference-price-` プレフィックス付与で解消した。
- **不採用とした代替案**:
  - 本番コードへ E2E 専用の認証バイパスやテスト分岐を入れる案（本番セキュリティ境界・実動作との乖離を招くため不採用）。
  - Preview URL へ自動 E2E を向ける案（本番 GAS を共有しておりデータ汚染の危険があるため、ローカル `vite preview` ＋外部通信遮断に限定）。
- **関連 PR**: PR #107（`c937503`）, PR #108（`424b449`）, PR #109（`d834858`）, PR3b（Playwright 主要フロー UI テスト）

### DEC-021（2026-12-23）: Dependabot 導入（`npm` / `github-actions` 週次更新・自動マージ禁止・CI HTTP 403 対応）

- **背景**: 依存関係と GitHub Actions の更新 PR を自動で受け取れる運用を整える一方、既存の標準検証・Playwright E2E・視覚証跡の 2 ジョブ権限分離を弱めず、自動マージも行わない制約を満たす必要があった。
- **採用方針**:
  - `.github/dependabot.yml` を追加し、`npm`（週次・月曜 09:00 JST・上限 3・`minor`/`patch` 4 グループ化・`idb` および `major` は個別 PR・`typescript` の `major` は `typescript-eslint` の制約により `ignore`）と `github-actions`（週次・月曜 09:30 JST・上限 3・個別 PR）を構成する。TypeScript 7 への更新は `typescript-eslint` の制約解除後に計画的対応とする TODO とする。
  - `verify.yml`（`main` push 非キャンセル）と `visual-evidence.yml` に PR 単位の `concurrency` を追加し、`visual-evidence.yml` の `comment` ジョブは `sanitizeManifestAndBuildComment` の厳格検証を維持したまま常に Job Summary へ出力し、Dependabot 発 PR 等の read-only `GITHUB_TOKEN` に起因する HTTP `403`（`Resource not accessible by integration`）時のみ PR コメント投稿・更新をスキップして正常終了する（rate limit 等のその他 `403` および `403` 以外は再送出）。
  - 既存の `allow_auto_merge: false` および Actions 権限（`read`・PR 作成/承認 OFF）を維持し、Dependabot PR は PR 本文チェックリスト記入対象外・CI 通過と差分確認後の手動マージとする（運用手順・GitHub UI 設定チェックリスト・将来機械チェック導入時の fail-closed 免除基準を `docs/step4-operations.md` §6.8 へ集約）。
- **不採用とした代替案**:
  - `pull_request_target` による書き込みトークン付与案（公開リポジトリでの権限昇格リスクを伴うため不採用）。
  - 自動マージワークフロー導入案（制約違反・検証確認なしでの意図せぬ破壊的更新リスクのため不採用）。
- **関連 PR**: PR #111（`c30c207`, `chore/configure-dependabot`：Dependabot 導入）
- **追記（2026-12-24）**: 実行開始時刻を月曜 `08:00` JST 開始に統一するため、`npm` を `08:00`、`github-actions` を `08:15`（いずれも `day: "monday"`, `timezone: "Asia/Tokyo"`）へ変更した（`chore/align-dependabot-schedule`）。
- **追記（2026-12-28）**: `minor`/`patch` 更新 PR が複数グループに分かれる手間を減らすため、`npm` の 4 グループ（`react` / `build-and-styling` / `lint-and-types` / `testing`）を `npm-dependencies`（`patterns: ["*"]`、`update-types: ["minor", "patch"]`）の単一グループへ統合し、`idb` を含む全 `npm` パッケージの `minor`/`patch` 更新を 1 PR にまとめる方針とした（`major` は引き続き個別 PR、`typescript` の `major` `ignore`・スケジュール・PR 上限・`github-actions` 設定は維持、`chore/consolidate-dependabot-npm-group`）。

### DEC-022（2026-12-28）: 「食事に合うお酒を相談」における Gemini API 直接呼び出し方針の限定緩和

- **背景**: 食事ペアリング相談のたびにプロンプトをコピーして外部 Gemini アプリへ往復する手間を減らすため、無料枠の Gemini API をアプリ内から直接呼び出せるようにしたいニーズが生じた。一方で、既存の「外部 LLM API 直呼び出し禁止」（`AGENTS.md` §1・`DEC-011`）と、在庫データ・同期・バックアップからの API キー完全分離を維持する必要がある。
- **採用方針**:
  - **最小許可（許可リスト方式）**: 全面解除ではなく、**「食事に合うお酒を相談」機能のみ**、ユーザー端末に設定した Gemini API キーによるブラウザからの `generativelanguage.googleapis.com` REST API 直接呼び出し（`fetch`、外部 SDK 不使用）を許可する。無料枠超過・エラー時のフォールバック用にプロンプトコピー方式も継続維持する。
  - **禁止維持と機械検査**: ボトル登録・一括取り込み・説明修正・相場再推定・`functions/`・`gas/`・`public/`・他社 LLM API・全 LLM SDK は引き続き禁止する。`scripts/verify-data.ts` で許可ファイル（`src/services/geminiApiService.ts` および `dist/assets/*.js` 最大 1 ファイル）以外からの参照を拒否し、`VITE_GEMINI_*` 環境変数および Google API キー形式（`<AIza...>` 39 文字相当）のリポジトリ／`dist/` 混入を検査する。
  - **キー保管の完全分離**: Gemini API キーは IndexedDB（`sake-collection-db`）ではなくブラウザの `localStorage`（`sake-collection:gemini-api-settings:v1`）にのみ保存し、バックアップ（JSON）・同期（4 フェーズ / GAS）・DB 初期化から物理分離する。通信時は URL クエリではなく `x-goog-api-key` ヘッダーで送信する。
  - **モデル選択**: 相談は頻度が低く回答品質が重要なため、利用モデルは Helium（`gemini-helium`）固定とし、モデル候補選択・カスタム入力は設けない。
  - **2 PR 分割**: PR1 で方針改定・検証ガード・設定/API/整形基盤および Vitest 単体テストを導入し（既存 UI 挙動不変）、PR2 で相談モーダル方式切替・設定 UI・フォールバック導線・Playwright E2E を実装する。
- **不採用とした代替案**:
  - Pages Functions / GAS を経由するプロキシ案（サーバー側への API キー預託・課金/クォータ境界・運用複雑性が増えるため不採用）。
  - 外部 LLM 禁止ルールの全面解除や `@google/genai` SDK 導入（バンドル増・権限境界拡大を避けるため不採用）。
  - IndexedDB `meta` ストア（`syncConfig` と同居）への保存（将来的なストア走査や誤エクスポート・`clearDatabase()` との結合を避け、同期・バックアップ非混入を構造上徹底するため `localStorage` を採用）。
- **制約・トレードオフ**: 端末ごとに API キー設定が必要であり、ブラウザ→Gemini API 間の CORS・実無料枠挙動は初回導入時のみ実環境での確認（1 回）を要する。また `localStorage` 保存値は同一オリジン上の JS から参照可能なため、既存のセキュリティヘッダ・外部スクリプト非導入・エラー出力時キーサニタイズを維持する。
- **関連 PR**: PR1 `feat/food-pairing-gemini-api-foundation`（基盤・方針改定）、PR2 #118（`213aa72`：UI・フォールバック・E2E）

### DEC-023（2026-12-28）: 登録（写真付き）および相場目安再推定への Gemini API 対応拡張（Web 検索グラウンディング・呼び出し元許可リスト）

- **背景**: `DEC-022` で導入した食事相談向け Gemini API 基盤（`gemini-helium` 固定・`localStorage` 分離・許可リスト方式）の実キー接続テスト成功を受け、登録用 Gemini 相談（単体・複数本一括）および相場目安再推定にもアプリ内 Gemini API 実行を追加したいニーズが生じた。両機能はいずれも Web 検索の裏付けが前提であり、登録機能は写真入力（EXIF 除去済み）も伴う。
- **採用方針**:
  - **許可範囲の限定拡張**: `generativelanguage.googleapis.com` への直接通信（`src/services/geminiApiService.ts` 単一ファイル集約・`gemini-helium` 固定）の許可対象に、「ボトル登録・一括取り込み（写真付き・Web 検索グラウンディング）」と「相場目安の再推定（Web 検索グラウンディング）」を追加する。説明修正（`ExplanationCorrectionModal.tsx`）・Pages Functions・GAS・Service Worker・他社 LLM API・外部 LLM SDK は引き続き禁止する。
  - **呼び出し元許可リストの機械検査**: `scripts/verify-data.ts` に `ALLOWED_GEMINI_API_CALLERS`（`FoodPairingConsultModal.tsx`・`GeminiApiSettingsPanel.tsx`・`GeminiConsultSection.tsx`・`ReferencePriceEstimateModal.tsx`）を新設し、それ以外のソースモジュールからの `geminiApiService` 参照を遮断する。
  - **写真送信（`inlineData`）**: 既存 `PhotoRecord`（長辺 1600px・JPEG 0.82・EXIF 除去済み）から `image/jpeg` / `image/webp` の Base64 を抽出してインライン送信する（単体は最大 3 枚、複数本一括は `cropBox` 座標整合のため 1 枚固定、合計 Base64 サイズ上限 8 MiB）。
  - **Web 検索グラウンディングとフォールバック**: 登録・相場再推定 API 呼び出しでは常に `tools: [{ googleSearch: {} }]` を付与し、`responseMimeType: "application/json"` は併用しない。無料枠等で検索グラウンディングが拒否された場合も**検索オフでの黙殺リトライ・自動再送は行わず**、`grounding_unavailable` エラーとしてプロンプトコピー方式へフォールバックさせる。`groundingMetadata` は画面メモリ上での一時表示のみとし、IndexedDB・バックアップ・同期には保存しない（出典 URL は `isValidHttpUrl` で検証し、`searchEntryPoint` 生 HTML は親 DOM へ直接挿入しない前提で UI 側を設計）。
  - **3 PR 分割**: PR-A（基盤・ポリシー・検証ガード・単体テスト、UI 変更なし）→ PR-B（相場再推定 UI・設定パネル・E2E）→ PR-C（登録 UI・写真送信・一括取り込み連携・E2E）の 3 段階で実装・レビューする。
- **不採用とした代替案**:
  - 検索グラウンディング拒否時に自動で検索オフ再送する案（相場や産地・蔵元のハルシネーションを招き、自動リトライ禁止方針にも反するため不採用）。
  - 説明修正フロー（URL 指定）を同時に API 化する案（今回のスコープ外とし、許可範囲拡大を最小限に抑えるため不採用）。
  - Gemini Files API を用いた写真アップロード案（外部ストレージに画像を一時残置せず、`inlineData` 送信で完結させる方が単純かつプライバシー上安全なため不採用）。
- **制約・トレードオフ**: `gemini-helium` での `googleSearch` ツールの無料枠利用可否は PR-A 実装後の実キー疎通スパイクで確認する。無料枠で利用不可の場合はエラー（`grounding_unavailable` / `quota_exceeded`）からプロンプトコピー方式へフォールバックする設計で吸収する。
- **関連 PR**: PR-A #120（`a74a839`：基盤・検証ガード・単体テスト）、PR-B #121（`eedc785`：相場再推定 UI）、PR-C #122（`ef0a56d`：登録 UI）
- **追記（2026-12-28・実キー確認結果と UI ゲート運用）**: 実キーでの動作確認により、`gemini-helium` の無料枠では Google Search グラウンディングが利用不可であることが判明したため、登録・相場再推定はプロンプトコピー方式での運用へ切り替えた。API 基盤コード（`geminiApiService.ts`・呼び出し元許可リスト・単体テスト）は削除せず残し、`src/storage/geminiSettingsStorage.ts` の単一フラグ `ENABLE_GROUNDED_GEMINI_API_UI = false` で両機能の API タブ／ボタンのみを非表示・コピー方式固定とした（食事相談 API はそのまま維持）。将来 Tier 1 キー等で利用可能になった際は同フラグを有効化するだけで復帰できる構成を保つ。

### DEC-024（2026-12-28）: Cloudflare Pages Functions プロキシ（`/api/gemini`）移行と `localStorage` BYOK 廃止（案 B）

- **背景**: `DEC-022` / `DEC-023` のブラウザ直接呼び出し（`localStorage` BYOK）では端末ごとの手動キー入力・漏洩リスク・将来 Tier 1 課金キー差し替え時の運用負荷が課題となっていたため、API キーをサーバー側 Secret へ集約する `/api/gemini` プロキシ移行を決定した（設計書: `docs/gemini-proxy-design.md`）。
- **採用方針**:
  - **Access JWT 検証の共通化と `/api/gemini` 新設（PR-1）**: `functions/_lib/accessJwt.ts` へ RS256 検証を抽出し、`functions/api/gemini.ts` を追加。`SAKE_GEMINI_API_KEY` は Production Secrets のみ（Preview 未設定＝`503 proxy_unconfigured` fail-closed）、案 B 時点の有効アクションは `food_pairing` のみ（他は `403 action_disabled`）、モデル `gemini-helium` 固定・`tools` / `generationConfig` クライアント指定無視・`x-goog-api-key` ヘッダー送信・chunked 対応ストリーム上限（256 KiB）・全応答 `Cache-Control: no-store`。
  - **クライアント移行・BYOK 廃止・ガード引き締め（PR-2）**: `src/services/geminiApiService.ts` を `/api/gemini` 呼び出し専用へ切替え、`localStorage` BYOK 保存・キー入力 UI を廃止。既存端末に残留する旧キー `sake-collection:gemini-api-settings:v1` は起動時・読込時に `purgeLegacyGeminiApiKeyStorage()` で自動消去し、非秘匿 UI 設定 `sake-collection:gemini-ui-prefs:v1`（`preferredMode` のみ）へ分離した。
  - **休眠呼び出し切り離しと呼び出し元許可リスト 2 区分化**: `GeminiConsultSection.tsx` / `ReferencePriceEstimateModal.tsx` から `geminiApiService.ts` への参照を切り離し、`scripts/verify-data.ts` で `ALLOWED_GEMINI_API_SOURCE_FILES` を `functions/api/gemini.ts` のみ・`MAX_ALLOWED_GEMINI_DIST_FILES = 0`・`ALLOWED_GEMINI_API_EXECUTE_CALLERS` / `ALLOWED_GEMINI_API_STATUS_CALLERS` のシンボル単位検査へ引き締めた。
- **制約・トレードオフ**: 案 B では引き続き無料枠のため登録・相場再推定はコピー方式運用とする。将来 Tier 1 キー（案 C）へ移行する際は Production Secret 差し替え＋サーバー側許可解放＋クライアント側許可リスト追加で最小差分移行可能。
- **関連 PR**: PR-0 #124（`756215c`：設計書）、PR-1 #125（`2bc967b`：サーバー側基盤）、PR-2 #126（`d99296c`：クライアント移行・BYOK 廃止・ガード引き締め）

### DEC-025（2026-12-30）: Web 検索必須ケースの有料 Gemini API（Tier 1＋Google 検索グラウンディング）2 キー物理分離対応

- **背景**: 食事相談（`food_pairing`）は無料枠キーでプロキシ稼働済みだが、Web 検索の裏付けが必要なボトル登録（`bottle_registration`）と相場目安再推定（`reference_price`）は無料枠で Google Search Grounding が利用できないためコピー方式運用のままだった。食事相談を無料枠のまま維持しつつ、Web 検索必須ケースのみ有料 Tier 1 キーでアプリ内実行できるようにする設計を採用した（設計書: `docs/gemini-paid-grounded-api-design.md`）。
- **採用方針**:
  - **対象線引き**: `reference_price` と `bottle_registration` のみ有料 Tier 1 化。`food_pairing` は無料枠キー維持（契約不変）。URL 指定の説明修正（`ExplanationCorrectionModal`）は `urlContext`・サーバー側 SSRF／トークン上限の再評価が必要なため Phase 1 対象外（コピー方式専用維持）。
  - **2 キー物理分離とキルスイッチ**: 無料プロジェクト `SAKE_GEMINI_API_KEY` と有料 Tier 1 プロジェクト `SAKE_GEMINI_PAID_API_KEY`＋`SAKE_GEMINI_ENABLE_GROUNDING="true"` に物理分離。相互フォールバック禁止、同一キー誤設定時は `503 paid_proxy_unconfigured` fail-closed、Preview はすべて未設定。
  - **多層防御による費用上限**: Google Cloud 側 RPD/RPM クォータ引き下げ（物理上限）＋予算アラート＋キルスイッチ＋プロキシ側のアクション別ストリーム上限（`X-Sake-Gemini-Action: bottle_registration`＋有効時のみ 10 MiB、テキスト系 256 KiB）・`maxOutputTokens` 固定（4,096 / 8,192）・自動リトライ禁止・検索なし黙殺再送禁止・有料専用 Isolate 内バースト抑止（60s あたり 6 回）。
  - **動的 UI 制御・非永続化・隔離**: 静的フラグ `ENABLE_GROUNDED_GEMINI_API_UI` を廃止し `GET /api/gemini` の `enabledActions` を単一正本化。全失敗系で 1 タップ「プロンプトをコピーして切替」を常設し、自動保存は禁止。`groundingMetadata` は画面メモリ上の一時表示のみ（DB/バックアップ非保存）、`searchEntryPoint` は `iframe sandbox="allow-popups"`（`allow-popups-to-escape-sandbox` 不使用）に隔離。
  - **許可リスト精緻化**: `scripts/verify-data.ts` をファイル×許可シンボル単位マップ `ALLOWED_GEMINI_API_CALLER_SYMBOLS` へ強化し、`FoodPairingConsultModal` / `ReferencePriceEstimateModal` / `GeminiConsultSection` / `GeminiApiSettingsPanel` 間のクロスアクション参照を機械遮断。
- **関連 PR**: PR-0 #128（`06fd090`：設計書）、PR-1 #129（`7c0e812`：サーバー 2 キー分離・プロキシ拡張）、PR-2 #130（`72b5112`：相場再推定 UI・2 系統ステータスカード）、PR-3（`feat/gemini-paid-registration-ui`：登録/一括取り込み UI・静的フラグ整理・E2E・正本文書現行化）



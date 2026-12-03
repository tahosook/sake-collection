# Opus 5.5 再監査 指摘 3 件 修正設計書

- **作成日**: 2026-12-03
- **ステータス**: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）
- **対象ベースライン**: `main`（`07a44a5`、第 4 パッケージ PR 1・PR 2 マージ時点）／ 本番デプロイ済み GAS（`@10`）
- **参照正本**: [AGENTS.md](../../AGENTS.md) ／ [全体設計書](../architecture.md) ／ [要件定義書](../requirements.md) ／ [公開・運用手順書](../step4-operations.md) ／ [全体点検修正 設計書](audit-fixes-design.md)
- **開発ゲート区分（`AGENTS.md` §4）**: PR 1・PR 3・PR 4・PR 5＝**重**（同期・保存・GAS に触れるため単独 PR＋2 者レビュー必須）、PR 2＝**中**（UI 表示案内のみ。ChatGPT レビュー必須・再レビュー 1 回まで）

---

## 0. 目的・対象 3 件・不変条件・互換性方針

### 0.1 目的と対象 3 件

Opus 5.5 による再監査で特定されコード照合が完了した、同期のデータ保護およびセキュリティ防御に関わる以下の **3 件** について、現行の本番アプリおよび現行デプロイ済み GAS（`@10`）との互換性を維持したまま根本解消するための詳細設計・移行手順・PR 分割案・回帰テスト方針を定める。

| # | 指摘 ID | 事象の要約 | 現行コード上の根拠箇所 | 割当 PR |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **新規 2（写真消失の連鎖）** | 端末 A の写真アップロード未完了（`driveFileId === null`）の状態で端末 B が同期すると、端末 B のローカルで M4 の参照除外が起きて `photoIds` が空になる。その後、利用者が端末 B でそのボトルを編集すると新しい `updatedAt` で GAS の LWW に勝ち、GAS の写真正規化が写真を `deleted = true` 扱いにして Drive のゴミ箱へ送り全端末から写真が消える。端末 B の画面には写真が見えないため利用者は気付けない。 | `src/storage/syncStorage.ts:132-153`（M4 参照除外）、`src/services/syncService.ts:530-565`、`gas/Code.gs:1107-1119, 1173-1247`、`src/components/{BottleDetailModal,BottleFormModal}.tsx` | **PR 1**（同期・保存コア）＋ **PR 2**（UI 案内） |
| **2** | **M5 の残件（分割による全消去）** | `checkMassDeleteGuard` が 1 リクエスト単位の判定であるため、合言葉が漏洩した攻撃者が上限未満（例：数本ずつ）に分割して複数回 `sync_metadata` を送ることで、過半数ガード・全消去ガード・Drive ゴミ箱 20 件上限をすり抜けて全消去を完遂できる。 | `gas/Code.gs:28-31, 520-578, 1187-1191` | **PR 3**（GAS 24 時間累積ガード） |
| **3** | **新規 1（大量削除ガードが正規操作を止める）** | 大量削除ガード（全消去・過半数・ゴミ箱移動 20 件超、および M5 残件対応で追加される累積ガード）が正規のまとめ削除や古いバックアップ復元でも発動し、同期が止まり続ける。合言葉漏洩時の防御を弱めずに、所有者本人が案内付きで正規に迂回できる手段がない。 | `gas/Code.gs:520-578, 1187-1191`、`src/services/syncService.ts:541-545`、`src/components/SyncSection.tsx:164-219`、`docs/step4-operations.md` §6.6 | **PR 4**（GAS 一時許可機構）＋ **PR 5**（クライアント UI＋運用手順） |

### 0.2 絶対に維持すべき不変条件（変更禁止事項）

1. **既存プロトコル・データ形式との双方向互換（現行アプリ × `@10` 互換）**:
   - 4 フェーズ同期プロトコル（`ping` / `sync_metadata` / `upload_photo` / `download_photos`）の既存リクエスト／レスポンスの必須フィールド・型・意味を変えない。追加フィールドはすべて **オプショナル** とし、未指定時は現行と完全同一に動作する。
   - IndexedDB（`DB_NAME = 'sake-collection-db'`、`DB_VERSION = 1`、`bottles` / `photos` / `meta` の 3 ストア）および Google Sheets（`Bottles` / `Photos` / `SyncMeta` の 3 シートと各列ヘッダー）のスキーマを変えない。新規の永続状態は既存の汎用 KV ストア／シート（IndexedDB `meta` ストア、`SyncMeta` シート、GAS スクリプトプロパティ）の新キー追加のみで実現する。
   - `BottleRecord` / `PhotoRecord` / `BackupData` / `PhotoSyncMeta` の永続化データ構造を変えない。
2. **セキュリティ境界と大量削除ガードの目的の維持**:
   - 合言葉（`SYNC_PASSPHRASE`）だけを持つ攻撃者が、新規 1 の迂回手段を**絶対に利用できない**構造にする（クライアント送信の単純フラグ `force: true` 等は一切採用しない）。
   - Cloudflare Access（画面側境界）と GAS 合言葉認証（データ側境界）は独立した境界として混同しない。
   - 新規の外部依存・外部 LLM API 呼び出しを追加しない。
3. **プライバシー・品質ゲート**:
   - 公開リポジトリ原則（`AGENTS.md` §6）に従い、実データの件数・ID・URL・合言葉・メールアドレスを一切記載しない。
   - 各 PR 単位で `npm run verify`（全 6 ステップ）exit 0、抑制コメント・明示的 `any` ゼロ、恒常テストはロジック対象（UI ソース文字列テスト不可）を厳守する。

### 0.3 設計で扱う範囲と扱わない範囲（脅威モデルと限界の明記）

| 区分 | 脅威・事象 | 本設計での扱い | 根拠・対策方針 |
| :--- | :--- | :--- | :--- |
| **扱う範囲** | 端末 A の写真アップロード未完了後に端末 B が編集・同期することで起きる写真消失連鎖 | **本設計で遮断（PR 1・PR 2）** | クライアント側 `meta.pendingRemotePhotos` 退避＋Phase 1 送信時合流により、未到着写真参照を保持したまま LWW 同期し、詳細・編集画面でも未到着枚数を通知する。 |
| **扱う範囲** | 合言葉漏洩時の「単一要求」および「24 時間以内の分割要求」による大量削除・全消去・Drive 写真大量ゴミ箱移動（偽装ボトル追加による分母水増し・ボトル未削除の写真剥がし分割を含む） | **本設計で阻止（PR 3）** | 現行の単一要求ガードに加え、`SyncMeta` の 24 時間スライディングウィンドウ累積ガード（累積全消去・累積過半数・24 時間ボトル削除絶対上限・24 時間 Drive ゴミ箱絶対上限）で阻止する。 |
| **扱う範囲** | 正規のまとめ削除や古いバックアップ復元で大量削除ガードが発動した際の復旧・迂回 | **本設計で提供（PR 4・PR 5）** | Google アカウント所有者のみが編集可能な GAS スクリプトプロパティ `MASS_DELETE_OVERRIDE`（ランダムトークン＋短時間有効期限＋1 回限り自動消去）とアプリ内ガイド付き UI で安全に迂回可能にする。 |
| **扱わない範囲（構造的限界）** | **`+24h` 以内の未来日時（`FUTURE_TIMESTAMP_SKEW_MS` 以内）を指定した既存レコードの内容上書き（銘柄名・メモ・属性・状態等の改ざん）** | **本設計のスコープ外（署名なし LWW の構造的限界）** | 現行の同期プロトコルは端末ごとの暗号署名（非対称鍵署名）を持たない LWW であり、有効な合言葉と妥当なスキーマ・`+24h` 以内の `updatedAt` を持つ内容更新は正規端末の編集とサーバー側で本質的に区別できない。対策は予防（Access 保護・合言葉秘匿）と事後復旧（Sheets 変更履歴・ローカル JSON バックアップ復元・[docs/step4-operations.md](../step4-operations.md) §6.5 合言葉ローテーション）に委ねる。 |
| **扱わない範囲（運用トレードオフ）** | **24 時間ウィンドウを跨いだ超低速な長期削除（例：24 時間ごとに上限未満ずつ数日〜数週間かけて削除）** | **本設計のスコープ外（時間稼ぎ＋事後復旧モデル）** | 24 時間ウィンドウの目的は自動化スクリプトによる瞬時全消去を阻止し、所有者が通常利用・同期確認で異変に気付いて合言葉をローテーションし、Sheets 変更履歴・Drive ゴミ箱（30 日保持）から復旧できる時間的猶予を確保すること。無期限上限にすると長期の通常運用が停止するため採用しない。 |
| **扱わない範囲（前提外）** | 合言葉と Google アカウント（GAS 編集権限）の双方が同時に侵害されたケース | **本設計のスコープ外** | Google アカウント自体の侵害時は Sheets / Drive / GAS の全権限が奪われるため、Google アカウント側の 2 段階認証・パスキー保護の領域とする。 |
| **扱わない範囲（移行過渡期）** | 本修正適用前の旧バージョン PWA が残る端末から、写真未到着ボトルを編集・同期した場合 | **クライアント更新により移行解消** | GAS 側だけでは「元端末が未同期写真を意図的に外した操作」と「旧端末 B が M4 除外後に編集した操作」を完全に区別できないため、Cloudflare Pages 公開後の各端末 PWA 更新で解消する（§0.4 移行手順参照）。 |

### 0.4 互換性マトリクスとゼロダウンタイム移行手順

| クライアント ＼ サーバー | 現行デプロイ済み GAS（`@10`） | 新 GAS（PR 3・PR 4 適用後） |
| :--- | :--- | :--- |
| **現行本番アプリ（未更新）** | 現行どおり動作 | **完全互換**。`massDeleteOverrideToken` 未指定＝通常ガード＋24 時間累積ガードが即座に有効化。`SyncMeta` の新キー `deletionWindowLog` はクライアントへ返却されないため影響ゼロ。 |
| **新アプリ（PR 1・2・5 適用後）** | **完全互換**。新規 2（未到着写真の保護・UI 案内）は `@10` のまま即座に機能。通常同期 JSON は `@10` と完全同一。万一 `@10` へ `massDeleteOverrideToken` を送っても `@10` は未知プロパティを無視し fail-closed（`MASS_DELETE_BLOCKED` のまま安全側）。 | **全 3 件が完全機能**。写真消失連鎖遮断・24 時間累積削除ガード・一時許可付き正規迂回がすべて協調動作する。 |

#### 推奨デプロイ・移行順序
1. **ステップ 1（クライアント先行可）**: PR 1・PR 2（新規 2：写真消失連鎖遮断＋UI 案内）をマージ → Cloudflare Pages へ自動デプロイ。GAS `@10` のまま即座に写真消失連鎖が遮断される。
2. **ステップ 2（GAS 更新）**: PR 3（M5 残件：24 時間累積ガード）→ PR 4（新規 1：GAS 一時許可機構）をマージ → [docs/step4-operations.md](../step4-operations.md) §6.4 に従い `clasp push` / `clasp deploy` で本番 GAS を更新し、疎通確認を実施（現行アプリ・新アプリ双方と完全互換）。
3. **ステップ 3（クライアント UI＋運用手順）**: PR 5（新規 1：一時許可 UI＋`step4-operations.md` 更新）をマージ → Cloudflare Pages へ自動デプロイ。

---

## 1. PR 分割案・実施順序・依存関係（リスク境界ベース）

リスクの境界に従い、**同期・保存・GAS に触れる変更はすべて単独 PR（ゲート：重）** とし、UI の表示案内のみをゲート **中** の独立 PR へ分離する（全 5 PR）。

```mermaid
flowchart LR
  PR1["PR 1（単独・重）\n新規 2 コア\nmeta.pendingRemotePhotos\n退避＋送信時合流"]
  PR2["PR 2（単独・中）\n新規 2 UI 案内\n詳細・編集画面の\n未到着写真通知"]
  PR3["PR 3（単独・重）\nM5 残件（GAS のみ）\n24 時間スライディング\n累積削除ガード"]
  PR4["PR 4（単独・重）\n新規 1（GAS のみ）\nMASS_DELETE_OVERRIDE\nワンタイム一時許可"]
  PR5["PR 5（単独・重）\n新規 1（クライアント＋手順）\nエラー判別・一時許可 UI・\nstep4-operations 更新"]

  PR1 -->|"pendingRemotePhotos 読出"| PR2
  PR3 -->|"gas/Code.gs ガード共通"| PR4
  PR4 -->|"GAS 仕様確定後"| PR5
```

| 順序 | PR | リスク境界 | 対象指摘 | 主な変更ファイル（予定） | 依存関係 | ゲート（`AGENTS.md` §4） |
| :-: | :--- | :--- | :--- | :--- | :--- | :---: |
| **1** | **PR 1** | クライアント同期・保存コア ※単独 | **新規 2（コア）** | `src/storage/{syncStorage,bottleStore,backupStorage,db}.ts`, `src/services/syncService.ts`, `tests/{syncService,storage}.test.ts` | なし（起点 PR。GAS・UI 非接触） | **重**（2 者レビュー必須） |
| **2** | **PR 2** | UI 表示案内のみ ※単独 | **新規 2（UI）** | `src/storage/useCollection.ts`, `src/components/{BottleDetailModal,BottleFormModal,PhotoManagerSection}.tsx`, `src/App.tsx` | **PR 1 必須依存**（`getPendingRemotePhotos` 利用） | **中**（ChatGPT レビュー必須・再レビュー 1 回まで） |
| **3** | **PR 3** | GAS 同期防御（累積ガード）※単独 | **M5 残件** | `gas/Code.gs`, `tests/gasBackend.test.ts` | なし（PR 1・2 と完全独立・ファイル非重複） | **重**（2 者レビュー必須） |
| **4** | **PR 4** | GAS 認証・ガード例外解除 ※単独 | **新規 1（GAS）** | `gas/Code.gs`, `tests/gasBackend.test.ts` | **PR 3 必須依存**（`gas/Code.gs` 競合回避＋累積ウィンドウリセット連携） | **重**（2 者レビュー必須） |
| **5** | **PR 5** | クライアント同期リクエスト拡張＋UI＋運用手順 ※単独 | **新規 1（クライアント＋手順）** | `src/types/sake.ts`（`SyncMetadataRequest` のみ）, `src/services/syncService.ts`, `src/components/SyncSection.tsx`, `tests/syncService.test.ts`, `docs/step4-operations.md` | **PR 1・PR 4 必須依存**（`syncService.ts` 競合回避＋GAS 仕様連携） | **重**（2 者レビュー必須） |

> **第 4 パッケージ残 PR（PR 3〜PR 6）との関係**: PR 3・PR 4（`gas/Code.gs` のみ）は第 4 パッケージの残 PR とファイル重複がゼロ。PR 1・PR 5 は `src/services/syncService.ts` / `src/storage/syncStorage.ts` を触るため、第 4 パッケージ PR 3（`syncService.ts` 分割）とは直列に順序調整する（データ損失防止の優先度から本設計の PR 1〜PR 5 の先行実施も可）。

---

## 2. 新規 2 詳細設計：写真消失連鎖の遮断（PR 1・PR 2）

### 2.1 根本原因と不変条件の整理

1. **事故の再現経路**:
   - 端末 A が写真 `P1` 付きボトル `B`（`updatedAt: T1`）を同期中、Phase 1 成功・Phase 2 通信断で停止 → GAS には `B(photoIds: [P1], updatedAt: T1)` と `P1(driveFileId: null, deleted: false)` が残る。
   - 端末 B が同期すると、`commitSyncResultToDb`（`src/storage/syncStorage.ts:141-148`）がローカル `photos` ストアに `P1` が存在しないため `B.photoIds = []`, `B.primaryPhotoId = null` へ除外して保存する（`updatedAt: T1` 維持）。
   - 端末 B が `B` のテキスト（メモ・価格・状態等）を編集して保存すると `B.updatedAt = T2 (> T1)`, `B.photoIds = []` になる。
   - 端末 B が同期（端末 A の `P1` アップロード前／後のどちらでも）すると、GAS の LWW で端末 B の `B(T2, photoIds: [])` が勝ち、GAS Step C（`gas/Code.gs:1110-1119`）が `P1` を `deleted = true` へ変更 → Drive アップロード済みなら `setTrashed(true)` でゴミ箱へ移動し、端末 A を含む全端末から `P1` が消失する。
2. **ローカル `bottles` ストアの既存不変条件を維持する理由**:
   - ローカル `bottles.photoIds` に実体のない `P1` を直接残すと、`BottleFormModal`（`draftPhotos` と `photoIds` の不整合）・`useCollection` / `useBottlePhotos`（毎表示時の無駄な IndexedDB 読込）・既存 M4 契約（`bottles.photoIds ⊆ photos` ストア）が崩れる。
   - したがって、**ローカル `bottles` ストアは引き続き「ローカル実在写真のみ保持」という M4 不変条件を維持しつつ、除外した未到着写真参照を IndexedDB `meta` ストアへ原子的に退避し、Phase 1 送信時に自動合流する方式**を採用する。

### 2.2 PR 1 変更仕様（同期・保存コア）

#### (1) `meta.pendingRemotePhotos` のデータ構造（`DB_VERSION = 1` 不変）
IndexedDB `meta` ストアのキー `'pendingRemotePhotos'` に以下のマップを保持する（型定義は `src/storage/syncStorage.ts` 内に配置。`src/types/sake.ts` の永続化コレクション型は変更しない）：

```ts
export interface PendingRemoteBottlePhotos {
  /** 他端末から未到着のためローカル bottles.photoIds から一時除外している写真 ID 群 */
  photoIds: string[];
  /** 除外時点でボトルの代表写真だった ID（photoIds に含まれる場合のみ非 null） */
  primaryPhotoId: string | null;
}

export type PendingRemotePhotosMap = Record<string, PendingRemoteBottlePhotos>;
```

#### (2) `commitSyncResultToDb` での原子的記録・自動解消（`src/storage/syncStorage.ts`）
`commitSyncResultToDb` の単一 `readwrite` トランザクション内で、既存の `pendingRemotePhotos` を読み出し、同期確定後の `nextPendingRemotePhotos: PendingRemotePhotosMap` を算出して `metaStore` へ保存（空オブジェクトなら `metaStore.delete('pendingRemotePhotos')`）する：

1. **通常のボトル確定時（`!fb.deleted` かつ S2 ローカル編集保護が発生していないボトル）**：
   - `cleanedPhotoIds = fb.photoIds.filter((pid) => effectivePhotoIds.has(pid))`
   - `missingPhotoIds = fb.photoIds.filter((pid) => !effectivePhotoIds.has(pid))`（重複排除）
   - `missingPhotoIds.length > 0` の場合：
     - `pendingPrimary = fb.primaryPhotoId && missingPhotoIds.includes(fb.primaryPhotoId) ? fb.primaryPhotoId : null`
     - `nextPendingRemotePhotos[fb.id] = { photoIds: missingPhotoIds, primaryPhotoId: pendingPrimary }` を記録する。
   - `missingPhotoIds.length === 0` の場合：
     - 当該ボトルの未到着写真はすべてローカルへ到着済み（またはリモート側で削除確定）のため、`nextPendingRemotePhotos` に含めない（＝自動クリア）。
2. **論理削除ボトル（`fb.deleted === true`）**：
   - `nextPendingRemotePhotos` に含めない（削除済みボトルの未到着参照は破棄）。
3. **S2（同期中ローカル編集保護）が発動したボトル（`modifiedLocallyDuringSync === true`）**：
   - 端末 B が同期実行中にローカルで `fb` を編集していた場合、`existingLocal.photoIds` はまだ未到着写真を含んでいない。ここで `existingPending[fb.id]` を消すと次回同期で未到着写真が失われる。
   - そのため、`!existingLocal.deleted` かつリモート応答側の当該ボトル `sanitizedRemote`（`!sanitizedRemote.deleted`）の `photoIds` に依然として含まれ、かつ `effectivePhotoIds` に未到着の ID 群があれば、`nextPendingRemotePhotos[fb.id]` として**維持**する（元 `existingPending[fb.id]` の ID 群と `sanitizedRemote` の未到着 ID 群の和集合から `effectivePhotoIds` 済みを除外）。
4. **読み取り API の追加（`src/storage/syncStorage.ts` ＋ `src/storage/db.ts` re-export）**：
   - `getPendingRemotePhotos(): Promise<PendingRemotePhotosMap>`（未設定・不正形式時は空オブジェクト `{}` を返す）。

#### (3) Phase 1 `sync_metadata` 送信時の自動合流（`src/services/syncService.ts`）
`executeFullSyncInternal` が Phase 1 `sync_metadata` を送信する直前に、`const pendingRemotePhotos = await getPendingRemotePhotos();` を取得し、送信専用配列 `bottlesForSync` を構築する（ローカル DB の `allBottles` 自体は書き換えない）：

- 各ボトル `b` について：
  - `b.deleted === true`、または `pendingRemotePhotos[b.id]` が存在しない場合は `b` をそのまま送る。
  - `!b.deleted` かつ `pending = pendingRemotePhotos[b.id]` が存在する場合：
    - `mergedPhotoIds = Array.from(new Set([...b.photoIds, ...pending.photoIds]))`
    - `mergedPrimaryPhotoId`: 端末 B で有効な代表写真が設定済み（`b.primaryPhotoId !== null && mergedPhotoIds.includes(b.primaryPhotoId)`）ならそれを維持し、`b.primaryPhotoId === null` の場合のみ `pending.primaryPhotoId`（`mergedPhotoIds` に含まれる場合）を復元する（なお `mergedPhotoIds.length > 0` で両方 `null` のときは `mergedPhotoIds[0]`）。
    - `{ ...b, photoIds: mergedPhotoIds, primaryPhotoId: mergedPrimaryPhotoId }` を送信ペイロードへ載せる。
- **挙動の検証（全パターン）**：
  - **パターン A（端末 B がテキスト編集 → 端末 A 復旧アップロード → 端末 B 再同期）**：端末 B は `T2` のテキスト編集＋`photoIds: [P1]` を送信 → GAS LWW で `T2` が勝ちつつ `P1` は `deleted: false` 維持 → Phase 3 で端末 B へ `P1` がダウンロードされ、`pendingRemotePhotos` 自動クリア＆テキスト編集も写真も完全保存！
  - **パターン B（端末 B がテキスト編集＆即同期 → 後から端末 A 復旧アップロード → 端末 B 再同期）**：端末 B の先行同期で `B(T2, photoIds: [P1])` が GAS へ保存され `P1` は `deleted: false` のまま生存 → 端末 A 復旧アップロード後に端末 B 再同期で `P1` 自動ダウンロード＆`pendingRemotePhotos` 自動クリア！
  - **パターン C（端末 B がテキスト編集＋新写真 `P2` 追加 → 同期）**：端末 B は `photoIds: [P2, P1]`, `primaryPhotoId: P2` で送信 → `P2` アップロード・`P1` 保護（到着後ダウンロード）の両方が成立！
  - **パターン D（端末 B がボトル自体を削除）**：`b.deleted === true` のため合流せず、`deleteBottle` でも `pendingRemotePhotos[id]` を削除 → 意図どおりボトルごと削除される。
  - **パターン E（端末 A 自身が未アップロード写真 `P1` を削除して `T2` で同期 → 端末 B は無編集 `T1` で同期）**：GAS LWW で端末 A の `T2`（`photoIds: []`）が勝ち、端末 B の `commitSyncResultToDb` で `pendingRemotePhotos[B.id]` が自動消去される（ゾンビ復活なし）。

#### (4) ローカル削除・復元・初期化時の整合クリア（`src/storage/bottleStore.ts`, `src/storage/backupStorage.ts`）
- `deleteBottle`（`bottleStore.ts`）・`applyBottleCountAdjustmentInDb`（論理削除対象 `deletedBottleIds`）：同一 `readwrite` トランザクション内で `meta.pendingRemotePhotos` から削除対象ボトル ID のエントリを除去する。
- `importBackupData` / `loadSampleData`（`backupStorage.ts`）：同一トランザクション内で `metaStore.delete('pendingRemotePhotos')` を実行する（`clearDatabase` は `meta` 全クリア済み）。

### 2.3 PR 2 変更仕様（UI 案内 — 利用者が未到着写真を認識できるようにする）

- **`src/storage/useCollection.ts`**：
  - `refresh()` 内で `getPendingRemotePhotos()` を取得し、`pendingRemotePhotoCountMap: ReadonlyMap<string, number>`（ボトル ID → `photoIds.length`）を返す。
- **`src/App.tsx`**：
  - `BottleDetailModal` および `BottleFormModal` へ該当ボトルの `pendingRemotePhotoCount`（未設定時は `0`）を渡す。
- **`src/components/BottleDetailModal.tsx` および `src/components/BottleFormModal.tsx`（`PhotoManagerSection.tsx`）**：
  - `pendingRemotePhotoCount > 0` の場合、写真セクション付近に控えめな注意バナー（アンバー／ストーン系）を表示する：
    - 表示意図：「他端末からアップロード未完了の写真が {N}枚あります。元の端末で同期が完了すると自動で表示されます（このまま編集しても未到着の写真は消えずに保護されます）。」
  - 既存のレイアウト・タップ領域・写真追加／削除／代表指定の操作フローは一切変えない。

### 2.4 新規 2 の回帰テスト方針（恒常テスト）

- **`tests/syncService.test.ts`（PR 1：クライアント × 本番 `gas/Code.gs` 結合テスト）**：
  1. **写真消失連鎖の遮断（順序 1：端末 B 編集 → 端末 A 復旧アップロード → 端末 B 再同期）**：
     - 端末 A が写真付きボトル `B` の Phase 2 で失敗 → 端末 B が同期（`B.photoIds === []`, `pendingRemotePhotos[B.id]` に `P1` 記録）→ 端末 B が `B` の `tastingNote` を編集（`updatedAt` 更新）→ 端末 A が復旧して `P1` を Drive へアップロード完了 → 端末 B が同期。
     - **検証**：GAS の Drive ファイルが `isTrashed() === false` のまま維持され、端末 B に `P1` がダウンロードされ、端末 B の `tastingNote` 編集も保持され、`pendingRemotePhotos` が空になり、`validateBackupData(exportBackupData())` が成功すること。さらに端末 A が再同期しても写真と端末 B の編集内容が両方揃うこと。
  2. **写真消失連鎖の遮断（順序 2：端末 B 編集＆先行同期 → 端末 A 復旧アップロード → 端末 B 再同期）**：
     - 端末 B が端末 A 復旧より先に編集内容を同期しても、GAS 上で `P1` が `deleted: false` のまま生存し、後の端末 A 復旧アップロード → 端末 B 再同期で全端末に写真が揃い、端末 B の編集も残ること。
  3. **端末 B で新写真 `P2` を追加した場合の共存**：端末 B が `P2` を追加して同期しても `P1` が消失せず `[P2, P1]` の両方が保護されること。
  4. **端末 A 自身が未アップロード写真を削除した場合の非復活（ゾンビ防止）**：端末 A が `P1` を外して同期した後、無編集の端末 B が同期すると `pendingRemotePhotos` が自動クリアされること。
  5. **S2（同期中ローカル編集保護）との併用**：端末 B の同期中にローカル編集が割り込んでも `pendingRemotePhotos` が消失しないこと。
- **`tests/storage.test.ts`（PR 1）**：
  - `deleteBottle`・`importBackupData`・`loadSampleData`・`clearDatabase` 後に `getPendingRemotePhotos()` から該当エントリ／全体が整合クリアされること。

---

## 3. M5 の残件 詳細設計：GAS 24 時間累積削除ガード（PR 3）

### 3.1 現状の脆弱性（`gas/Code.gs:28-31, 520-578`）

- 現行 `checkMassDeleteGuard` は **1 回の `sync_metadata` リクエスト内の差分** のみを検査する：
  - 全消去：`existingActiveCount >= 3 && resultingActiveCount === 0`
  - 過半数：`existingActiveCount >= 5 && newlyDeletedCount >= 5 && newlyDeletedCount * 2 > existingActiveCount`
  - ゴミ箱：`driveTrashCount > 20`
- そのため、合言葉を入手した攻撃者が 1 リクエストあたり 4 本ずつ（または 1 本ずつ）複数回に分けて `deleted: true` を送ると、全消去・過半数・ゴミ箱 20 件上限のすべてを回避して全ボトル・全写真を完全に削除できる。

### 3.2 変更仕様（`gas/Code.gs` のみ・既存シート／プロトコル完全互換）

#### (1) 累積削除ウィンドウの定数定義（`gas/Code.gs` 先頭）
既存定数（`L28-31`）に加え、24 時間スライディングウィンドウ用定数を追加する：

```javascript
var MASS_DELETE_WINDOW_MS = 24 * 60 * 60 * 1000; // 24時間スライディングウィンドウ
var MASS_DELETE_MAX_BOTTLES_PER_WINDOW = 20;      // 24時間あたりの累積ボトル論理削除上限
var MASS_TRASH_MAX_FILES_PER_WINDOW = 20;         // 24時間あたりの累積 Drive ゴミ箱移動上限
```

#### (2) `SyncMeta` シートへの累積ログ保持（シートスキーマ変更なし）
既存の `SyncMeta` シート（ヘッダー `['key', 'value', 'updatedAt']`）にキー `'deletionWindowLog'` を追加し、直近 24 時間以内の削除イベント配列を JSON 文字列として保存する：

```json
[
  {
    "at": "2026-12-03T01:00:00.000Z",
    "beforeActiveCount": 100,
    "deletedBottles": 4,
    "trashedFiles": 3
  }
]
```

- **初期互換（`@10` からの移行）**：`'deletionWindowLog'` 行が存在しない初回は空配列 `[]` として扱う（手動移行不要）。
- **破損時 fail-closed（M2 方針踏襲）**：`'deletionWindowLog'` 行が存在するのに JSON パース不可または配列／フィールド型が不正な場合は `CORRUPTED_SHEET_DATA` で同期を安全停止する（シート破損によるガード無効化を防止）。
- **サイズ上限保証**：書込時に `nowMs - Date.parse(ev.at) < MASS_DELETE_WINDOW_MS` の有効イベントのみ残して古いイベントを自動剪定する。削除 0 件かつゴミ箱移動 0 件の同期では新規イベントを追加しない（ただし期限切れ剪定の結果として空になった場合のみ更新可）。24 時間上限がボトル 20 本・写真 20 件のため、ウィンドウ内イベント数は最大でも 40 件程度（約 3 KB 以下）に収まり、49,000 文字セル上限を超えない。

#### (3) `checkMassDeleteGuard` の拡張（単一要求＋24 時間累積の二重検査）
`checkMassDeleteGuard(serverBottles, mergedBottles, driveTrashCount, recentWindowEvents, nowMs)` へ拡張する：

1. **今回の差分算出**：
   - `existingActiveCount`（今回同期前のサーバー有効ボトル数）、`resultingActiveCount`（今回マージ後の有効ボトル数）、`newlyDeletedCount`（今回新たに `active -> deleted` へ遷移したボトル数）、`driveTrashCount`（今回新たにゴミ箱移動する Drive ファイル数）。
2. **削除・ゴミ箱移動が 0 件なら通過**：
   - `newlyDeletedCount === 0 && driveTrashCount === 0` の場合は **必ず `{ ok: true }`** を返す（過去の削除履歴によって通常の閲覧同期・新規登録・テキスト編集がブロックされないことを保証）。
3. **24 時間ウィンドウ集計**：
   - `activeEvents = recentWindowEvents.filter((ev) => nowMs - Date.parse(ev.at) < MASS_DELETE_WINDOW_MS)`
   - `cumDeletedBottles = sum(activeEvents.deletedBottles) + newlyDeletedCount`
   - `cumTrashedFiles = sum(activeEvents.trashedFiles) + driveTrashCount`
   - `windowInitialActive = activeEvents.length > 0 ? activeEvents[0].beforeActiveCount : existingActiveCount`
     - ※ `activeEvents` は時系列昇順。ウィンドウ最初の削除が起きる**直前の実在有効本数**をベースラインに固定することで、①分割削除による分母縮小（`100 → 96 → ... → 2 → 0`）、②途中の偽装ボトル大量追加による分母水増しの両方を無効化する！
4. **ガード判定（すべて `errorCode: 'MASS_DELETE_BLOCKED'` を返却し、シート書込・Drive ゴミ箱移動を一切行わない）**：
   - **G1（単一／累積 全消去ガード）**：`newlyDeletedCount > 0` かつ `resultingActiveCount === 0` かつ `Math.max(existingActiveCount, windowInitialActive) >= MASS_DELETE_MIN_EXISTING_FOR_FULL_WIPE`（3 本以上）。
   - **G2（単一／累積 過半数ガード）**：`newlyDeletedCount > 0` かつ：
     - 単一要求：`existingActiveCount >= 5 && newlyDeletedCount >= 5 && newlyDeletedCount * 2 > existingActiveCount`
     - または累積：`windowInitialActive >= 5 && cumDeletedBottles >= 5 && cumDeletedBottles * 2 > windowInitialActive`
   - **G3（24 時間 累積ボトル削除絶対上限ガード）**：`newlyDeletedCount > 0 && cumDeletedBottles > MASS_DELETE_MAX_BOTTLES_PER_WINDOW`（20 本超）。
     - 大規模コレクションや事前偽装水増し（削除開始前に偽ボトルを大量追加してから削除を始める攻撃）でも、24 時間あたり 20 本を超える削除を確実に止める。
   - **G4（単一／累積 Drive ゴミ箱移動上限ガード）**：`driveTrashCount > 0 && cumTrashedFiles > MASS_TRASH_MAX_FILES_PER_WINDOW`（20 件超）。
     - ボトルを削除せず写真だけを外し続ける分割攻撃（例：10 件 × 3 回）も確実に止める。
5. **Step J での記録確定**：
   - シート書き込み（`Bottles`, `Photos`）が成功した直後に、`newlyDeletedCount > 0 || driveTrashCount > 0` であれば `activeEvents` へ今回の `{ at: nowIso, beforeActiveCount: existingActiveCount, deletedBottles: newlyDeletedCount, trashedFiles: driveTrashCount }` を追記して `SyncMeta` の `'deletionWindowLog'` を更新する（失敗時・ガード発動時は一切更新しない）。
   - ※ `withScriptLock` 内で実行されるため、並行リクエストによる競合バイパスも起きない。

### 3.3 M5 残件の回帰テスト方針（`tests/gasBackend.test.ts`）

1. **分割による過半数削除攻撃の阻止**：有効ボトル 10 本から、1 回目 4 本削除（成功）→ 2 回目 2 本削除（累積 6 本 > 過半数 5 本）で `MASS_DELETE_BLOCKED` が発動し、2 回目の削除がシート・Drive に反映されないこと。
2. **分割による全消去攻撃の阻止**：有効ボトル 4 本から、1 回目 2 本削除（成功）→ 2 回目 1 本削除（累積 3 本 > 過半数 → 阻止、または有効ボトル 3 本から 1 本ずつ 1→1→1 削除の最終 0 本化で `MASS_DELETE_BLOCKED` 阻止）となり全消去できないこと。
3. **大規模コレクション＋偽装ボトル水増し後の分割削除阻止（G3 絶対上限）**：有効ボトル 60 本（または攻撃者が偽ボトルを大量追加した状態）から 4 本ずつ 6 回（計 24 本 > 20 本）削除を試みると、20 本を超えた要求で `MASS_DELETE_BLOCKED` となり止まること。
4. **ボトル非削除の写真剥がし分割攻撃の阻止（G4 累積ゴミ箱上限）**：Drive 同期済み写真を 10 枚ずつ 3 回外そうとすると、3 回目（累積 30 件 > 20 件）で `MASS_DELETE_BLOCKED` となり Drive ゴミ箱移動が阻止されること。
5. **削除 0 件の通常同期は阻害されないこと**：累積削除が上限付近（例：18 本削除済み）であっても、削除 0 件の新規登録・編集同期は正常通過すること。
6. **24 時間経過後のウィンドウ自然失効**：`harness.setNowIso(...)` で 24 時間以上進めると旧イベントが剪定され、通常範囲の削除が再び許可されること。
7. **`deletionWindowLog` 破損時の fail-closed**：`SyncMeta` の `deletionWindowLog` が壊れた JSON の場合、`CORRUPTED_SHEET_DATA` で停止すること。

---

## 4. 新規 1 詳細設計：合言葉のみ攻撃者には使えない正規の迂回手段（PR 4・PR 5）

### 4.1 セキュリティ要件と方式選定

- **絶対要件**：合言葉（`SYNC_PASSPHRASE`）と GAS URL だけを持つ攻撃者が絶対に悪用できないこと。
- **採用方式**：**GAS スクリプトプロパティ `MASS_DELETE_OVERRIDE` による「ワンタイム解除コード＋短時間有効期限」方式**。
  - **なぜ安全か（攻撃者への耐性証明）**：
    1. **所有者限定の制御境界**：`MASS_DELETE_OVERRIDE` は Google アカウント所有者のみが GAS エディタ（または `clasp` 認証済み環境）から設定できるスクリプトプロパティであり、合言葉だけを持つ攻撃者は設定・閲覧ともに不可。
    2. **ランダム解除コードの定数時間比較**：プロパティ値は `<token>|<expiresAtIso>` 形式（`<token>` は 16 文字以上の高エントロピーランダム文字列）。リクエストのオプショナル項目 `massDeleteOverrideToken` と既存 `verifyPassphrase`（定数時間比較）で照合するため、仮に所有者が設定した直後の 15 分間であってもトークンを知らない攻撃者は利用できない。
    3. **有効期限の上限強制（最大 60 分）**：GAS 側で `nowMs <= expiresAtMs` かつ `expiresAtMs - nowMs <= 60 * 60 * 1000` を強制（誤って長期間の期限を設定しても fail-closed で拒否）。
    4. **1 回限り自動消費（ワンショット）**：`withScriptLock` 内で同期のシート書き込みが確定した瞬間に `PropertiesService.getScriptProperties().deleteProperty('MASS_DELETE_OVERRIDE')` で自動消去する。期限切れ検出時も自動消去する。
    5. **クライアント永続化禁止**：アプリ側で生成した一時トークンは React コンポーネントのインメモリ state のみに保持し、IndexedDB・`localStorage`・Cache Storage へ一切保存せず、同期実行後（成功・失敗を問わず）にメモリからもクリアする。
  - **なぜ `SyncMeta` シートではなくスクリプトプロパティか**：制御面の認証情報（`SYNC_PASSPHRASE` と同列）をデータ面のスプレッドシートと分離でき、シート履歴・コピーへの残留リスクがなく、シート構造変更も不要なため。

### 4.2 PR 4 変更仕様（GAS 側：`gas/Code.gs` のみ）

1. **定数追加**：
   - `var MASS_DELETE_OVERRIDE_PROPERTY = 'MASS_DELETE_OVERRIDE';`
   - `var MASS_DELETE_OVERRIDE_MIN_TOKEN_LEN = 16;`
   - `var MASS_DELETE_OVERRIDE_MAX_TTL_MS = 60 * 60 * 1000; // 最大60分`
2. **リクエスト検証の互換拡張（`validateSyncMetadataRequest`）**：
   - `request.massDeleteOverrideToken` は **オプショナル**。`undefined` / `null` / 空文字は未指定扱い（現行アプリ完全互換）。文字列以外の場合は `INVALID_PAYLOAD` で拒否。
3. **一時許可の検証ヘルパー `verifyMassDeleteOverride(providedToken, nowMs)`**：
   - `providedToken` が未指定なら `{ authorized: false }`（通常ガード適用）。
   - `providedToken` が指定された場合：
     - `PropertiesService.getScriptProperties().getProperty(MASS_DELETE_OVERRIDE_PROPERTY)` を取得。
     - 未設定・形式不正（`|` 区切りでない、トークン長 < 16、ISO UTC 不正）→ `{ authorized: false, error: makePayloadError('MASS_DELETE_OVERRIDE_INVALID', '大量削除の一時許可が未設定または形式不正です。GAS のスクリプトプロパティ MASS_DELETE_OVERRIDE を確認してください。') }`。
     - 期限切れ（`nowMs > expiresAtMs`）→ 期限切れプロパティを `deleteProperty` で自動削除したうえ、`MASS_DELETE_OVERRIDE_EXPIRED` で拒否。
     - TTL 超過（`expiresAtMs - nowMs > MASS_DELETE_OVERRIDE_MAX_TTL_MS`）→ fail-closed で `MASS_DELETE_OVERRIDE_INVALID`（最大 60 分以内のみ許可）。
     - 定数時間比較 `verifyPassphrase(providedToken, expectedToken)` が不一致 → `MASS_DELETE_OVERRIDE_INVALID` で拒否（既存プロパティは消さない＝攻撃者の試行で正規ユーザーの許可を DoS 消去させない。ただし期限で自然失効する）。
     - 一致 → `{ authorized: true }`。
4. **`handleSyncMetadata` での適用と消費**：
   - `checkMassDeleteGuard` の前に `verifyMassDeleteOverride(request.massDeleteOverrideToken, nowMs)` を判定：
     - `providedToken` があるのに検証失敗した場合 → ガード発火有無にかかわらず即座に `MASS_DELETE_OVERRIDE_INVALID` / `MASS_DELETE_OVERRIDE_EXPIRED` を返却して安全停止（誤設定を明示通知）。
     - `authorized === true` の場合 → `checkMassDeleteGuard` をスキップして同期処理（シート書込・Drive ゴミ箱移動）を完遂する。
     - Step J（シート確定）完了時：
       1. `PropertiesService.getScriptProperties().deleteProperty(MASS_DELETE_OVERRIDE_PROPERTY)` で一時許可を **1 回限り自動消費**。
       2. `SyncMeta` の `'deletionWindowLog'` を `[]` にリセット（正規のまとめ削除・古いバックアップ復元後の新しい状態から 24 時間ウィンドウを再起算し、直後の通常利用が詰まらないようにする）。
   - **互換性**：`sync_metadata` の成功レスポンス JSON 形式は現行 `@10` と完全同一（1 フィールドも変えない）。

### 4.3 PR 5 変更仕様（クライアント側＋運用手順）

1. **リクエスト型のオプショナル拡張（`src/types/sake.ts`）**：
   - `SyncMetadataRequest` に `massDeleteOverrideToken?: string;` を追加（永続化データ型には一切触れない）。
2. **`SyncError` と `ExecuteFullSyncOptions` の拡張（`src/services/syncService.ts`）**：
   - `export class SyncError extends Error { readonly errorCode?: string; ... }` を導入（`Error` 継承のため既存コード・テストと 100% 後方互換）。GAS エラー応答時は `new SyncError(errMsg, res.errorCode)` を送出する。
   - `ExecuteFullSyncOptions` に `massDeleteOverrideToken?: string;` を追加。指定されたときのみ Phase 1 の `sync_metadata` ペイロードへ `massDeleteOverrideToken` を含める（**通常同期および自動同期からは絶対に渡さない**）。
3. **`SyncSection.tsx` の案内付き迂回 UI（`src/components/SyncSection.tsx`）**：
   - `handleSyncNow` で `err instanceof SyncError && err.errorCode === 'MASS_DELETE_BLOCKED'` を検知したときのみ、エラーバナー下に**「大量削除の安全保護が働いた場合の対処」折りたたみ案内パネル**を表示する：
     - **警告（最優先）**：身に覚えのない場合は合言葉漏洩の可能性があるため同期を続けず緊急対応を実施する旨を明記。
     - **正規操作（まとめ削除・古いバックアップ復元）の手順案内**：
       1. 「一時解除コードを生成してコピー」ボタンをタップ（`crypto.getRandomValues` で 16 バイト＝32 桁 hex トークンを生成し、`<token>|<15分後のISO UTC>` をクリップボードへコピー。トークンは React state のみに保持）。
       2. GAS エディタ > プロジェクトの設定 > スクリプト プロパティでキー `MASS_DELETE_OVERRIDE` にコピーした値を貼り付けて保存。
       3. アプリへ戻り「一時許可で 1 回だけ同期する」ボタンをタップ（`executeFullSync({ massDeleteOverrideToken })` を実行し、完了／失敗を問わず `finally` でインメモリトークンを破棄）。
     - 補助案内として、件数が少なければ小分けに同期する運用も選べる旨を簡潔に併記。
   - ※ 自動同期（`useAutoSync` / `autoSyncService`）には一切手を入れず、UI 操作経由の明示的 1 回実行のみに限定する。
4. **運用手順書の更新（`docs/step4-operations.md`）**：
   - §6.6 Q6（`MASS_DELETE_BLOCKED` 対処法）および §6.2（バックアップ復元後の大量削除ガードとの兼ね合い）に、24 時間累積ガードの仕様と `MASS_DELETE_OVERRIDE` を使った正規の一時許可手順を追記する（プレースホルダのみ記載、`AGENTS.md` §6 厳守）。

### 4.4 新規 1 の回帰テスト方針（恒常テスト）

- **`tests/gasBackend.test.ts`（PR 4）**：
  1. **正規のまとめ削除の完遂**：有効ボトル 10 本から 8 本を一括削除する同期が通常時は `MASS_DELETE_BLOCKED` で拒否されること → `harness.properties.MASS_DELETE_OVERRIDE = '<validToken>|<now+15min>'` を設定し `massDeleteOverrideToken` 付きで再送すると同期が成功すること → 完了後に `MASS_DELETE_OVERRIDE` プロパティが自動削除され、`deletionWindowLog` がリセットされること → 同じトークンで 2 回目を送ると `MASS_DELETE_OVERRIDE_INVALID` で拒否されること。
  2. **合言葉のみ攻撃者の拒否**：`MASS_DELETE_OVERRIDE` 未設定時、または不一致トークン指定時は `MASS_DELETE_OVERRIDE_INVALID` で確実に拒否され、シート・Drive が一切変更されないこと（不一致試行で正規の `MASS_DELETE_OVERRIDE` が消されないことも確認）。
  3. **期限切れ・最大 TTL 超過・形式不正の拒否**：期限切れ時は `MASS_DELETE_OVERRIDE_EXPIRED` で拒否＋プロパティ自動削除、60 分超の期限や 16 文字未満の短いトークンは `MASS_DELETE_OVERRIDE_INVALID` で拒否されること。
  4. **Drive ゴミ箱 20 件超を含む古いバックアップ復元相当の完遂**：一時許可により 25 件の Drive ゴミ箱移動を伴う同期が完遂し、その直後の通常編集・小規模削除が累積ウィンドウに引っかからないこと。
- **`tests/syncService.test.ts`（PR 5：クライアント × 本番 `gas/Code.gs` 結合テスト）**：
  1. **正規のまとめ削除・古いバックアップ復元の E2E 完遂**：クライアントから大量削除を含む同期を実行 → `SyncError`（`errorCode === 'MASS_DELETE_BLOCKED'`）で停止 → GAS 側プロパティへ `MASS_DELETE_OVERRIDE` を設定し `executeFullSync({ massDeleteOverrideToken })` で再実行 → 同期成功・ローカル＆サーバー整合・バックアップ検証通過、さらに 2 回目の同トークン送信が拒否されること。
  2. **通常同期のペイロード完全互換**：`massDeleteOverrideToken` 未指定時は `sync_metadata` リクエスト JSON に `massDeleteOverrideToken` キーが含まれないこと。

---

## 5. 各 PR の完了条件・設計条件チェックリスト（PR 本文転記用）

### 5.1 PR 1（ゲート：重 — 新規 2 コア：未到着写真参照の保護）
- [ ] **単独 PR スコープ厳守**: 変更対象が `src/storage/{syncStorage,bottleStore,backupStorage,db}.ts`・`src/services/syncService.ts`・`tests/{syncService,storage}.test.ts` に閉じ、UI・GAS・データ形式（`src/types/sake.ts`・`DB_VERSION = 1`）を変更していないこと。
- [ ] **現行 GAS `@10` 完全互換**: 同期プロトコル JSON 形式・リクエスト項目を増やさず、`bottles[].photoIds` / `primaryPhotoId` への送信時合流のみで未到着写真を保護していること。
- [ ] **写真消失連鎖の遮断**: `commitSyncResultToDb` で未到着写真 ID 群を `meta.pendingRemotePhotos` へ原子的に退避・解消し（S2 保護時の維持を含む）、Phase 1 送信時に `!b.deleted` のボトルへ自動合流すること。
- [ ] **削除・復元時の整合クリア**: `deleteBottle`・`applyBottleCountAdjustmentInDb`・`importBackupData`・`loadSampleData`・`clearDatabase` で `pendingRemotePhotos` が整合クリアされ、ゾンビ復活が起きないこと。
- [ ] **回帰テストと標準検証**: `tests/syncService.test.ts` に写真消失連鎖の遮断（2 順序・新写真共存・端末 A 削除非復活・S2 併用）および `tests/storage.test.ts` に整合クリアテストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

### 5.2 PR 2（ゲート：中 — 新規 2 UI：未到着写真の案内表示）
- [ ] **単独 PR スコープ厳守**: 変更対象が `useCollection.ts`・`App.tsx`・`BottleDetailModal.tsx`・`BottleFormModal.tsx`（`PhotoManagerSection.tsx`）に閉じ、同期・保存ロジックや GAS に触れていないこと。
- [ ] **利用者への視認性確保**: `pendingRemotePhotoCount > 0` のボトルを詳細画面および編集画面で開いた際、未到着写真の枚数と「元端末の同期完了で自動表示される／編集しても保護される」旨の案内が表示され、0 枚のボトルでは表示されないこと。
- [ ] **UI 方針・標準検証**: 既存レイアウト・44px タップ領域を崩さず、UI ソース文字列テストを増やさず `npm run verify`（全 6 ステップ）が exit 0 であること。

### 5.3 PR 3（ゲート：重 — M5 残件：GAS 24 時間累積削除ガード）
- [ ] **単独 PR スコープ厳守**: 変更対象が `gas/Code.gs` と `tests/gasBackend.test.ts` のみに閉じ、クライアントコード・シート列ヘッダー・同期プロトコル形式を変更していないこと。
- [ ] **現行アプリ完全互換**: `SyncMeta` の `'deletionWindowLog'` 未存在時は空配列として動作し、レスポンス JSON に新規フィールドを追加せず現行本番アプリと 100% 互換であること。
- [ ] **分割削除攻撃の完全阻止**: 24 時間スライディングウィンドウで累積全消去（G1）・累積過半数（G2、初期ベースライン固定）・24 時間ボトル削除上限 20 本（G3）・24 時間 Drive ゴミ箱上限 20 件（G4）が `withScriptLock` 内で検査され、削除 0 件の通常同期は阻害しないこと（破損ログ時は fail-closed）。
- [ ] **回帰テストと標準検証**: `tests/gasBackend.test.ts` に分割過半数・分割全消去・偽装水増し後分割・写真剥がし分割・削除 0 件通過・24 時間自然失効・破損ログ fail-closed のテストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

### 5.4 PR 4（ゲート：重 — 新規 1 GAS 側：`MASS_DELETE_OVERRIDE` ワンタイム一時許可）
- [ ] **単独 PR スコープ厳守**: 変更対象が `gas/Code.gs` と `tests/gasBackend.test.ts` のみに閉じ、現行アプリとの互換性を維持していること。
- [ ] **攻撃者耐性の厳守**: `MASS_DELETE_OVERRIDE`（GAS スクリプトプロパティ：`<token>|<expiresAtIso>`）は定数時間比較・最小トークン長 16 文字・最大 TTL 60 分・期限切れ自動削除・`withScriptLock` 内 1 回限り自動消費を満たし、合言葉のみを持つ攻撃者が迂回できないこと。
- [ ] **正規操作の完遂と後続整合**: 一時許可の成功時に `checkMassDeleteGuard` を 1 回だけ通過してシート・Drive を更新し、完了直後にプロパティ削除と `deletionWindowLog` リセットを行うこと。
- [ ] **回帰テストと標準検証**: `tests/gasBackend.test.ts` に正規まとめ削除／20 件超ゴミ箱の完遂・1 回限り消費・合言葉のみ／不正トークン／期限切れ／TTL 超過拒否のテストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

### 5.5 PR 5（ゲート：重 — 新規 1 クライアント＋運用手順：一時許可 UI 案内）
- [ ] **後方互換の厳守**: `SyncMetadataRequest` の `massDeleteOverrideToken` はオプショナルとし、通常同期および自動同期からは一切送信しないこと。永続化データ形式は不変であること。
- [ ] **トークン非永続化と案内 UI**: `SyncError` で `MASS_DELETE_BLOCKED` を判別し、`SyncSection` に緊急警告＋一時解除コード生成／コピー＋「一時許可で 1 回だけ同期する」UI を提供すること。生成トークンはインメモリ state のみに保持し、同期試行後に必ずクリアすること。
- [ ] **運用手順の整備**: [docs/step4-operations.md](../step4-operations.md) に 24 時間累積ガードおよび `MASS_DELETE_OVERRIDE` 手順を実データ・秘匿情報ゼロで追記すること。
- [ ] **結合テストと標準検証**: `tests/syncService.test.ts` に `MASS_DELETE_BLOCKED` → 一時許可設定 → 再同期完遂 → 2 回目拒否の GAS 結合テストおよび通常同期非混入テストが追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

---

## 6. リスク・軽減策・ロールバック方針

| リスク | 軽減策・ロールバック |
| :--- | :--- |
| PR 1 の送信時合流で、誤って削除済み写真の ID を送り続ける（ゾンビ復活） | `!b.deleted` のボトルのみ合流し、リモート LWW で外された参照は `commitSyncResultToDb` で自動削除する。`tests/syncService.test.ts` で端末 A 削除時の非復活を回帰テストで固定する。 |
| PR 3 の 24 時間累積上限（20 本／20 枚）が、正規ユーザーの棚卸し整理を止める | PR 4・PR 5 の案内付き `MASS_DELETE_OVERRIDE` で本人は即座に 1 回限り解除できる。PR 3 と PR 4 は連続マージ後に一括で GAS へデプロイする運用を推奨する。 |
| GAS 新デプロイ時に Web アプリのアクセス設定が意図せず変わる | [docs/step4-operations.md](../step4-operations.md) §6.4 に従い、デプロイ直後に fail-closed 疎通確認と GUI 設定確認を必ず実施する。問題発生時は GAS「デプロイを管理」から即座に `@10` へ切り戻し可能（`SyncMeta` の `deletionWindowLog` 行は `@10` が無視するためデータ巻き戻し不要）。 |
| PR 5 の一時解除コード生成後にユーザーが画面を閉じずに放置する | 15 分の短時間有効期限に加え、GAS 側で最大 60 分・1 回限り自動消去を強制する。インメモリ保持のみのためリロード／画面閉じで即消滅する。 |

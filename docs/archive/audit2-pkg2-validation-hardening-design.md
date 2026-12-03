# 監査後続パッケージ 2（検証堅牢化）設計書

- **作成日**: 2026-12-03
- **ステータス**: 実装完了（PR #94〜#96、履歴記録・現行仕様は [docs/architecture.md](../architecture.md) を参照）
- **対象ベースライン**: `main`（`88d5803`、PR #92 マージ時点）／ 本番 GAS `@11`
- **参照元**: [docs/codebase-audit-2026-12-03.md](../codebase-audit-2026-12-03.md)（`[R2-M1]`, `[R2-S1]`）および PR #78 Codex 指摘（Phase 1 受信 `photoMetas`・相互参照整合）
- **参照正本**: [AGENTS.md](../../AGENTS.md) ／ [docs/architecture.md](../architecture.md) ／ [docs/requirements.md](../requirements.md) ／ [docs/decisions-and-incidents.md](../decisions-and-incidents.md)
- **開発ゲート区分（`AGENTS.md` §4）**: パッケージ全体＝**重**（PR 1 のみローカル入力検証単独＝**中**、PR 2・PR 3 は同期検証・制御に触れるため各々**重**・2 者レビュー必須）

---

## 0. 目的・不変条件・GAS 側検証の要否判断

### 0.1 目的（対象 3 点）

1. **`[R2-M1]` ローカル入力検証補完＋Phase 1 送信前検証によるシート汚染遮断**:
   - 詳細画面の状態変更日付およびフォーム・Gemini 取り込みの数値属性（`vintageYear` 等）にローカル検証・整数制約を補完し、さらに Phase 1 送信直前に `validateBottleRecord` を通すことで、不正レコードが GAS シートへ書き込まれて全端末の同期が恒久停止する経路を遮断する（既存不正ローカルレコードの回復手段を併せて定義）。
2. **`[R2-S1]` 手動同期失敗の自動同期クールダウン連携**:
   - `MASS_DELETE_BLOCKED` や `LOCAL_BOTTLE_INVALID` 等で手動同期が失敗した直後に、GAS エディタ等へタブ／アプリ切替した際に `background` 自動同期が即座に無駄打ち・競合しないよう、手動同期失敗時も自動同期の失敗クールダウン（5 分）へ連携させる。
3. **PR #78 Codex 指摘（独立 PR）：Phase 1 受信 `photoMetas` 検証＋相互参照整合**:
   - `reconcilePhotosWithBottles` 実行前に、受信した `photoMetas` 各エントリのスキーマ検証および `bottles[].photoIds` × `photoMetas[].bottleId` の相互参照整合を fail-closed で検証し、破損したサーバー応答がローカル計算・DB へ波及することを防ぐ。

### 0.2 絶対に維持すべき不変条件（変更禁止事項）

- **同期プロトコル・データ形式・スキーマの完全不変**: 4 フェーズ同期プロトコル（リクエスト／レスポンス JSON 構造）、永続データ型（`BottleRecord`, `PhotoRecord`, `PhotoSyncMeta`, `BackupData`）、IndexedDB `DB_VERSION = 1`、Google Sheets（`Bottles`, `Photos`, `SyncMeta`）スキーマは一切変更しない。
- **外部依存・LLM 直呼び出しなし**: 新規ライブラリ追加・外部 LLM API 呼び出しを行わない。
- **品質・プライバシー・テスト方針（`AGENTS.md` §2, §3, §6）**:
  - `npm run verify` 全 6 ステップ exit 0、抑制コメント・明示的 `any` ゼロ、実データ・秘匿情報非記載を厳守する。
  - 恒常テストはロジック・ストレージ・同期ハンドラーのみを対象とし、UI ソース文字列テストおよび日本語文面完全一致アサーションは増やさず構造・不変条件・エラーコード（`SyncError.errorCode` 等）で検証する。

### 0.3 GAS 側（`gas/Code.gs`）検証追加の要否判断

- **判断**: **本パッケージでは `gas/Code.gs` を変更しない（クライアント側完結・GAS 再デプロイ不要）**。
- **理由**:
  1. 利用者の誤操作や Gemini 取り込み由来の自己シート汚染（`[R2-M1]`）は、クライアント側の入力境界検証（PR 1）および Phase 1 送信前 `validateBottleRecord`（PR 2）の 2 層によって GAS 到達前に 100% 遮断できる。
  2. TypeScript 側 `validateBottleRecord` の全制約（536 行の厳密ルール）を ES5 記述の `gas/Code.gs` へ複製すると二重管理による仕様ドリフトを招き、GAS 変更に伴う `clasp` 再デプロイ（`INC-001` 等のデプロイ事故リスク）も発生する。
  3. 合言葉漏洩時の悪意あるリクエストへの防御境界は `DEC-019` の脅威モデル（Cloudflare Access・合言葉秘匿・`docs/step4-operations.md` §6.5 ローテーション＋Sheets 変更履歴復旧）で確定済みであるため、GAS 側 `validateBottlePayload` への軽量検証追加（`openedDate` 等や `primaryPhotoId ∈ photoIds`）は、将来 GAS 改修を行う機会があれば別 PR で検討する任意課題として切り離す。

---

## 1. PR 分割案・実施順序（リスク境界ベース・全 3 PR）

```mermaid
flowchart LR
  PR1["PR 1（ゲート: 中）\n[R2-M1] ローカル入力検証補完\n状態変更日付・整数属性制約"]
  PR2["PR 2（ゲート: 重）\n[R2-M1] Phase 1 送信前検証＋回復\n[R2-S1] 手動失敗の自動同期連携"]
  PR3["PR 3（ゲート: 重・独立）\nPR #78 Codex 指摘\n受信 photoMetas 検証＋相互参照整合"]

  PR1 -->|"不正発生源を先に封止"| PR2
  PR2 -->|"syncService.ts 競合回避"| PR3
```

| 順序 | PR | リスク境界 | 対象項目 | 主な変更ファイル（予定） | 依存・前提 | ゲート（`AGENTS.md` §4） |
| :-: | :--- | :--- | :--- | :--- | :--- | :---: |
| **1** | **PR 1** | ローカル入力・ドメイン検証のみ（同期非接触） | `[R2-M1]` 入力検証補完 | `src/domain/{bottleUtils,categories,geminiParser,bottleForm}.ts`, `src/components/{BottleDetailModal,bottle-form/CategoryAttributesSection}.tsx`, `tests/{bottleUtils,bottleForm,geminiImport,validation}.test.ts` | なし（起点 PR） | **中**（ChatGPT レビュー・再レビュー 1 回まで） |
| **2** | **PR 2** | 同期送信前検証＋失敗時自動同期制御 | `[R2-M1]` 送信前検証＋回復、`[R2-S1]` クールダウン連携 | `src/services/{syncService,autoSyncService}.ts`, `src/domain/syncMerge.ts`（削除済修復ヘルパー配置時）, `tests/{syncService,autoSyncService}.test.ts` | **PR 1 後**（既存不正レコードを UI 修正可能にした後に送信止める） | **重**（2 者レビュー必須） |
| **3** | **PR 3** | 同期受信メタデータ・相互参照検証（独立 PR） | PR #78 Codex 指摘（受信 `photoMetas`・相互参照） | `src/domain/validation.ts`, `src/services/syncService.ts`, `tests/{validation,syncService}.test.ts` | **PR 2 後**（`syncService.ts` 競合回避） | **重**（2 者レビュー必須・独立 PR） |

---

## 2. PR 1 詳細設計：`[R2-M1]` ローカル入力検証の補完（ゲート：中）

### 2.1 状態変更日付の検証（`transitionBottleStatus` / `BottleDetailModal`）

1. **`src/domain/bottleUtils.ts`（`transitionBottleStatus`、`L82-141`）**:
   - `newStatus !== 'unopened'` かつ `typeof options.dateOverride === 'string'` のとき、`!isValidCalendarDate(options.dateOverride)` であれば例外（`Error`）を送出する（`prepareBulkOpenBottles` と同一契約）。
   - `options.dateOverride` が `null` / `undefined` の場合、および `newStatus === 'unopened'`（全日付 `null` クリア）の場合は従来どおり許可する。
2. **`src/components/BottleDetailModal.tsx`（`L110-119, 409-442`）**:
   - 状態変更用 `<input type="date">` に `min="1900-01-01" max="2100-12-31"` を付与する。
   - `selectedNewStatus !== 'unopened'` かつ `statusDateInput.trim().length > 0` で `!isValidCalendarDate(statusDateInput.trim())` の場合は、入力欄直下にインラインエラーを表示し保存ボタンを無効化する。
   - `handleConfirmStatusChange` に送信中ロック（`isSavingStatus`）と `try / catch` エラー表示を追加し、ドメイン例外や保存失敗時はモーダル・パネルを閉じず画面内にエラーを表示する。

### 2.2 数値属性（`vintageYear` 等の `inputType === 'number'`）の整数制約

1. **`src/domain/geminiParser.ts`（`L558-566`）**:
   - `isNumberCategoryAttribute(category, key)` 分岐の条件を `!isNaN(numYear) && Number.isInteger(numYear) && numYear >= 1800 && numYear <= 2100` へ厳格化する。小数等（例：`2020.5`）は `null` へ丸め、既存の `warnings.push(...)` で利用者に通知しつつ取り込み処理自体は継続する。
2. **`src/domain/categories.ts`（`sanitizeCategoryAttributes`、`L190-195`）**:
   - `Number.isFinite(num)` を `Number.isInteger(num)` へ変更し、サニタイザーを直接呼ぶ経路でも非整数値が残らないようにする。
3. **`src/domain/bottleForm.ts`（`validateAndBuildBottleSubmission`、`L561` 前）**:
   - `sanitizeCategoryAttributes` へ渡す前に `getCategoryAttributeDefs(values.category)` の `def.inputType === 'number'` 項目を明示検証し、空以外で `!Number.isInteger(num)` の場合は `{ ok: false, error: `${def.label}は整数で入力してください` }` を返す（保存前に利用者が入力を直せるようにする）。
4. **`src/components/bottle-form/CategoryAttributesSection.tsx`（`L37-46`）**:
   - `def.inputType === 'number'` の `<input>` に `step={1}`・`inputMode="numeric"` を付与する。

### 2.3 PR 1 回帰テスト方針

- `tests/bottleUtils.test.ts`：`transitionBottleStatus` が `20260-05-01`・`0206-05-01`・`2026-02-30` を例外送出で拒否し、`null` / `undefined` / 正常日付 / `unopened` クリアを受理すること。
- `tests/geminiImport.test.ts`：`vintageYear: 2020.5` を `null`＋警告へ正規化し、整数 `2020` を受理すること。
- `tests/bottleForm.test.ts` / `tests/validation.test.ts`：`validateAndBuildBottleSubmission` が小数 `vintageYear` で `{ ok: false }` を返し、`sanitizeCategoryAttributes` が非整数値を除外すること。

---

## 3. PR 2 詳細設計：`[R2-M1]` Phase 1 送信前検証＋回復設計＆`[R2-S1]` クールダウン連携（ゲート：重）

### 3.1 Phase 1 送信前ボトル検証（`src/services/syncService.ts`）

- `runPhase1SyncMetadata`（`L652-672`）において、`bottlesForSync` 構築直後・`runGasWithAutoReauth`（`postToGas`）呼び出し**前**に、全要素へ `validateBottleRecord` を実行する。
- 不正レコードが 1 件でも残る場合は `postToGas` を一切呼ばず（GAS シート非汚染）、`notify('error', errMsg)` のうえで既存の `SyncError` を `errorCode = 'LOCAL_BOTTLE_INVALID'` として送出する。

### 3.2 既にローカル DB に不正値を持つレコードが存在する場合の回復設計（後方互換）

送信前検証で同期を止めるだけでは、過去に誤って保存された不正レコードを保持する端末が同期不能で立ち往生するリスクがあるため、レコード種別ごとに以下の回復経路を設計する。

1. **アクティブボトル（`!bottle.deleted`）の場合 — 非改変 fail-closed ＋ UI 修正導線**:
   - 有効データの任意日付・数値を無断で消去／推測変更しないため自動書き換えは行わない。
   - 送出するエラーメッセージに **対象ボトルの銘柄名（空の場合は ID）・現在状態・検証エラー詳細（`valRes.error`）** と **「該当ボトルの編集画面を開いて該当項目（日付・ヴィンテージ年等）を修正保存したあと、再度同期してください」** という回復手順を明記する。
   - `BottleFormModal` は既存の不正日付・不正 `vintageYear` を持つレコードも編集画面で開けるため、PR 1 の入力検証のもとで正しい値へ修正保存すれば即座に送信前検証とバックアップ自己検証が回復する。
2. **論理削除済みトームストーン（`bottle.deleted === true`）の場合 — 送信前限定修復または初期化案内**:
   - 削除済みボトルは UI 上で編集できず、`exportBackupData` も `validateBackupData` で失敗するため、単純な fail-closed のみでは「全データ初期化」しか道がなくなる。
   - そのため `bottle.deleted === true` かつ初回 `validateBottleRecord` が失敗したレコードに**限り**、送信用・修復用ヘルパー（例：`sanitizeCorruptedDeletedBottleForSync`）で以下を限定正規化したうえで `validateBottleRecord` を再検証する：
     - 骨格項目（`id`, `name`, `category`, `status`, `createdAt`, `updatedAt`, `deleted`）は変更しない。
     - `photoIds: []`, `primaryPhotoId: null`（削除済みトームストーン契約）を保証し、任意日付の不正・状態不整合（`openedDate`, `finishedDate`, `disposedDate`, `purchaseInfo.purchaseDate`, `referencePrice.fetchedDate`）を `null` 化、非整数の数値 `categoryAttributes` キーを除去する。
   - 再検証に合格すればそのまま同期を進行させ（送信された正常トームストーンは Phase 4 コミットを通じてローカル DB 上も正常化され、以後のバックアップ書き出しも回復する）、正常な既存 `deleted: true` ボトルは初回検証で通過するため挙動を 1 ビットも変えない。
   - `id`・`category`・`status`・`updatedAt` 等の必須骨格自体が破損して再検証も失敗する場合は fail-closed（`SyncError(..., 'LOCAL_BOTTLE_INVALID')`）で停止し、「削除済み記録が破損しているため、必要な未同期データを控えたうえで『データ管理＞全データを削除して初期化』を実行しクラウドから再同期してください」と案内する。

### 3.3 手動同期失敗の自動同期クールダウン連携（`[R2-S1]`, `src/services/autoSyncService.ts`）

- `autoSyncService.ts:53-57` の `subscribeSyncState` コールバックを拡張し、`!state.inFlight && state.lastOutcome === 'failed' && !isAutoSyncEvaluating` が成立したとき、`lastFailureAtMs = Date.now()` を記録する。
- **既存契約の維持**:
  - `isAutoSyncEvaluating === true` 中（`triggerAutoSync` 自身の実行中）は `catch` 節の既存の `resolvedDeps.now()` 更新のみを効かせ、テスト用時計注入を壊さない。
  - `executeFullSync` 先頭の排他ロック拒否（`SYNC_IN_PROGRESS_ERROR_MESSAGE` / `DESTRUCTIVE_OPERATION_IN_PROGRESS_ERROR_MESSAGE`）は `notifySyncState` を発火しないため、誤ってクールダウンへ入らない。
  - 手動同期（「今すぐ同期」・「一時許可で 1 回だけ同期する」）は `lastFailureAtMs` を参照せず常に即時実行可能であり、成功時は既存の `!state.inFlight && state.lastOutcome === 'succeeded'` 分岐で即座に `lastFailureAtMs = null` に戻る。

### 3.4 PR 2 回帰テスト方針

- `tests/syncService.test.ts`：
  1. アクティブボトルに不正日付（`20260-05-01`）または小数 `vintageYear`（`2020.5`）がある状態で `executeFullSync` を呼ぶと、`SyncError`（`errorCode === 'LOCAL_BOTTLE_INVALID'`）で停止し `fetch` が 0 回（GAS 未送信）であること。正常値で上書き保存後に同期・`validateBackupData` が通ること。
  2. 論理削除済みボトル（`deleted: true`）に不正日付／小数 `vintageYear` が残留していてもトームストーン限定修復により同期成功・ローカル正常化すること。一方で骨格破損（不正 `category` 等）を持つ `deleted: true` ボトルは `LOCAL_BOTTLE_INVALID` で停止すること。
- `tests/autoSyncService.test.ts`：
  1. 手動 `executeFullSync()` が失敗（`MASS_DELETE_BLOCKED` 等）した直後の `triggerAutoSync('background')` が 5 分間 `reason: 'failure_cooldown'` でスキップされ、5 分経過後または手動同期成功後に再開すること。
  2. `tryAcquireDestructiveSyncLock()` 保持中のロック拒否ではクールダウンが記録されないこと。

---

## 4. PR 3 詳細設計（独立 PR）：受信 `photoMetas` 検証＋相互参照整合（ゲート：重）

### 4.1 `validatePhotoSyncMeta` の新設と `validatePhotoRecord` 共通化（`src/domain/validation.ts`）

- `validatePhotoSyncMeta(raw: unknown, indexHint?: number | string): ValidationResult<PhotoSyncMeta>` を追加し、`id`（UUID）・`bottleId`（UUID）・`mimeType`（`'image/jpeg' | 'image/webp'`）・`contentHash`（64 桁 hex）・`width` / `height` / `byteSize`（正の整数）・`driveFileId`（`null` または非空トリム文字列）・`createdAt` / `updatedAt`（ISO UTC）・`deleted`（boolean）を厳密検証する。
- 返却データまたは検証範囲は `PhotoSyncMeta`（`dataUrl` 非保持）に限定し、既存の `validatePhotoRecord`（`L362-413`）は共通ヘルパーとして `validatePhotoSyncMeta` を再利用したうえで `dataUrl` 検証（`data:${mimeType};base64,` プレフィックス）を追加する構造へ統合する（検証ロジックの重複排除）。

### 4.2 相互参照整合検証 `validateSyncMetadataPhotoIntegrity`（`src/domain/validation.ts`）

`runPhase1SyncMetadata`（`src/services/syncService.ts`）で `validatedBottles` および `validatedPhotoMetas` が揃った直後・`reconcilePhotosWithBottles` 呼び出し**前**に実行し、1 件でも不整合があれば fail-closed 停止する。

1. **ID 重複禁止**:
   - `bottles` 内の重複 `bottle.id`、`photoMetas` 内の重複 `photo.id`、および同一ボトル `bottle.photoIds` 内の重複 `photoId` を拒否する。
2. **方向 1（`photoMeta` → `bottle`）**:
   - `meta.deleted === false`（有効写真）：親ボトル `parent = bottleMap.get(meta.bottleId)` が存在し、`parent.deleted === false` かつ `parent.photoIds.includes(meta.id)` であることを必須とする（孤立有効写真・削除済みボトルへの有効写真紐付けを拒否）。
   - `meta.deleted === true`（削除済みトームストーン）：親ボトル不在・`parent.deleted === true`・`!parent.photoIds.includes(meta.id)` は正規トームストーンとして**許容**する。ただし `parent && !parent.deleted && parent.photoIds.includes(meta.id)`（有効ボトルが参照しているのに写真メタが `deleted: true`）は GAS Step C の正規化不変条件と矛盾するため拒否する。
3. **方向 2（`bottle.photoIds` → `photoMeta`）**:
   - `bottle.deleted === false`（有効ボトル）：`bottle.photoIds` の各 `pid` について ①`meta = photoMetaMap.get(pid)` が存在すること（他端末が Phase 2 未完了の `driveFileId: null` 写真であっても GAS `Photos` シートにはメタ行が存在する）、②`meta.bottleId === bottle.id` であること（これにより別ボトル間の同一 `photoId` 重複所有も自動遮断）、③`meta.deleted === false` であることを必須とする。
   - `bottle.deleted === true`（旧形式の削除済みボトル互換：`tests/syncService.test.ts:759` 対応）：`bottle.photoIds` が空でなく `meta = photoMetaMap.get(pid)` が存在する場合、`meta.bottleId === bottle.id` であることのみ検査し、正規化処理を阻害しない。
4. **エラー送出・非破壊性・既存テストフィクスチャ整合**:
   - エラー時は `notify('error', errMsg)` のうえ `new SyncError(errMsg, 'INVALID_REMOTE_METADATA')` を送出し、`reconcilePhotosWithBottles`・`updatePhotoDriveFileId`・Phase 2/3・Phase 4 コミットへ一切進まずローカル DB を無変更に保つ。
   - ※ 既存テスト `tests/syncService.test.ts:777`（`contentHash: 'hash-legacy-99'`）および `L848`（`contentHash: 'hash-del-2'`）は実 GAS（`gas/Code.gs:350`）が既に要求する 64 桁 hex に合っていない旧モックのため、PR 3 実装時に 64 桁 hex モックへ合わせる。

### 4.3 PR 3 回帰テスト方針

- `tests/validation.test.ts`：
  - `validatePhotoSyncMeta` の正常系（`driveFileId: null` 含む）および各フィールド不正系（`contentHash`・非整数寸法/`byteSize`・空文字 `driveFileId`・不正 `mimeType`・不正日時・`deleted` 非真偽値）。
  - `validateSyncMetadataPhotoIntegrity` の正常系（有効相互参照、未アップロード `driveFileId: null`、削除済みトームストーン、旧形式削除済みボトル互換）および異常系（重複 `bottle.id` / `photo.id` / `photoIds` 内重複、孤立有効写真、削除済みボトル紐付き有効写真、有効ボトル `photoIds` の欠損／`bottleId` 不一致／`deleted: true` 矛盾）。
- `tests/syncService.test.ts`：
  - 不正 `photoMetas` エントリまたは相互参照不整合を含む Phase 1 応答に対し、`SyncError`（`errorCode === 'INVALID_REMOTE_METADATA'`）で停止し、Phase 2/3 通信・`updatePhotoDriveFileId`・ローカル DB（ボトル・写真・`lastSyncAt`）を一切変更しないこと。
  - 本番 GAS ハーネス結合（`driveFileId: null` 未到着写真、削除済みトームストーン含む）が従来どおり成功すること。

---

## 5. 各 PR の設計条件チェックリスト（PR 本文転記用）

### 5.1 PR 1（ゲート：中 — `[R2-M1]` ローカル入力検証の補完）
- [ ] **状態変更日付の厳格化**: `transitionBottleStatus` が `unopened` 以外の不正な `dateOverride`（5 桁年・1900 年未満・存在しない暦日等）を例外で拒否し、`BottleDetailModal` が保存前にインラインエラー表示＋送信中ガードを行うこと。
- [ ] **数値属性の整数制約統一**: `geminiParser.ts`（警告付き `null` 化）、`categories.ts`（`sanitizeCategoryAttributes` での `Number.isInteger` 強制）、`bottleForm.ts`（保存前エラー返却）、`CategoryAttributesSection.tsx`（`step={1}`）のすべてで小数・非整数を通過させないこと。
- [ ] **スコープ厳守と標準検証**: 同期・保存プロトコルやデータ形式を変えず、ロジック回帰テスト（`bottleUtils` / `geminiImport` / `bottleForm` / `validation`）を追加した上で `npm run verify`（全 6 ステップ）が exit 0 であること。

### 5.2 PR 2（ゲート：重 — `[R2-M1]` Phase 1 送信前検証＋回復＆`[R2-S1]` クールダウン連携）
- [ ] **Phase 1 送信前ボトル検証と GAS 非改変**: `runPhase1SyncMetadata` で `postToGas` 呼び出し前に全送信ボトルを `validateBottleRecord` で検査し、不正時は通信せず `SyncError(..., 'LOCAL_BOTTLE_INVALID')` で中止すること（`gas/Code.gs`・プロトコル・シートスキーマは不変）。
- [ ] **既存不正ローカルレコードの回復保証**: アクティブボトル不正時は無断改変せず対象銘柄名・エラー箇所・編集画面での修正手順を示して fail-closed 停止し、`deleted: true` トームストーンの任意項目不整合のみ限定修復で同期回復できること（骨格破損時は初期化案内で fail-closed）。
- [ ] **手動同期失敗の自動同期クールダウン連携**: `autoSyncService.ts` が `subscribeSyncState` で手動同期失敗（排他ロック拒否・自動同期自身を除く）を検知してクールダウンを開始し、手動成功または 5 分経過で解除されること。
- [ ] **回帰テストと標準検証**: `tests/syncService.test.ts`（アクティブ不正停止＋修正回復・トームストーン限定修復・骨格破損停止）および `tests/autoSyncService.test.ts`（手動失敗クールダウン・ロック除外）が追加され、`npm run verify`（全 6 ステップ）が exit 0 であること。

### 5.3 PR 3（ゲート：重・独立 PR — 受信 `photoMetas` 検証＋相互参照整合）
- [ ] **独立 PR スコープと `validatePhotoSyncMeta` 共通化**: PR #78 Codex 指摘対象のみに閉じ、`validatePhotoSyncMeta` を新設して `validatePhotoRecord` と検証ロジックを重複なく共通化すること。
- [ ] **受信メタ相互参照の fail-closed 検証**: `runPhase1SyncMetadata` で `reconcilePhotosWithBottles`・`updatePhotoDriveFileId` より前に全 `photoMetas` と `bottles[].photoIds` × `photoMetas[].bottleId` の双方向整合（および重複 ID 禁止・削除済みトームストーン互換）を検証し、不整合時は `SyncError(..., 'INVALID_REMOTE_METADATA')` で中止してローカル DB・Phase 2/3 へ波及させないこと。
- [ ] **互換性と標準検証**: `tests/validation.test.ts` および `tests/syncService.test.ts`（既存旧ハッシュモック整合＋GAS 結合含む）に回帰テストを追加し、`npm run verify`（全 6 ステップ）が exit 0 であること。

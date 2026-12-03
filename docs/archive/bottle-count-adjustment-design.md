# sake-collection 本数の直接調整 機能設計書

作成日: 2026-11-29
作成者: Argon (Antigravity)
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）
参照文書: [AGENTS.md](../../AGENTS.md) ／ [requirements.md](../requirements.md) ／ [architecture.md](../architecture.md) ／ [step1-design.md](step1-design.md) ／ [wide-layout-design.md](wide-layout-design.md) ／ [bulk-open-design.md](bulk-open-design.md)

---

## 1. 目的・完了条件・不変条件

### 目的
同じ銘柄（同一 `groupKey`：種類＋正規化銘柄名＋容量＋ワイン/スパークリングワインのヴィンテージ年）について、「いま何本持っていて、そのうち何本が開封済みか」を、ボトルの新規登録・個別削除や1本ずつの状態変更画面を往復することなく、**数字を直接 `−` ／ `+` で変更して調整できる**ようにする。

### 完了条件
1. 入口（複数本銘柄のグループ詳細シートおよび1本／複数本のボトル詳細モーダル）と操作 UI の仕様が確定していること。
2. 数字の変更（本数を増やす／減らす、開封数を増やす／減らすの4操作、およびそれらの組み合わせ）を、`BottleRecord` の追加・論理削除・状態遷移へ一意かつ最小変更で対応させる規則が確定していること。
3. 設計上の判断が必要な論点（特に「本数を減らすときの対象ボトル選定」「減少時の扱い」「開封済みを未開封に戻すときの開封日の扱い」「増加時の写真コピー」「所持本数の下限」）について、推奨案・代替案・採用理由が明記されていること。
4. 「持っている本数」の数え方（飲み切り・手放した記録を在庫に含めない前提、および一覧絞り込み中との整合）が確認・明文化されていること。
5. ドメインロジックおよびストレージ・同期整合性を検証する恒常テスト方針、PR 分割案、設計条件チェックリスト、受入確認手順が定義されていること。

### 変えてはいけないこと（不変条件）
- **`BottleRecord` / `PhotoRecord` / `BackupData` のデータ形式は完全不変**（`src/types/sake.ts` は変更しない）。
- **1本＝1レコードの現行モデルを厳守する**（銘柄ごとの本数フィールドや開封数フィールドは新設しない）。
- **同期プロトコル・LWW マージ・GAS・Cloudflare Functions は完全不変**（`src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `functions/*` は変更しない）。
- **一覧の並び順・グループ化規則・検索絞り込み規則は完全不変**（`src/domain/sortAndGroup.ts`, `src/domain/searchAndFilter.ts` は変更しない）。
- **既存の1本ずつの状態変更 UI（`BottleDetailModal` の「状態と日付」セクション）および「まとめて開封」選択モードは壊さない**。
- **`BottleCard` の見た目・`aspect-[3/4]`・`object-[50%_90%]` は完全不変**（`BottleCard.tsx` は変更しない）。
- **画面文言は日本語、コード識別子は英語**。`@ts-ignore` / `eslint-disable` / 安易な `any` を入れない。

---

## 2. 「持っている本数」の数え方（前提の確認）

### 2.1 在庫の定義（飲み切り・手放したは含めない）
- 本機能で扱う **「持っている本数（所持本数）」は、「いま家にある酒」＝ `deleted === false && (status === 'unopened' || status === 'opened')` のボトル本数のみ** とする。
- **`finished`（飲み切り）および `disposed`（手放した）は在庫（所持本数）に含めない**。
- **根拠**：
  1. `docs/requirements.md` §4 に「普段の一覧に載るのは『いま家にある酒』（未開封・開封済み）。本数に飲み切り・手放したは含めない」と確定している。
  2. `src/domain/sortAndGroup.ts` の `groupBottlesForDisplay` がすでに `!b.deleted && (b.status === 'unopened' || b.status === 'opened')` のみを対象に同一 `groupKey` で集計しており、一覧の本数バッジと 100% 一致する。
- **不変関係式**：
  - 同一 `groupKey` に属する未削除の在庫ボトル群について、常に以下が成り立つ。
    - `totalCount`（所持本数） = `unopenedCount`（未開封） + `openedCount`（開封済み）
    - `0 <= openedCount <= totalCount`

### 2.2 一覧絞り込み中・履歴レコード存在時の整合ルール
- **絞り込み状態に左右されず、常に「実在庫全件」を母数にする**：
  - 「いま家にある酒」一覧では状態フィルタ（例：「未開封のみ」「開封済みのみ」）により `inventoryGroups` の表示本数が一部に絞られることがある。
  - たとえば同一銘柄に「未開封 1本＋開封済み 1本（計 2本）」がある状態で「未開封のみ」に絞り込んで開いた場合、フィルタ後の 1本だけを母数にすると「所持 1本・開封済み 0本」と誤認され、実在庫と矛盾する。
  - そのため、本数調整の入口表示および調整モーダルでは、常に **フィルタ前の全在庫（`inventoryBottles`）から同一 `groupKey` で抽出した実在庫全件** を対象とする。
  - 絞り込み表示中のグループ本数と実在庫本数が異なる場合は、モーダル内に「※ 絞り込み条件にかかわらず、この銘柄の在庫全体（全N本）を表示しています。」と明記する。
- **同一銘柄の履歴（飲み切り・手放した）がある場合の補助表示**：
  - 同じ `groupKey` の未削除レコードに `finished` または `disposed` が 1本以上存在する場合、モーダル内に補足テキスト（例：`※ 履歴の飲み切り 2本・手放した 1本は所持本数に含みません`）を表示し、履歴レコードに影響しないことを明確にする。

---

## 3. 設計上の主要判断事項（推奨案と理由）

本機能には UX とデータ保護に関わる 7 つの設計判断ポイントがある。以下に推奨案・代替案・採用理由を明記する。

| # | 判断論点 | 推奨案 | 主な理由 |
| :-: | :--- | :--- | :--- |
| 1 | 反映タイミング | **モーダル内でステージングし「変更を保存」で一括適用** | 誤タップによる即時削除・開封日消失を防ぎ、複数操作を最小変更かつ単一トランザクションで適用できる |
| 2 | 本数を減らすときの対象ボトル選定 | **ハイブリッド方式：情報保護スコア＋順序で自動選定し、個体差があればモーダル内で確認・差し替え可能** | 同一条件の複数本はワンタップで速く減らせ、購入日・価格・メモが異なる個体は意図せず消す事故を防げる |
| 3 | 本数を減らすときのレコード処理種別 | **減少発生時のみ「飲み切り／手放した／削除」を選択可能（安全側の既定：`飲み切り`）** | 論理削除はローカル写真が即物理削除され UI 復元不可のため、可逆な「飲み切り」を既定とし 1タップで「削除」へ切替可能にする |
| 4 | 開封済みを未開封に戻すときの開封日の扱い | **現行スキーマ厳守で `openedDate: null` クリア**（＋`openedDate === null` 個体を優先選定＋事前警告表示） | `validateBottleRecord` の必須制約（未開封は全日付 `null`）とスキーマ不変条件を満たしつつ、誤消失リスクを最小化する |
| 5 | 本数を増やすときの写真の扱い | **グループの代表写真 1枚のみを新 UUID でクローン** | 元ボトルが飲み切り／削除されても在庫一覧・詳細の写真が維持され、全枚複製による IndexedDB・バックアップ肥大化を抑えられる |
| 6 | 所持本数の下限 | **`0` 本まで許容**（0本時は一覧から外れる／消える警告を明示） | 最後の 1本を 0本にしたいケースも自然に完結でき、ステージング確認＋既定「飲み切り」で安全性も担保できる |
| 7 | 開封数 `+` が所持本数と等しいときの挙動 | **`targetOpened === targetTotal` で `+` ボタンを無効化（自動連動しない）** | 「開封数を増やしただけなのに所持本数まで増えてしまった」誤操作を防ぐ |

### 判断 1：反映タイミング（即時反映 vs ステージング＋一括適用）
- **推奨案：モーダル内でステージングし、「変更を保存」で単一トランザクション一括適用する**。
- **比較検討**：
  - *代替案（不採用）：`−` / `+` を押すたびに即座に IndexedDB へ反映*
    - 誤タップ 1回で即座にレコード論理削除＋写真物理削除、または `openedDate` クリアが確定してしまい取り返しがつかない。
    - 「所持 3→2、開封 1→0」と操作する途中で「開封済みが残り未開封が消える」など操作順序依存の不要な変更が生じる。
    - 購入日・価格の違う個体を確認・選択する余地がない。
  - *推奨案の利点*：
    - 調整中に何度 `−` / `+` を往復しても確定前なら DB は無傷（開封数を減らして戻せば元の `openedDate` は一切失われない）。
    - 最終的な `(targetTotal, targetOpened)` と現在値 `(currentTotal, currentOpened)` から **数学的に最小の変更差分** を算出し、単一トランザクションで原子的に保存できる。
    - 既存の `BulkOpenConfirmModal` と同じ「内容確認 → 確定保存」の操作思想で一貫する。

### 判断 2：本数を減らすときにどのボトルを対象にするか（個体差への対応）
- **背景**：同じ `groupKey` でも、1本ごとに `purchaseDate`・`purchasePriceYen`・`purchasePlace`・`tastingNote`・`openedDate`・`wantToBuyAgain`・写真枚数が異なり得る。
- **推奨案：ハイブリッド方式（安全な既定自動選定 ＋ 個体差がある場合のモーダル内確認・差し替え UI）**。
- **既定の自動選定ルール（完全に決定的な順序）**：
  1. **処理種別が「削除（`delete`）」の場合（情報保護優先 → LIFO）**：
     - 誤登録や本数修正で記録を消す操作のため、**手入力の個別情報が少ないボトルから優先的に対象にする**。
     - 個別情報保護スコア `calculateIndividualInfoScore(bottle)` を以下で算出する（低いほど優先的に削除候補）：
       - `tastingNote.trim().length > 0`：`+4`
       - `purchaseInfo.purchasePriceYen !== null`：`+2`
       - `purchaseInfo.purchaseDate !== null`：`+2`
       - `wantToBuyAgain === true`：`+2`
       - `purchaseInfo.purchasePlace.trim().length > 0`：`+1`
       - `openedDate !== null`：`+1`
       - `photoIds.length > 0`：`+1`
     - スコア昇順（情報が少ない順）→ 同点なら **新しい登録順（LIFO：`createdAt` 降順 → 有効購入日 降順 → `id` 降順）**。
       - 理由：直前に余分に増やした・重複登録したボトルが最新である可能性が高いため。
  2. **処理種別が「飲み切り（`finished`）」または「手放した（`disposed`）」の場合（FIFO）**：
     - 実際に飲み切る・消費するボトルは古く開けた瓶／古く買った瓶が自然であり、記録も履歴に丸ごと残るため情報を失わない。
     - **開封済みプールからの選定**：`openedDate` が入っているものを優先して **古い開封日順（`openedDate` 昇順、`null` は後ろ）** → 有効購入日 昇順 → `createdAt` 昇順 → `id` 昇順。
     - **未開封プールからの選定**：**古い有効購入日順（`getEffectivePurchaseDate` 昇順）** → `createdAt` 昇順 → `id` 昇順。
- **個体差がある場合の「対象ボトル確認・差し替え UI」**：
  - 候補プールの中で、選択必要数 `k` が `0 < k < candidates.length` を満たすとき、候補間で **個体差（`purchaseDate`, `purchasePriceYen`, `purchasePlace`, `tastingNote`, `wantToBuyAgain`, `openedDate`, `photoIds.length` のいずれかの差異）があるか** を純粋関数 `hasBottleIndividualDifferences` で判定する。
  - **個体差がある場合**：モーダル内の「対象となるボトルの確認」セクションを **自動展開** し、自動選定されたボトルにチェックが入った状態で全候補（状態・購入日・購入価格・開封日・感想メモ抜粋を表示）を並べる。ユーザーはそのまま保存してもよく、別個体をタップして対象を差し替えることもできる（必要本数 `k` と一致するようチェック数を管理）。
  - **個体差がない場合**（例：まとめ買い一括登録した同一条件の3本）：折りたたんだ簡潔サマリー（例：`未開封 1本を飲み切りにします`）とし、必要に応じて「対象ボトルを確認・変更する」リンクから展開できる。
- **代替案との比較**：
  - *案A（自動選定のみ・差し替え不可）*：購入価格やメモの入った意図しない1本が選ばれたときに修正できない。
  - *案B（毎回強制選択）*：同一条件のまとめ買い在庫でも毎回チェックが必要になり「数字でサッと調整」の快適さを損なう。
  - *推奨案（ハイブリッド）*：単純ケースは最小手数、個体差ケースは視認性と制御性を両立する。

### 判断 3：本数を減らすときのレコード処理種別（飲み切り／手放した／削除）
- **背景**：所持本数を減らす動機は「飲み切った（日常消費）」「人に譲った／手放した」「登録本数の誤りを修正したい（削除）」の 3 通りに分かれる。
- **推奨案**：
  - **所持本数が減る変更（`targetTotal < currentTotal`）のときだけ**、モーダル内に「減らした N本の扱い」セレクタ（3択：`飲み切り（飲んだ記録へ）`／`手放した`／`削除（記録を残さない）`）を表示する（本数増加のみ・開封数変更のみのときは非表示）。
  - **既定値は安全側の「飲み切り（飲んだ記録へ）」** とする。
  - **「飲み切り」「手放した」選択時**：日付入力欄（初期値＝当日、`YYYY-MM-DD` 変更・空欄化可）を表示し、`transitionBottleStatus` で履歴へ移動する。
  - **「削除」選択時**：赤系の警告ボックス（復元不可・写真も削除される旨）を表示し、主ボタンも赤系「変更を保存（N本を削除）」に変化させて誤操作を防ぐ。
- **既定値を「削除」ではなく「飲み切り」にする理由（トレードオフ明記）**：
  - `sake-collection` には「ゴミ箱（論理削除からの復元）」UI がなく、`deleteBottle` 実行時にローカル写真が即座に物理削除されるため、**誤って削除した場合の被害が大きい（不可逆）**。
  - 一方、誤って「飲み切り」にしても「飲んだ記録」タブから 100% 元の状態・写真・購入情報ごと復元（または削除）可能であり、**失敗時のダメージが非対称に小さい（フェイルセーフ）**。
  - 主ボタンに常に具体的な処理内容（例：`変更を保存（1本を飲み切りへ）`／`変更を保存（1本を削除）`）を明記することで、登録ミスを消したいユーザーも 1タップで「削除」に切り替えやすい。
  - ※ なお、運用上「本数調整は専ら棚卸し・登録数修正に使うため既定を『削除』にしたい」という判断になった場合も、初期値定数（`DEFAULT_REMOVAL_MODE`）の 1箇所変更だけで切り替えられる構造にしておく。

### 判断 4：開封済みを未開封に戻すときの開封日の扱い
- **推奨案：現行スキーマ・ドメイン規則に厳密に従い、`transitionBottleStatus(bottle, 'unopened', { nowIso })` により `openedDate`（および `finishedDate`, `disposedDate`）を必ず `null` にクリアする**。
- **理由と却下した代替案**：
  1. `src/domain/validation.ts`（`validateBottleRecord` L108–111）は `status === 'unopened'` のとき `openedDate === null && finishedDate === null && disposedDate === null` を必須制約としており、これに違反するとバックアップ書き出し・読み込みおよび同期整合性が壊れる。
  2. `BottleRecord` に「過去の開封日退避フィールド」を足す案は「データ形式を変更しない」不変条件に反する。
  3. `tastingNote` に旧開封日を自動追記する案はユーザーの感想メモを勝手に汚染するため不可。
- **データ消失を防ぐ 3 段の安全策**：
  1. **ステージング保護**：モーダル内で開封数を `−` しても、保存前に `+` で戻せば DB は一切変更されず元の `openedDate` がそのまま残る。
  2. **対象選定での保護**：複数の開封済みボトルから未開封へ戻す際、**`openedDate === null`（開封日未設定）の個体を最優先で選定**し、記録済みの開封日が消える頻度を減らす（次に `openedDate` が新しい順＝直近の誤開封を戻しやすい順）。個体差があれば確認・差し替えも可能。
  3. **事前警告の明示**：実際に `openedDate !== null` のボトルが 1本以上未開封へ戻る場合、適用ボタン付近に「未開封に戻すボトル（N本）の開封日はクリア（未設定）になります。」（既存の `BottleDetailModal` と同じトーン）を表示する。

### 判断 5：本数を増やすときの写真の扱い
- **推奨案：グループ内の代表写真 1枚のみを、追加ボトルごとに新しい UUID の `PhotoRecord` としてクローンする**。
- **比較検討**：
  - *案A（推奨）：代表写真 1枚のみ新 UUID でクローン*
    - 元のボトルが後から飲み切り・削除されても、残った在庫の一覧カード・詳細画面に写真が残り続ける。
    - 1本に 4〜5枚（裏ラベル・箱等）登録されている銘柄で `+` を複数回押しても、IndexedDB 容量・バックアップ JSON サイズの急増を抑えられる。
    - 既存の写真独立所有原則（別ボトル間で同じ `photoId` を共有しない）を厳守でき、`driveFileId: null`・同一 `contentHash` により GAS 同期時の Drive 重複排除とも完璧に噛み合う。
  - *案B：テンプレートボトルの全写真をクローン*
    - 既存の「同銘柄流用」「複数本一括登録」と同一だが、本数調整で手軽に増やした際に写真枚数×本数分だけ IndexedDB / バックアップが膨らみやすい。
  - *案C：写真なし（`photoIds: []`）で追加*
    - 追加したボトル単体の詳細を開くと「写真なし」になり、元のボトルを飲み切り／削除した瞬間に一覧カードの写真まで消えてしまうため不自然。
- **補完ルール**：テンプレートボトル自身に写真がない場合でも、同一グループ内の他ボトルに写真があれば `groupBottlesForDisplay` と同じ規則で代表写真を解決し、それをクローン元とする。グループ全体に写真が 1枚もない場合は `photoIds: [], primaryPhotoId: null` で追加する。

### 判断 6：所持本数の下限（`0` 本許容 vs `1` 本下限）
- **推奨案：下限は `0` 本（`MIN_TOTAL_COUNT = 0`）を許容する**。
- **理由**：
  - 最後の 1本を飲み切った／手放した／誤登録で消したいときに、ステッパーの `−` が押せないとユーザーは一旦閉じて詳細モーダルの別ボタンを探し直す必要が生じる。
  - ステージング方式＋既定「飲み切り」＋ 0本到達時の明示警告（「所持本数が 0本 になるため、この銘柄は『いま家にある酒』一覧から外れます」／削除時は「この銘柄の在庫がすべて削除されます（復元できません）」）により、誤操作リスクを十分抑えられる。
- **上限ルール**：
  - 合計上限：`maxTotal = Math.max(99, currentTotal)`（仮に既存データが 100本以上でも現在値を壊さず減らせる）。
  - 1回の操作での最大追加本数：`MAX_ADD_PER_OPERATION = 20`（大量クローンによるメモリ・IndexedDB 負荷を防止。20本超増やしたい場合は再度開けば追加可能）。

### 判断 7：開封数 `+` が所持本数に到達しているときの挙動
- **推奨案：`targetOpened === targetTotal` のときは開封数 `+` ボタンを `disabled` にし、所持本数を自動増加させない**。
- **理由**：「持っている本数」と「そのうち開封済みの本数」は親子関係（`0 <= opened <= total`）であり、開封数の `+` 連打で意図せず在庫本数（新規ボトルレコード）まで増えてしまう事故を防ぐ。逆に所持本数を `−` して `targetTotal < targetOpened` になる場合のみ、`targetOpened` を `targetTotal` へ自動クランプする（不変条件の常時維持）。

---

## 4. 入口と操作 UI の設計

### 4.1 入口の配置（2箇所）

| 入口 | 対象銘柄 | 表示条件 | 配置位置・見た目 |
| :--- | :--- | :--- | :--- |
| **入口①：`GroupDetailSheet`** | 複数本（2本以上）の同一銘柄 | **通常モード時（`!selectionMode`）のみ**（まとめて開封の選択モード中は非表示） | ヘッダー直下の在庫サマリーバーに `所持 N本（開封済み M本・未開封 K本）` ＋右端に **「本数を調整」** ボタン（`min-h-touch`） |
| **入口②：`BottleDetailModal`** | 単一（1本）銘柄、および複数本銘柄の個体詳細 | **在庫中のボトル（`status === 'unopened' || status === 'opened'`）かつ未削除のときのみ**（`finished` / `disposed` の履歴詳細では非表示） | 右ペイン・銘柄名の下（「状態と日付」カードの直上）にコンパクトな「この銘柄の在庫」カード（`在庫: 全N本（開封済み M本・未開封 K本）` ＋右端 **「本数を調整」** ボタン、`min-h-touch`） |

- **なぜ `BottleDetailModal` にも入口が必須か**：
  - 現行の `App.tsx`（L231–235）では、在庫 1本の銘柄カードをタップすると `GroupDetailSheet` を経由せず直接 `BottleDetailModal` が開く。
  - `BottleDetailModal` に入口がないと「いま 1本持っている銘柄を買い足して 2本にする」「1本を 0本にする」操作が直接調整から行えない。
- **なぜ `BottleCard`（一覧カード）に直接 `−` / `+` を置かないか**：
  - スマホ 2列グリッドの写真中心カードに `min-h-touch`（44px 以上）のボタンを 4つ載せると視覚・誤タップ両面で破綻し、また `<button>` 入れ子による HTML / a11y 違反になるため。

### 4.2 操作モーダル UI（新規：`BottleCountAdjustmentModal`）

- **レイアウト・重ね順**：
  - `fixed inset-0 z-[60]`（`GroupDetailSheet`・`BottleDetailModal` の `z-50` より前面、`ExplanationCorrectionModal` と同層）。
  - モーダル本体：`w-full max-w-md sm:max-w-lg rounded-t-3xl sm:rounded-3xl max-h-[88dvh] flex flex-col`（スマホは下寄せシート風・PC は中央ダイアログ、`wide-layout-design.md` 準拠）。
  - `role="dialog"`, `aria-modal="true"`, `aria-label="本数の調整"`。

- **モーダル内セクション構成（上から順）**：
  1. **ヘッダー**：
     - タイトル「本数の調整」、種類バッジ・ヴィンテージ年・容量・銘柄名、閉じるボタン。
     - 補助注記（該当時のみ）：
       - 絞り込みと実在庫が異なる場合：`※ 絞り込み条件にかかわらず、この銘柄の在庫全体を表示しています。`
       - 同一銘柄の履歴がある場合：`※ 飲み切り X本・手放した Y本は履歴のため所持本数に含みません。`
  2. **数値ステッパー領域（2行）**：
     - **行 1：持っている本数（在庫）**
       - 左：ラベル「持っている本数」＋現在値サブ表示（例：`現在 3本`）
       - 右：`[ − ]` ボタン（`min-h-touch min-w-touch`, `disabled={targetTotal <= 0}`） / 大きな数字表示（例：`3`） / `[ + ]` ボタン（`min-h-touch min-w-touch`, `disabled={targetTotal >= maxAllowedTotal}`）
     - **行 2：うち開封済み**
       - 左：ラベル「うち開封済み」＋現在値サブ表示（例：`現在 1本`）
       - 右：`[ − ]` ボタン（`min-h-touch min-w-touch`, `disabled={targetOpened <= 0}`） / 大きな数字表示（例：`1`） / `[ + ]` ボタン（`min-h-touch min-w-touch`, `disabled={targetOpened >= targetTotal}`）
     - **内訳サマリー行**：`変更後の内訳：未開封 U1本 ／ 開封済み O1本（合計 T1本）`
  3. **変更内容プレビュー（差分があるときのみ表示）**：
     - 算出された最小差分を日本語の箇条書きバッジで即時表示：
       - 例：`新規ボトルを 2本 追加（未開封 2本）`
       - 例：`既存の未開封 1本を開封済みに変更`
       - 例：`既存の開封済み 1本を未開封に戻す`
       - 例：`既存の開封済み 1本を飲み切りに変更`
  4. **条件付きオプション領域（必要な操作が発生したときのみ動的に表示）**：
     - **(a) 開封が増える場合（`openExistingCount + addOpenedCount > 0`）**：
       - 開封日入力欄（`<input type="date">`、初期値＝当日）＋クイックボタン「今日にする」「日付を空欄にする」。
       - `validateBulkOpenedDate` と同等の暦日検証。不正日付時はエラー表示し保存ボタンを無効化。
     - **(b) 本数が減る場合（`removeCount > 0`）**：
       - **「減らした N本の扱い」3択セグメント**：
         - `飲み切り（飲んだ記録へ）`（既定）
         - `手放した`
         - `削除（記録を残さない）`
       - `飲み切り` または `手放した` 選択時：日付入力欄（初期値＝当日、「今日にする」「日付を空欄にする」付き）。
       - `削除` 選択時：赤系警告バナー（削除されたボトルと写真は復元できない旨＋個別メモや購入情報を持つボトルが含まれる場合はその旨を明示）。
       - `targetTotal === 0` の場合：在庫ゼロ警告バナー。
     - **(c) 未開封に戻すボトルに `openedDate !== null` が含まれる場合**：
       - アンバー系注意バナー：`未開封に戻すボトル（N本）の開封日はクリア（未設定）になります。`
     - **(d) 対象ボトルの確認・差し替えセクション（既存ボトルへの変更・削減がある場合）**：
       - 対象操作ごと（削除・飲み切り・手放し／開封／未開封戻し）に、候補プール内の個体差がある場合は **自動展開**、個体差がない場合は折りたたみトグル表示。
       - 各候補行に状態バッジ・購入日・購入価格・開封日・感想メモ（1行抜粋）を表示し、タップで対象個体を差し替え可能（必要本数と一致するよう制御）。
  5. **エラー表示（DB 保存失敗・競合エラー時）**：
     - モーダル内に赤系エラーメッセージを表示し、入力状態を維持する。
  6. **フッター**：
     - 「キャンセル」ボタン（`min-h-touch`、変更を破棄して閉じる）
     - 主ボタン（`min-h-touch`、変更なしまたはバリデーションエラーまたは送信中は `disabled`）：
       - 変更なし：`変更がありません`
       - 通常変更：`変更を保存`（例：削除を含むときは赤系 `変更を保存（N本を削除）`、飲み切りを含むときは `変更を保存（N本を飲み切りへ）`）
       - 送信中：`保存中...`（二重送信防止）

### 4.3 適用後の画面遷移と完了通知

| 起動元 | 調整後の状態 | モーダル／シート遷移 | 完了通知の表示先 |
| :--- | :--- | :--- | :--- |
| `GroupDetailSheet` | 残在庫 **2本以上** | 調整モーダルのみ閉じ、`GroupDetailSheet` は最新在庫で表示継続 | `GroupDetailSheet` 上部の軽量通知バナー |
| `GroupDetailSheet` | 残在庫 **1本** または **0本** | 調整モーダルと `GroupDetailSheet` を閉じる（1本は一覧で単一カード、0本は一覧から除外されるため） | 「いま家にある酒」一覧上部の軽量通知バナー |
| `BottleDetailModal` | 開いていた個体が **在庫に残存**（状態変更含む） | 調整モーダルを閉じ、`BottleDetailModal` を最新レコードで更新（背後に `GroupDetailSheet` があり残在庫 < 2 ならシートは閉じる） | `BottleDetailModal` 内の軽量通知バナー |
| `BottleDetailModal` | 開いていた個体が **削除 / 飲み切り / 手放した** になった | 調整モーダルと `BottleDetailModal` を閉じる（背後に `GroupDetailSheet` があり残在庫 >= 2 ならシート最新表示、残在庫 < 2 ならシートも閉じる） | 残った `GroupDetailSheet` 内、または「いま家にある酒」一覧上部の通知バナー |

### 4.4 体験フロー図

```mermaid
flowchart TD
    Grid["いま家にある酒一覧（BottleGrid）"] -->|"1本カードタップ"| Detail["BottleDetailModal<br/>（在庫バー「本数を調整」）"]
    Grid -->|"2本以上カードタップ"| Sheet["GroupDetailSheet<br/>（在庫バー「本数を調整」）"]
    Sheet -->|"個体タップ"| Detail

    Sheet -->|"「本数を調整」"| Modal["BottleCountAdjustmentModal<br/>（実在庫全件を母数に読込）"]
    Detail -->|"「本数を調整」"| Modal

    Modal -->|"所持 +/-・開封 +/-"| Stage["ローカルで目標本数を調整<br/>（最小差分と対象候補をリアルタイム計算）"]
    Stage --> DiffCheck{"変更種別に応じた<br/>オプション表示"}
    DiffCheck -->|"開封増あり"| OpenDate["開封日指定（既定: 今日 / 空欄可）"]
    DiffCheck -->|"本数減あり"| RemoveMode["扱い選択: 飲み切り(既定) / 手放した / 削除<br/>＋個体差あれば対象ボトル一覧を自動展開"]
    DiffCheck -->|"開封減あり（日付あり）"| ClearWarn["開封日クリア注意を表示"]

    Stage -->|"「キャンセル」"| Cancel["DB未変更で閉じる"]
    Stage -->|"「変更を保存」"| Tx["applyBottleCountAdjustmentInDb<br/>（単一IDBトランザクション＋楽観的検証）"]
    Tx --> Refresh["useCollection.refresh()"]
    Refresh --> PostUI["残在庫と起動元に応じて画面同期<br/>＋完了通知表示（次回同期で自動伝播）"]
```

---

## 5. 数字の変更 → ボトルレコード変換規則（ドメイン仕様）

### 5.1 ステッパーの 4 操作と境界ルール
現在の実在庫を `U0`（未開封数）、`O0`（開封済み数）、`T0 = U0 + O0`（所持本数）とし、編集中目標値を `(targetTotal, targetOpened)` とする。

1. **本数を増やす（所持 `+`）**：
   - `maxTotal = Math.min(Math.max(99, T0), T0 + 20)`
   - `targetTotal < maxTotal` のとき `targetTotal + 1`（`targetOpened` は維持 → 未開封が 1本増える）。
2. **本数を減らす（所持 `−`）**：
   - `targetTotal > 0` のとき `nextTotal = targetTotal - 1`。
   - `nextOpened = Math.min(targetOpened, nextTotal)`（不変条件 `0 <= targetOpened <= targetTotal` を自動維持）。
3. **開封数を増やす（開封 `+`）**：
   - `targetOpened < targetTotal` のとき `targetOpened + 1`（`targetTotal` は維持）。
   - `targetOpened === targetTotal` のときは無効（`disabled`）。
4. **開封数を減らす（開封 `−`）**：
   - `targetOpened > 0` のとき `targetOpened - 1`（`targetTotal` は維持 → 未開封が 1本増える）。

### 5.2 最小差分分解アルゴリズム（全パターン統一式）
目標値 `(T1, O1)`（ここで `U1 = T1 - O1 >= 0`, `O1 >= 0`）に対し、必要な 6 種類の操作本数を以下の閉じた式で一意に算出する（`computeCountAdjustmentDeltas`）：

```ts
export interface CountAdjustmentDeltas {
  /** 既存・開封済みから削減（削除 / 飲み切り / 手放した）する本数 */
  removeOpenedCount: number;
  /** 既存・未開封から削減（削除 / 飲み切り / 手放した）する本数 */
  removeUnopenedCount: number;
  /** 既存・開封済みを未開封へ戻す本数 (opened -> unopened) */
  revertToUnopenedCount: number;
  /** 既存・未開封を開封済みへ変更する本数 (unopened -> opened) */
  openExistingCount: number;
  /** 新規ボトルを開封済みとして追加する本数 */
  addOpenedCount: number;
  /** 新規ボトルを未開封として追加する本数 */
  addUnopenedCount: number;
}
```

算出式：
1. `removeOpenedCount = Math.min(Math.max(0, T0 - T1), Math.max(0, O0 - O1))`
2. `removeUnopenedCount = Math.max(0, (T0 - T1) - removeOpenedCount)`
3. `revertToUnopenedCount = Math.max(0, (O0 - O1) - removeOpenedCount)`
4. `openExistingCount = Math.min(U0 - removeUnopenedCount, Math.max(0, O1 - O0))`
5. `addOpenedCount = Math.max(0, (O1 - O0) - openExistingCount)`
6. `addUnopenedCount = Math.max(0, (T1 - T0) - addOpenedCount)`

#### 全 9 パターン（`ΔT` × `ΔO`）の挙動検証表

| # | `ΔT = T1 - T0` | `ΔO = O1 - O0` | 例（`(U0, O0) → (U1, O1)`） | 実行されるレコード操作（最小変更） |
| :-: | :-: | :-: | :--- | :--- |
| 1 | `= 0` | `= 0` | `(2, 1) → (2, 1)` | 変更なし（No-op） |
| 2 | `= 0` | `> 0` | `(2, 1) → (1, 2)` | 既存未開封 1本を `opened` へ遷移 |
| 3 | `= 0` | `< 0` | `(1, 2) → (2, 1)` | 既存開封済み 1本を `unopened` へ遷移（`openedDate: null`） |
| 4 | `> 0` | `= 0` | `(1, 1) → (3, 1)` | 新規 `unopened` を 2本追加（既存無変更） |
| 5 | `> 0` | `> 0` | `(1, 0) → (1, 1)` / `(0, 1) → (1, 2)` | まず既存未開封を開封し（最大 `U0` 本）、足りない開封分を新規 `opened` 追加、残り増加分を新規 `unopened` 追加 |
| 6 | `> 0` | `< 0` | `(0, 2) → (2, 1)` | 既存開封済み 1本を `unopened` へ戻し、新規 `unopened` を 1本追加 |
| 7 | `< 0` | `= 0` | `(2, 1) → (1, 1)` | 既存未開封 1本を削減（開封済み無変更） |
| 8 | `< 0` | `< 0` | `(2, 1) → (2, 0)` / `(2, 2) → (1, 0)` / `(0, 3) → (1, 1)` | まず既存開封済みから `min(R, D)` 本を削減。`R > D` なら残り `R - D` 本を未開封から削減、`D > R` なら残り `D - R` 本の開封済みを `unopened` へ戻す |
| 9 | `< 0` | `> 0` | `(3, 0) → (1, 1)` | 既存未開封から 1本を削減し、残りの未開封から 1本を `opened` へ遷移 |

#### 数学的保証（不変条件）
- **同時追加・削減の不在**：`(addOpenedCount + addUnopenedCount > 0) && (removeOpenedCount + removeUnopenedCount > 0)` は常に `false`。
- **同時開封・戻しの不在**：`(openExistingCount + addOpenedCount > 0) && (revertToUnopenedCount > 0)` は常に `false`。
- **プール上限の厳守**：
  - `removeOpenedCount + revertToUnopenedCount <= O0`
  - `removeUnopenedCount + openExistingCount <= U0`
- **対象集合の排他性（Disjointness）**：
  - 未開封プールに対する `removeUnopenedIds` と `openExistingIds` は必ず互いに素（`removeUnopenedIds ∩ openExistingIds = ∅`）。
  - 開封済みプールに対する `removeOpenedIds` と `revertToUnopenedIds` は必ず互いに素（`removeOpenedIds ∩ revertToUnopenedIds = ∅`）。
- **最終一致**：適用後の在庫は必ず未開封 `U1` 本・開封済み `O1` 本・合計 `T1` 本に一致し、未対象ボトルのレコードと `updatedAt` は一切変更されない。

### 5.3 各操作のレコード生成・更新詳細

#### (A) 本数を増やす（`addUnopenedCount` / `addOpenedCount`）
- **テンプレート構築（`buildAdditionTemplateFromGroup`）**：
  - 同一 `groupKey` の在庫ボトル群（`compareBottles` 順の先頭 `primaryBottle` を基準）から銘柄共通項目を抽出する。
  - 以下の項目を引き継ぐ：
    - `name`, `category`, `volumeMl`（`primaryBottle` と完全一致させ `groupKey` 一致を保証）
    - `categoryAttributes`（`primaryBottle` をベースとし、未入力の任意項目のみグループ内の他ボトルから補完。ワイン・スパークリングワインの `vintageYear` は必ず `primaryBottle` と一致させる）
    - `abv`（`primaryBottle.abv`、null ならグループ内の最初の非 null 値）
    - `description`（`primaryBottle.description`、null ならグループ内の最初の非 null 値）
    - `sources`（ディープコピー、`primaryBottle` が空配列ならグループ内の最初の非空配列）
    - `referencePrice`（ディープコピー、`primaryBottle` が null ならグループ内の最初の非 null 値）
    - クローン元代表写真 ID（`primaryBottle.primaryPhotoId ?? primaryBottle.photoIds[0]`、なければグループ内で最初に写真を持つボトルの代表写真 ID。1枚のみ）
  - 以下の個体固有項目は必ずリセットする：
    - `id`：新規 UUID v4（`generateUuid()`）
    - `createdAt`, `updatedAt`：`nowIso`
    - `deleted`：`false`
    - `status`：`'unopened'` または `'opened'`
    - `openedDate`：`'unopened'` なら `null`、`'opened'` なら指定開封日（既定当日または `null`）
    - `finishedDate`, `disposedDate`：`null`
    - `purchaseInfo`：`{ purchaseDate: null, purchasePlace: '', purchasePriceYen: null }`
    - `tastingNote`：`''`
    - `wantToBuyAgain`：`false`
    - `userEditedFields`：`[]`
  - 写真クローン指示（代表写真がある場合のみ）：
    - 新規ボトル 1本につき新規写真 UUID を 1つ払い出し、`photoIds: [newPhotoId]`, `primaryPhotoId: newPhotoId` とし、`photosToClone` に `{ sourcePhotoId, newPhotoId, bottleId }` を追加する。

#### (B) 本数を減らす（`removeOpenedCount` / `removeUnopenedCount`）
- **`removalMode === 'finished'`（既定）**：
  - 対象ボトルそれぞれに `transitionBottleStatus(bottle, 'finished', { dateOverride: removalDate, nowIso })` を適用。
  - `opened` から `finished` への遷移では元の `openedDate` を維持、`unopened` から `finished` への遷移では `openedDate: null` のまま `finishedDate` が設定される（`validateBottleRecord` 適合）。
- **`removalMode === 'disposed'`**：
  - 対象ボトルそれぞれに `transitionBottleStatus(bottle, 'disposed', { dateOverride: removalDate, nowIso })` を適用。
- **`removalMode === 'delete'`**：
  - 対象ボトルそれぞれを論理削除レコードに変換：
    ```ts
    {
      ...bottle,
      deleted: true,
      updatedAt: nowIso,
      photoIds: [],
      primaryPhotoId: null,
    }
    ```
  - ストレージ層で、紐づく `PhotoRecord` を `photos` ストアから即座に物理削除し、`driveFileId !== null` の写真は `meta['pendingDeletedPhotos']` に `{ ...toPhotoSyncMeta(p), deleted: true, updatedAt: nowIso }` を退避する（既存の `deleteBottle` と完全同一の整合性保証）。

#### (C) 開封数を増やす（`openExistingCount`）
- 対象選定順（既定）：有効購入日 昇順（FIFO：`getEffectivePurchaseDate` 昇順）→ `createdAt` 昇順 → `id` 昇順。
- ユーザー差し替えがあれば検証済み ID を採用（`removeUnopenedIds` との重複を禁止）。
- 各対象に `transitionBottleStatus(bottle, 'opened', { dateOverride: openedDate, nowIso })` を適用。

#### (D) 開封数を減らす（`revertToUnopenedCount`）
- 対象選定順（既定）：**`openedDate === null` を最優先** → `openedDate` 降順（直近に開けた順）→ `createdAt` 降順 → `id` 降順。
- ユーザー差し替えがあれば検証済み ID を採用（`removeOpenedIds` との重複を禁止）。
- 各対象に `transitionBottleStatus(bottle, 'unopened', { nowIso })` を適用（`openedDate: null, finishedDate: null, disposedDate: null, updatedAt: nowIso`）。

---

## 6. アーキテクチャ・データ永続化・同期整合性

### 6.1 ドメイン純粋関数モジュール（新規：`src/domain/bottleCountAdjustment.ts`）

既存の `transitionBottleStatus`・`createNewBottle`（`src/domain/bottleUtils.ts`）、`compareBottles`・`generateGroupKey`・`getEffectivePurchaseDate`（`src/domain/sortAndGroup.ts`）、`isValidCalendarDate`（`src/domain/validation.ts`）、`validateBulkOpenedDate`（または共通のカレンダー日付検証）を再利用し、全ロジックを純粋関数として集約する。

#### 主要型定義
```ts
export type CountAdjustmentRemovalMode = 'finished' | 'disposed' | 'delete';

export const DEFAULT_REMOVAL_MODE: CountAdjustmentRemovalMode = 'finished';
export const MIN_TOTAL_COUNT = 0;
export const BASE_MAX_TOTAL_COUNT = 99;
export const MAX_ADD_PER_ADJUSTMENT = 20;

export interface CountAdjustmentTargetOverrides {
  removeOpenedIds?: string[];
  removeUnopenedIds?: string[];
  openExistingIds?: string[];
  revertToUnopenedIds?: string[];
}

export interface CountAdjustmentRequest {
  groupKey: string;
  targetTotal: number;
  targetOpened: number;
  removalMode?: CountAdjustmentRemovalMode;
  /** 開封増（既存開封・新規開封追加）時の開封日。undefined は当日、null は未設定 */
  openedDate?: string | null;
  /** removalMode が finished / disposed のときの日付。undefined は当日、null は未設定 */
  removalDate?: string | null;
  /** UI 側でユーザーが差し替えた対象個体 ID（省略時は既定ルールで自動選定） */
  targetOverrides?: CountAdjustmentTargetOverrides;
  /** 楽観的同時実行チェック用の期待現在値（省略時はチェックなし） */
  expectedCurrentTotal?: number;
  expectedCurrentOpened?: number;
}

export interface CountAdjustmentSelectionPreview {
  deltas: CountAdjustmentDeltas;
  removeOpenedIds: string[];
  removeUnopenedIds: string[];
  openExistingIds: string[];
  revertToUnopenedIds: string[];
  /** 各操作について候補内個体差があるか（UI の自動展開判定用） */
  hasDifferences: {
    removeOpened: boolean;
    removeUnopened: boolean;
    openExisting: boolean;
    revertToUnopened: boolean;
  };
  /** 未開封に戻される対象のうち、openedDate !== null の本数（クリア警告表示用） */
  revertedWithOpenedDateCount: number;
  /** 論理削除対象のうち、購入情報・メモ・また買いたい印を持つ本数（削除警告強化用） */
  deletedWithIndividualInfoCount: number;
}

export interface BottleCountAdjustmentPlan {
  groupKey: string;
  deltas: CountAdjustmentDeltas;
  removalMode: CountAdjustmentRemovalMode;
  addedBottles: BottleRecord[];
  photosToClone: Array<{
    sourcePhotoId: string;
    newPhotoId: string;
    bottleId: string;
  }>;
  updatedBottles: BottleRecord[];
  deletedBottles: BottleRecord[];
  deletedBottleIds: string[];
  /** 変更後の残存在庫本数 */
  resultingTotal: number;
  /** 変更後の残存開封済み本数 */
  resultingOpened: number;
}
```

#### 提供関数一覧
1. `getInStockBottlesForGroup(allBottles: readonly BottleRecord[], groupKey: string): BottleRecord[]`
   - `!b.deleted && (b.status === 'unopened' || b.status === 'opened') && generateGroupKey(b) === groupKey` を抽出し、`compareBottles` 順で返す。
2. `getHistoryCountsForGroup(allBottles: readonly BottleRecord[], groupKey: string): { finished: number; disposed: number }`
   - 同一 `groupKey` の未削除 `finished` / `disposed` 本数を返す（モーダル補助注記用）。
3. `getMaxAllowedTotalCount(currentTotal: number): number`
   - `Math.min(Math.max(BASE_MAX_TOTAL_COUNT, currentTotal), currentTotal + MAX_ADD_PER_ADJUSTMENT)` を返す。
4. `computeCountAdjustmentDeltas(currentUnopened: number, currentOpened: number, targetTotal: number, targetOpened: number): CountAdjustmentDeltas`
   - §5.2 の閉じた式で 6 要素の非負整数デルタを算出。入力が範囲外・非整数なら例外送出。
5. `calculateIndividualInfoScore(bottle: BottleRecord): number`
   - §3 判断2 の保護スコアを算出。
6. `hasBottleIndividualDifferences(candidates: readonly BottleRecord[], includeOpenedDate: boolean): boolean`
   - 候補群内に個体差があるか判定する。
7. `resolveCountAdjustmentTargets(groupBottles: readonly BottleRecord[], request: Pick<CountAdjustmentRequest, 'targetTotal' | 'targetOpened' | 'removalMode' | 'targetOverrides'>): CountAdjustmentSelectionPreview`
   - 既定ルール＋`targetOverrides` の妥当性検証（対象プール所属・重複なし・排他性・本数一致）を行い、プレビュー情報を返す。
8. `buildAdditionTemplateFromGroup(groupBottles: readonly BottleRecord[]): AdditionTemplate`
   - 銘柄共通項目と代表写真 1枚のクローン元 ID を抽出する。
9. `buildBottleCountAdjustmentPlan(groupBottles: readonly BottleRecord[], request: CountAdjustmentRequest, options?: { nowIso?: string }): BottleCountAdjustmentPlan`
   - 日付検証・楽観的同時実行チェック・ターゲット解決・レコード生成／遷移／論理削除を一括構築する純粋関数。

### 6.2 ストレージ・フック設計（`src/storage/db.ts`, `src/storage/useCollection.ts`）

- **`src/storage/db.ts` への追加：`applyBottleCountAdjustmentInDb`**
  ```ts
  export interface ApplyBottleCountAdjustmentResult {
    plan: BottleCountAdjustmentPlan;
    remainingInStockCount: number;
    remainingOpenedCount: number;
    /** 変更後に DB へ書き込まれた更新済みボトル（詳細モーダル同期用） */
    updatedBottleMap: Record<string, BottleRecord>;
  }

  export async function applyBottleCountAdjustmentInDb(
    request: CountAdjustmentRequest,
    options: { nowIso?: string } = {}
  ): Promise<ApplyBottleCountAdjustmentResult>
  ```
  - **単一 IndexedDB トランザクション（`db.transaction(['bottles', 'photos', 'meta'], 'readwrite')`）** で以下を原子的に実行する：
    1. トランザクション開始前に日付文字列・`removalMode`・目標値の基本検証を実行（不正なら即例外送出）。
    2. トランザクション内で `bottleStore.getAll()` を読み込み、`getInStockBottlesForGroup` で最新の実在庫を取得（TOCTOU 防止）。
    3. 最新実在庫が空、または `expectedCurrentTotal` / `expectedCurrentOpened` と不一致、または明示指定された `targetOverrides` の ID が不正状態に変化していた場合はエラーを送出して `tx.abort()`（他端末同期・別タブ編集との競合事故を完全防止）。
    4. `buildBottleCountAdjustmentPlan(liveGroupBottles, request, { nowIso })` を実行。
    5. `plan.photosToClone` がある場合、`photoStore.get(ptc.sourcePhotoId)` で元写真を読み込み、`driveFileId: null`, `createdAt: nowIso`, `updatedAt: nowIso`, `deleted: false` で新 `PhotoRecord` を生成。万一 `sourcePhotoId` がローカル `photos` ストアに欠落していた場合は、壊れた参照を残さないよう当該新規ボトルの `photoIds: [], primaryPhotoId: null` に補正して整合性を維持する。
    6. `plan.addedBottles` と `plan.updatedBottles` を `bottleStore.put(...)`、クローン写真を `photoStore.put(...)`。
    7. `plan.deletedBottles` がある場合は、`bottleStore.put(tombstone)` を実行し、`photoStore.index('by_bottleId').getAll(bottle.id)` で取得した写真を物理削除しつつ、`driveFileId !== null` の写真メタデータを `meta['pendingDeletedPhotos']` へ追記する（既存の `deleteBottle` L250–305 と同一処理。共通内部ヘルパーに抽出してもよい）。
    8. `await tx.done` でコミット完了。例外時は `tx.abort()` と `await tx.done.catch(() => {})` で完全ロールバック。

- **`src/storage/useCollection.ts` への追加：`adjustBottleCounts`**
  - `UseCollectionReturn` に以下を追加：
    ```ts
    adjustBottleCounts: (
      request: CountAdjustmentRequest
    ) => Promise<ApplyBottleCountAdjustmentResult>;
    ```
  - 内部で `applyBottleCountAdjustmentInDb(request)` を呼び出し、変更が 1件以上あれば `await refresh()` を実行して結果を返す。

### 6.3 既存同期・バックアップとの整合性
- **LWW 同期（`src/domain/syncMerge.ts` / `src/services/syncService.ts` / `gas/Code.gs`）**：
  - 追加されたボトルは新 UUID ＋新 `updatedAt` でサーバーへ新規登録され、クローン写真は同一 `contentHash` により GAS 側で重複排除（`deduplicated: true`）されるため Drive 容量の無駄がない。
  - 状態変更（開封・未開封戻し・飲み切り・手放した）されたボトルは `updatedAt` 更新により LWW で他端末へ自動伝播する。
  - 論理削除されたボトルは `deleted: true, updatedAt: nowIso, photoIds: [], primaryPhotoId: null` と `pendingDeletedPhotos` により他端末と Drive へ整合的に伝播する。
  - 変更対象外のボトルの `updatedAt` には一切触れないため、他端末での別個体の編集を誤って上書きしない。
  - 同期処理中にローカルで本数調整が実行された場合も、`commitSyncResultToDb` の S2（同期中ローカル変更保護）が `updatedAt` 変化と新規 ID を自動保護する。
- **バックアップ（`exportBackupData` / `exportBackupBlob` / `validateBackupData`）**：
  - 生成・更新・削除される全 `BottleRecord` および `PhotoRecord` が `validateBottleRecord`・`validatePhotoRecord`・`validateBackupData` の全制約（未開封時の全日付 `null`、削除済みボトルの `photoIds: []`、孤立写真ゼロ、双方向参照整合）を 100% 満たす。

---

## 7. 変更対象ファイル一覧と変更しないファイル

### 7.1 変更対象ファイル一覧

| 種別 | ファイルパス | 役割・変更概要 |
| :--- | :--- | :--- |
| 新規（設計書） | `docs/bottle-count-adjustment-design.md` | 本設計書 |
| 変更（文書） | `README.md` | ドキュメント一覧へ本設計書へのリンク追記（PR 1 で実施） |
| 新規（ドメイン） | `src/domain/bottleCountAdjustment.ts` | 最小差分分解・対象選定スコア／順序・個体差判定・テンプレート生成・実行計画構築の純粋関数 |
| 変更（ストレージ） | `src/storage/db.ts` | `applyBottleCountAdjustmentInDb`（単一トランザクション原子的反映・楽観的チェック）を追加 |
| 変更（フック） | `src/storage/useCollection.ts` | `adjustBottleCounts` メソッドを追加 |
| 新規（テスト） | `tests/bottleCountAdjustment.test.ts` | ドメインロジックの恒常テスト |
| 変更（テスト） | `tests/storage.test.ts` | `applyBottleCountAdjustmentInDb` の永続化・原子性・写真クローン・削除退避・競合検知・LWW マージ整合テストを追記 |
| 新規（UI） | `src/components/BottleCountAdjustmentModal.tsx` | 本数・開封数ステッパー、差分プレビュー、扱い切替、日付指定、対象個体確認・差し替えモーダル |
| 変更（UI） | `src/components/GroupDetailSheet.tsx` | 通常モード時の在庫サマリー＋「本数を調整」入口ボタン・シート内完了通知バナー追加（選択モード不変） |
| 変更（UI） | `src/components/BottleDetailModal.tsx` | 在庫中ボトル閲覧時の「この銘柄の在庫」＋「本数を調整」入口ボタン・詳細内完了通知バナー追加（履歴詳細・既存状態変更 UI 不変） |
| 変更（UI） | `src/App.tsx` | 調整モーダル開閉状態・実在庫解決・適用後のモーダル／シート整合同期・一覧完了通知の統合 |

### 7.2 明示的に変更しないファイル（不変領域）
- `src/types/sake.ts`
- `src/domain/bottleUtils.ts` / `src/domain/sortAndGroup.ts` / `src/domain/searchAndFilter.ts` / `src/domain/bulkOpen.ts` / `src/domain/syncMerge.ts` / `src/domain/validation.ts`
- `src/services/syncService.ts` / `gas/*` / `functions/*`
- `src/components/BottleCard.tsx` / `src/components/BottleGrid.tsx` / `src/components/BottleFormModal.tsx` / `src/components/BottleHistoryList.tsx` / `src/components/SearchBar.tsx` / `src/components/Navigation.tsx` / `src/components/DataManagementView.tsx` / `src/components/BulkOpenActionBar.tsx` / `src/components/BulkOpenConfirmModal.tsx`

---

## 8. 恒常テストの方針

`AGENTS.md` §3 に従い、恒常テストは **ドメインロジック・データ検証・永続化・同期整合ロジック** のみを対象とし、UI のソース文字列テストは書かない（UI はコードレビューと実機／ブラウザ確認で担保する）。

### 8.1 新規テスト：`tests/bottleCountAdjustment.test.ts`
1. **在庫集計と境界ヘルパー（`getInStockBottlesForGroup`, `getHistoryCountsForGroup`, `getMaxAllowedTotalCount`）**：
   - `unopened` / `opened` のみ集計され、`finished` / `disposed` / `deleted: true` が在庫に含まれないこと。
   - ワイン・スパークリングワインのヴィンテージ年違い、容量違いが別グループとして分離されること。
   - `getHistoryCountsForGroup` が同一 `groupKey` の `finished` / `disposed` 件数を正確に返し、`deleted: true` を除外すること。
   - 既存本数が 100本を超えていても `getMaxAllowedTotalCount` が現在本数以上かつ `+20` 上限を守ること。
2. **最小差分分解（`computeCountAdjustmentDeltas`）**：
   - §5.2 の全 9 パターン（`ΔT ∈ {<0, 0, >0}` × `ΔO ∈ {<0, 0, >0}`）について、6 要素のデルタが完全一致すること。
   - 特に重要複合ケース：
     - `(U0=2, O0=1) → (T1=2, O1=0)` で `removeOpenedCount=1, removeUnopenedCount=0, revertToUnopenedCount=0`（開封済み 1本のみ削減され、未開封 2本は無傷）。
     - `(U0=0, O0=3) → (T1=2, O1=1)` で `removeOpenedCount=1, revertToUnopenedCount=1`。
     - `(U0=3, O0=0) → (T1=2, O1=1)` で `removeUnopenedCount=1, openExistingCount=1`。
     - `(U0=1, O0=0) → (T1=3, O1=2)` で `openExistingCount=1, addOpenedCount=1, addUnopenedCount=1`。
     - `(T1=0, O1=0)` で全件削減になること。
   - 不正入力（`targetTotal < 0`, `targetOpened < 0`, `targetOpened > targetTotal`, 小数, 上限超過）で例外送出すること。
3. **対象ボトル自動選定と個体差判定（`calculateIndividualInfoScore`, `hasBottleIndividualDifferences`, `resolveCountAdjustmentTargets`）**：
   - **削除モード**：感想メモ・購入価格・購入日・購入場所・また買いたい印の少ない個体が優先選定され、同点時は `createdAt` 降順（LIFO）になること。
   - **飲み切り／手放したモード**：開封済みは `openedDate` 昇順（`null` は後ろ）、未開封は有効購入日昇順（FIFO）で選定されること。
   - **開封数増**：未開封から有効購入日昇順（FIFO）で選定されること。
   - **開封数減（未開封戻し）**：`openedDate === null` の個体が最優先で選定され、日付あり同士では `openedDate` 降順（新しい順）で選定されること。
   - **複合時の排他性**：`removeUnopenedCount > 0 && openExistingCount > 0`、および `removeOpenedCount > 0 && revertToUnopenedCount > 0` の両方で対象 ID 集合が完全に互いに素（重複ゼロ）であること。
   - **ユーザー差し替え（`targetOverrides`）**：有効な ID 指定がそのまま採用され、別状態 ID・存在しない ID・本数不一致・重複 ID（排他違反）は例外で拒否されること。
   - **個体差判定**：購入日・価格・場所・メモ・開封日・写真枚数がすべて同じまとめ買い群では `false`、1項目でも異なれば `true` を返すこと。
4. **実行計画構築（`buildBottleCountAdjustmentPlan`）**：
   - **増加**：生成された新規ボトルが同一 `groupKey` を持ち、`purchaseInfo`（全項目リセット）・`tastingNote: ''`・`wantToBuyAgain: false`・`userEditedFields: []` となり、代表写真 1枚のみが新規 UUID で `photosToClone` に積まれること。複数枚写真を持つ元ボトルでも代表 1枚のみクローンされること。`primaryBottle` に解説・写真がなくグループ内の別ボトルにある場合に補完されること。
   - **開封戻し**：`opened → unopened` されたボトルの `openedDate`, `finishedDate`, `disposedDate` がすべて `null` になり、`updatedAt === nowIso` かつ `validateBottleRecord` を通ること。`revertedWithOpenedDateCount` が正確に集計されること。
   - **開封増・飲み切り・手放した**：当日自動設定・指定日・空欄（`null`）の 3 パターンが正しく反映され、不正日付文字列は例外送出すること。
   - **削除**：`deleted: true, photoIds: [], primaryPhotoId: null, updatedAt: nowIso` となり、未対象ボトルのオブジェクトと `updatedAt` が一切変更されないこと（イミュータブル性）。
   - **全出力レコードのスキーマ検証**：すべての `addedBottles` / `updatedBottles` / `deletedBottles` が `validateBottleRecord` をパスすること。
   - **楽観的同時実行チェック**：`expectedCurrentTotal` または `expectedCurrentOpened` が実在庫と一致しない場合に例外送出すること。

### 8.2 追記テスト：`tests/storage.test.ts`
1. **追加＋代表写真クローンの単一トランザクション永続化**：
   - 複数写真を持つ銘柄を 1本 → 3本へ増やした際、新規 2本それぞれに代表写真 1枚ずつ（新 UUID・`driveFileId: null`・同一 `contentHash`）が `photos` ストアに保存され、`exportBackupData()` および `validateBackupData()` が成功すること。
2. **削除モード時の論理削除・写真物理削除・`pendingDeletedPhotos` 退避**：
   - Drive 同期済み（`driveFileId !== null`）写真を持つボトルを削除モードで減らした際、ボトルが `deleted: true, photoIds: [], primaryPhotoId: null` になり、ローカル `photos` ストアから写真が物理削除され、`meta['pendingDeletedPhotos']` に退避され、直後の `exportBackupData()` / `validateBackupData()` が成功すること。
3. **複合調整（開封増＋減少、開封戻し＋追加など）の原子性と未対象レコード不変性**：
   - 対象外の別ボトルや同グループ内未変更ボトルの `updatedAt`・内容が一切変更されないこと。
4. **異常系ロールバック**：
   - 不正日付・楽観的チェック不一致（`expectedCurrentTotal` 不一致）・`targetOverrides` の状態不整合が発生した場合に例外となり、IndexedDB の `bottles` / `photos` / `meta` が一切変更されないこと。
5. **既存 LWW 同期（`mergeBottleCollections`）との整合性**：
   - 本数調整で追加・状態変更・論理削除されたローカルレコード群と旧リモートレコード群を `mergeBottleCollections` でマージした際、調整された変更が正しく勝ち、未変更ボトルのリモート更新が保持されること。

---

## 9. PR 分割案（全 2 PR）と設計条件チェックリスト

`AGENTS.md` §4 に従い、ドメイン／ストレージ／テスト層と UI 統合層を 2 PR に分割する。各 PR は単独で `npm run verify` exit 0 を満たす。

| PR | ブランチ名 | 概要 | 主な対象ファイル |
| :-: | :--- | :--- | :--- |
| **PR 1** | `feat/bottle-count-adjustment-domain` | 設計書配置・`README.md` 追記・ドメイン純粋関数・IndexedDB 単一トランザクション保存・`useCollection` 拡張・恒常テスト | `docs/bottle-count-adjustment-design.md`, `README.md`, `src/domain/bottleCountAdjustment.ts`, `src/storage/db.ts`, `src/storage/useCollection.ts`, `tests/bottleCountAdjustment.test.ts`, `tests/storage.test.ts` |
| **PR 2** | `feat/bottle-count-adjustment-ui` | `BottleCountAdjustmentModal` 実装・`GroupDetailSheet`／`BottleDetailModal` 入口統合・`App.tsx` 状態同期と完了通知 | `src/components/BottleCountAdjustmentModal.tsx`, `src/components/GroupDetailSheet.tsx`, `src/components/BottleDetailModal.tsx`, `src/App.tsx` |

### PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「対応箇所」「検証方法」を記入して PR 本文に含めること。

#### PR 1 チェックリスト（`feat/bottle-count-adjustment-domain`）
- [ ] **在庫定義の厳守**: `getInStockBottlesForGroup` が `!deleted && (status === 'unopened' || status === 'opened')` のみを対象とし、`finished`・`disposed`・論理削除済みを所持本数に含めないこと
- [ ] **最小差分分解と排他性**: `computeCountAdjustmentDeltas` および `resolveCountAdjustmentTargets` が `(U0, O0) → (U1, O1)` の全 9 パターンを最小変更で分解し、同時追加・削除や同時開封・戻しが発生せず、同一プール内の対象 ID 集合が互いに素であること
- [ ] **対象ボトル選定規則と差し替え**: 削除時は個別情報保護スコア昇順→LIFO、飲み切り／手放した・開封時は FIFO、未開封戻し時は `openedDate === null` 優先→`openedDate` 降順で決定的に選定され、`targetOverrides` による差し替えと不正 ID 拒否・個体差判定（`hasBottleIndividualDifferences`）が正しく機能すること
- [ ] **未開封戻し時の日付規則**: `opened → unopened` 遷移で既存の `transitionBottleStatus` を再利用し、`openedDate`, `finishedDate`, `disposedDate` がすべて `null` にクリアされること
- [ ] **増加時のテンプレートと代表写真 1枚クローン**: 追加ボトルが同一 `groupKey` を保ち、購入情報・感想メモ・`wantToBuyAgain`・`userEditedFields` をリセットし、グループの代表写真 1枚のみを新 UUID（`driveFileId: null`）でクローンすること
- [ ] **単一トランザクション原子的保存と競合防御**: `applyBottleCountAdjustmentInDb` が単一の `['bottles', 'photos', 'meta']` `readwrite` トランザクション内で最新レコードを再読込・楽観的チェック（`expectedCurrentTotal`/`expectedCurrentOpened`）し、削除時の写真物理削除＋`pendingDeletedPhotos` 退避と異常時ロールバックを保証すること
- [ ] **スキーマ・同期・既存モデル完全不変**: `src/types/sake.ts`, `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `functions/*` に変更がなく、本数フィールドの新設がないこと
- [ ] **恒常テストと標準検証**: `tests/bottleCountAdjustment.test.ts` および `tests/storage.test.ts` に設計書 §8 の全ケースが実装され、`npm run verify`（data / types / lint / test / build）が exit 0 であること（抑制コメント・安易な `any` なし）

#### PR 2 チェックリスト（`feat/bottle-count-adjustment-ui`）
- [ ] **2箇所の入口と表示条件**: `GroupDetailSheet`（通常モード時のみ、選択モード時は非表示）および `BottleDetailModal`（在庫中 `unopened`/`opened` のみ表示、`finished`/`disposed` 履歴詳細では非表示）から「本数を調整」を起動できること
- [ ] **絞り込み非依存の実在庫母数**: 一覧に検索・状態フィルタが掛かっていても、`BottleCountAdjustmentModal` は同一 `groupKey` の実在庫全件を母数として表示し、差分がある場合はその旨および履歴除外の注記を表示すること
- [ ] **4 操作ステッパーと境界制約**: 所持本数（`0`〜上限）・開封済み本数（`0`〜所持本数）の `−` / `+` が `min-h-touch` で操作でき、所持本数減少時の開封数自動クランプ、開封数上限時の `+` 無効化、変更なし時の保存無効化が機能すること
- [ ] **条件付きオプション・事前警告・対象個体差し替え**: 開封増時の開封日入力（既定当日・空欄可）、本数減時の扱い選択（既定「飲み切り」／「手放した」／「削除」）、0本時警告・削除時赤系警告・開封日クリア警告、および個体差があるときの対象ボトル確認・差し替え UI が機能すること
- [ ] **適用後の画面状態同期と完了通知**: 調整完了後に残在庫数（0本 / 1本 / 2本以上）と起動元に応じてモーダル・シートが矛盾なく更新またはクローズされ、完了通知が表示されること
- [ ] **非対象 UI・既存フロー完全不変**: `BottleCard`・`BottleGrid`・`BulkOpen` 選択モード・`BottleDetailModal` 既存1本状態変更 UI・`src/types/sake.ts`・`gas/*` が壊れていないこと
- [ ] **標準検証**: `npm run verify`（data / types / lint / test / build）が exit 0 であること

---

## 10. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータ（14本）を読み込んだ状態で、スマホ幅（390px）および PC 幅（1280px）の両方で以下を確認する。

1. **1本銘柄の増加（`BottleDetailModal` 入口）**：
   - 単一未開封ボトルの詳細を開き、「この銘柄の在庫」→「本数を調整」を開く。
   - 所持本数を `1 → 3` にして保存 → 一覧に戻ると `×3` バッジのグループカードになり、`GroupDetailSheet` で 3本（新規 2本は購入情報空欄・代表写真あり）が確認できること。
2. **複数本銘柄の開封増減（`GroupDetailSheet` 入口）**：
   - 混在グループ（例：「純米大吟醸 鳳凰」2本＝開封済み1・未開封1）の `GroupDetailSheet` から「本数を調整」を開く。
   - 開封済みを `1 → 2` に変更 → 開封日入力欄（初期値＝今日）が表示され、保存すると 2本とも開封済みになること。
   - 再度開き、開封済みを `2 → 1` に変更 → 「開封日はクリア（未設定）になります」の注意が表示され、保存すると 1本が未開封（`openedDate` 未設定）へ戻ること。
3. **個体差がある銘柄での減少（対象確認・差し替え・3モード確認）**：
   - 購入日や購入価格が異なる 2本以上の銘柄で所持本数を `-1` → 「減らした 1本の扱い（既定：飲み切り）」と、自動展開された対象ボトル一覧が表示されること。
   - 別の個体へ差し替えて「飲み切り」で保存 → 指定した個体だけが「飲んだ記録」へ移動し、もう一方が在庫に残ること。
   - 同様に「削除」へ切り替えて保存 → 赤系警告が表示され、削除後にバックアップ書き出しがエラーなく通ること。
4. **0本への調整と履歴除外の確認**：
   - 1本のみの銘柄で所持本数を `1 → 0` にする → 在庫ゼロ警告が表示され、保存すると一覧から外れモーダルが閉じること。
   - 「飲んだ記録」「手放した酒」タブから詳細を開いたとき、「本数を調整」ボタンが表示されないこと。
5. **絞り込み状態・まとめて開封との非干渉**：
   - 一覧で「未開封のみ」に絞り込んだ状態から、混在銘柄（未開封1＋開封済み1）の「本数を調整」を開いた際、実在庫全体（所持 2本・開封済み 1本）が表示されること。
   - 「まとめて開封」選択モード中の `GroupDetailSheet` に「本数を調整」ボタンが出ないこと。
6. **バックアップ・同期確認**：
   - 増加・開封・未開封戻し・飲み切り・削除を含む調整後、JSON バックアップ書き出し・再読み込みが成功すること。
   - 同期環境で同期後、別端末に 1本単位の追加・状態変更・削除が正しく反映されること。

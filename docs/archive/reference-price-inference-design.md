# sake-collection 相場目安の推測許可 機能設計書

作成日: 2026-11-29  
作成者: Argon (Antigravity)  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
参照文書: [AGENTS.md](../../AGENTS.md) ／ [requirements.md](../requirements.md) ／ [architecture.md](../architecture.md) ／ [step1-design.md](step1-design.md) ／ [step2-design.md](step2-design.md) ／ [explanation-correction-design.md](explanation-correction-design.md) ／ [category-hint-fix-design.md](category-hint-fix-design.md)

---

## 1. 目的・完了条件・不変条件

### 1.1 背景と目的
現在、登録時の Gemini 相談プロンプト（`src/domain/geminiPrompt.ts`）における相場目安（`referencePrice.estimatedPriceYen`）は、以下の厳格なルールで運用されている。

> 「同一商品・同一容量の日本国内の販売情報が確認できる場合のみ推定し、確認できなければ無理に推定せず `estimatedPriceYen` を `null` にする」

この結果、蔵元限定品・終売品・直販のみの地酒・並行輸入や国内EC掲載がない洋酒など、国内販売ページが検索で見つからないボトルでは相場目安が `null` になりやすく、手持ちのお酒のおおよその価格帯（普段飲みか・贈答クラスか等）を把握しづらい課題がある。

本設計では、**販売情報が見つからない場合でも、筋の通る根拠（メーカー希望小売価格＝定価、同一銘柄の別容量からの換算、同格・同容量の類似銘柄の相場など）がある場合に限り、相場目安を推測できるように緩和**する。あわせて、利用者が「販売情報ベースの推定」と「根拠ベースの推測」をデータ上も画面上も明確に見分けられ、既登録ボトル（相場目安が `null` のもの等）についても安全に再推定できる仕組みを整える。

### 1.2 完了条件
1. **登録プロンプトの相場目安指示の変更**:
   - 推測してよい条件・優先順位・許可する根拠の範囲（ホワイトリスト）・推測せず `null` にすべき境界が明確に定義されていること。
   - 緩和対象は `referencePrice` のみであり、解説本文・属性の厳格な正確さ方針へ波及しない指示構成になっていること。
2. **販売情報ベースと根拠ベース推測の区別（データ・表示）**:
   - データ構造上で「販売情報ベース」と「根拠ベースの推測」を明確に区別でき、既存データ・バックアップ・同期との後方互換性を保つこと。
   - 画面表示（ボトル詳細・一括取り込み確認・登録/編集フォーム）で利用者が一目で両者を見分けられ、推測の場合は**根拠を一言で示す**こと。
3. **既登録ボトル（相場目安が `null` のもの等）の扱い**:
   - 既存レコードを自動改変せず安全に保持しつつ、任意の既登録ボトルについて写真不要で相場目安だけを安全に再推定・比較確認して更新できる専用導線が設計されていること。
4. **恒常テスト方針と標準検証**:
   - ドメインロジック（プロンプト契約・JSON 取り込み検証・スキーマ検証・再推定ロジック・価格分離・同期互換）を網羅する恒常テスト方針が定義され、各 PR 単独で `npm run verify`（`verify:data` / `typecheck` / `lint` / `test` / `build`）が exit 0 で通ること。

### 1.3 変えてはいけないこと（不変条件）
- **購入価格と相場目安の構造分離・表示分離の完全維持**:
  - `purchaseInfo`（購入価格・購入日・購入場所）と `referencePrice`（相場目安）は、データ構造上も画面表示上（左右の別カード／別セクション）も完全に分離したままにする。混ぜない・相互上書きしない・相場目安を買い物判断機能へ拡張しない。
- **解説本文・属性の正確さ方針は一切緩和しない**:
  - 登録プロンプトの原則 1〜4（ラベルと信頼できる Web 情報で裏付けが取れた事実のみ・不確かな情報は属性値 `null`／解説文「不明」・誇張禁止・4部構成 300〜500字目安）は一切変更・緩和しない。
  - 推測した価格や推測根拠を解説本文（`description`）に持ち込ませない。
  - 説明修正フロー（`src/domain/explanationCorrection.ts` / `src/components/ExplanationCorrectionModal.tsx` / `tests/explanationCorrection.test.ts`）は一切変更しない。
- **外部 LLM API の直接呼び出し禁止（`AGENTS.md` §1 / `scripts/verify-data.ts` §4 厳守）**:
  - 新規登録・既登録ボトル再推定のいずれも、プロンプト生成＆コピー → ユーザーが Gemini で実行 → JSON 貼り付け＆検証の方式で実現する。
- **既存データ・バックアップ・同期の後方互換性と同期インフラ不変**:
  - `BackupData.schemaVersion` は `1` のまま、`DB_VERSION` は `1` のまま維持する。
  - `src/storage/db.ts`, `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `src/storage/syncService.ts`, `gas/*`, `functions/*` は一切変更しない。
  - 既存の `referencePrice: null` および新フィールドを持たない既存 `ReferencePriceInfo` レコード・旧バックアップ JSON がそのまま検証・表示・同期を通ること。
- **言語・品質ルール**:
  - 画面文言は日本語、コード識別子は英語。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 安易な `any` を使用しない。実データ・秘匿情報はリポジトリに含めない。

---

## 2. データモデルと互換性設計（販売情報ベース vs 根拠ベース推測の区別）

### 2.1 データ表現方式の比較と採用方針

「販売情報ベースの推定」と「根拠ベースの推測（＋根拠の一言）」を `ReferencePriceInfo` でどう表現するかについて、3 案を比較検討した。

| 方式 | 構造案 | 長所 | 短所 | 判定 |
| :--- | :--- | :--- | :--- | :--- |
| **案 A: `note` の文字列プレフィックスのみで区別**<br>（型変更なし） | 既存の `note?: string` に `"[推測] ..."` のような接頭辞を入れる | 型定義・バリデーション変更が不要 | プログラム上で確実に判別できない。Gemini の表記揺れ（「推測:」「【推測】」等）やユーザー手編集でバッジ表示が壊れ、データ上の区別という要件を満たせない | **不採用** |
| **案 B-1: `estimationBasis` 追加 ＋ 既存 `note` を根拠・補足に兼用** | `estimationBasis?: 'market' \| 'inferred'` をオプショナル追加し、`'inferred'` 時は `note` に根拠を一言で保持 | ①データ上で厳密に判別でき、表示バッジやラベル（「推測根拠:」vs「補足:」）を確実に切り替えられる<br>②オプショナル項目のため `schemaVersion: 1` / `DB_VERSION = 1` / GAS / 旧端末と完全互換<br>③Gemini が根拠と補足で同じ内容を 2 フィールドへ重複出力する事故を防げる<br>④編集フォームが煩雑化しない | 推測時に「推測根拠」と「それ以外の補足メモ」を別フィールドに分けて保持することはできない（実運用上は一言メモとして同居して支障なし） | **採用** |
| **案 B-2: `estimationBasis` ＋ `inferenceBasis` 専用フィールドを追加** | `estimationBasis?: 'market' \| 'inferred'`, `inferenceBasis?: string`, `note?: string` の 2 項目を追加 | 推測根拠と一般補足メモを構造的に分離できる | ①フォーム入力欄が 5 項目になり過剰に煩雑<br>②詳細カードの狭い 1/2 幅に「推測根拠」と「補足」が重複表示されやすい<br>③区分切替時の `inferenceBasis` 残留・消去のエッジケースが増える | **不採用** |

#### 採用理由の補足
詳細モーダルの相場目安欄は PC 幅でも右ペインの 2 カラムのうち 1 カラム（`sm:grid-cols-2` の右半分）であり、情報密度を簡潔に保つことが重要である。**案 B-1** であれば、データ上の確実な判別（`estimationBasis`）と、推測時の一言根拠の明示（`note` を「推測根拠:」として表示）、既存データ・同期との完全後方互換を最小限の複雑さで両立できる。

### 2.2 型定義（`src/types/sake.ts`）

```ts
/** 相場目安の推定根拠区分 */
export const REFERENCE_PRICE_BASES = [
  'market',   // 販売情報ベース（同一商品・同一容量の国内販売情報から推定）
  'inferred', // 根拠ベースの推測（定価・別容量換算・同格類似銘柄の相場等から推測）
] as const;

export type ReferencePriceBasis = (typeof REFERENCE_PRICE_BASES)[number];

/** 相場目安（購入価格とは完全に別フィールドとして保持） */
export interface ReferencePriceInfo {
  estimatedPriceYen: number | null;     // 推定値（円）
  fetchedDate: string | null;           // 取得日（YYYY-MM-DD、相談実行日）
  estimationBasis?: ReferencePriceBasis; // 推定の根拠区分（旧データ・区分未指定の手入力は undefined）
  note?: string;                        // 補足メモ（estimationBasis === 'inferred' の場合は推測根拠を一言で記載）
}
```

#### 3 状態の意味と整合性ルール

| `estimatedPriceYen` | `estimationBasis` | 意味 | 主な発生経路 |
| :--- | :--- | :--- | :--- |
| `number` (0以上) | `'market'` | **販売情報ベース**の推定 | 新プロンプトによる Gemini 取り込み／再推定、またはフォームで明示選択 |
| `number` (0以上) | `'inferred'` | **根拠ベース**の推測（`note` に根拠を一言記載） | 新プロンプトによる Gemini 取り込み／再推定、またはフォームで明示選択 |
| `number` (0以上) | `undefined` | 区分未指定（旧データ・区分未選択の手入力） | 本機能導入前の既存データ・旧バックアップ・手入力 |
| `null` | `undefined`（必須） | 価格未取得（根拠不足で推測不可など） | 価格不明時の保存（※`estimatedPriceYen === null` のとき `estimationBasis` は設定不可） |

> [!IMPORTANT]
> **整合性不変条件**: `estimatedPriceYen === null` のときに `estimationBasis`（`'market'` または `'inferred'`）が存在する矛盾状態は許容しない。取り込み時・フォーム保存時に自動で `estimationBasis` を落とし、`validateBottleRecord` および `verify:data` で機械検証する。

### 2.3 後方・前方互換性と既存システムへの非影響確認

1. **IndexedDB (`src/storage/db.ts`, `DB_VERSION = 1`)**:
   - `bottles` ストアのオブジェクト内オプショナルプロパティ追加のみであり、インデックス変更・スキーマ移行は不要。
2. **バックアップ (`BackupData`, `schemaVersion: 1`)**:
   - 旧バックアップ（`estimationBasis` なし）は `estimationBasis === undefined` として問題なく読み込み検証を通過する。
3. **同期・GAS (`src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/Code.gs`)**:
   - `syncMerge.ts` は `BottleRecord` 単位の LWW マージであり、`referencePrice` 内の `estimationBasis` は変更なしで他端末へ伝播する。
   - `gas/Code.gs` の `validateBottlePayload` は `id / name / category / status / createdAt / updatedAt / deleted / photoIds / primaryPhotoId` のみを検査し、レコード全体は `recordJson` として Google Sheets に透過保存する。したがって **GAS の変更・再デプロイは不要**。
   - 旧バージョン端末が新バージョンの同期データ（`estimationBasis` 付き）を受信しても、旧版の `validateBottleRecord` は未知のオプショナルキーを弾かないため、新旧端末混在時の同期破壊も起きない。
4. **コピー・流用・本数調整 (`src/domain/bottleUtils.ts`, `src/domain/bottleCountAdjustment.ts`, `src/domain/geminiPrompt.ts`)**:
   - いずれも `{ ...source.referencePrice }` のスプレッドコピーで処理しているため、`estimationBasis` も自動的に引き継がれる。

### 2.4 スキーマ検証・データ検証・サンプルデータ更新

#### 1. `src/domain/validation.ts` (`validateBottleRecord`)
既存の `referencePrice` 検証（L163–175）に以下を追加する。
- `rPrice['estimatedPriceYen'] !== null` のチェックを `typeof !== 'number' || !Number.isFinite(...) || < 0` に強化（`NaN` / `Infinity` を確実に拒否）。
- `rPrice['estimationBasis'] !== undefined` の場合：
  - `typeof rPrice['estimationBasis'] !== 'string' || !REFERENCE_PRICE_BASES.includes(rPrice['estimationBasis'] as ReferencePriceBasis)` ならエラー（許可値: `'market'`, `'inferred'`）。
  - `rPrice['estimatedPriceYen'] === null` ならエラー（「相場目安推定値が null の場合、推定根拠区分 (estimationBasis) は指定できません。」）。
- `rPrice['note'] !== undefined && typeof rPrice['note'] !== 'string'` ならエラー。

#### 2. `scripts/verify-data.ts` (`verifySampleData`)
`validateBottleRecord` と同じ基準で、`SAMPLE_BOTTLES` の `referencePrice.estimationBasis`（許可値および `estimatedPriceYen === null` 時の未設定制約）および `note` の文字列型を検査する。

#### 3. `src/data/sampleData.ts`
サンプルデータによる画面確認・受入確認で全パターンを検証できるよう、既存サンプルボトル（14 本）の `referencePrice` を以下の 4 パターンが揃う構成にする（既存の件数・ID・状態・カテゴリ分布は一切変えない）。
- `'market'`（販売情報ベース）: 例 `純米大吟醸 鳳凰`（`estimatedPriceYen: 4000, estimationBasis: 'market', note: '720ml 国内酒販店の税込実売目安'`）など複数本
- `'inferred'`（根拠ベースの推測）: 1〜2 本（例: 既存の価格ありサンプルのうち 1 本を `estimationBasis: 'inferred', note: '720ml メーカー希望小売価格（税込定価）から推測'`、もう 1 本を `estimationBasis: 'inferred', note: '同格・同容量の類似銘柄相場から推測'` に設定）
- `estimationBasis` 省略（旧データ互換）: 既存の価格ありサンプルのうち 1 本をあえて `estimationBasis` 省略のまま残す
- `referencePrice: null`（未取得）: 既存の `null` サンプル（9 本前後）をそのまま残し、再推定導線の確認に用いる

---

## 3. 登録プロンプトの相場目安指示の変更案

### 3.1 解説本文の正確さ方針との境界線（緩和スコープの限定）

本設計の最重要制約は **「緩和するのは相場目安（`referencePrice`）だけであり、解説本文（`description`）・基本属性・種類別属性の裏付け必須・推測禁止方針は一切変えない」** ことである。

プロンプト内で原則 2（「不確かな情報は絶対に推測で埋めず、属性値なら null、解説文中なら『不明』と明記してください」）と原則 5（相場目安の推測許可）が矛盾して Gemini が混乱したり、解説本文まで推測で書き始めたりしないよう、以下を明確に設計する。

1. **原則 1〜4 は一字も緩めない**: 銘柄名・属性・4部構成解説は引き続き「ラベルと信頼できる Web 情報で裏付けが取れた事実のみ／不明は `null` または『不明』」を厳守させる。
2. **原則 5 でスコープ限定を明示する**: 「相場目安（`referencePrice`）**のみ**、以下の優先順位と根拠の範囲に限り推測を許可する」「推測した価格や推測根拠は `referencePrice` 内にのみ記載し、解説本文（`description`）には推測価格や推測内容を書かない」と明記する。
3. **プロンプト長を適正に保つ**: 相場目安ルールは箇条書きで簡潔・明快にまとめ（+250〜300 字程度）、他原則への注意分散を防ぐ。

### 3.2 相場目安の推測条件・優先順位・根拠の範囲

登録プロンプト（`buildGeminiConsultationPrompt`）と既登録ボトル再推定プロンプト（`buildReferencePriceEstimatePrompt`）のドリフトを防ぐため、相場目安の判断ルールを `src/domain/geminiPrompt.ts` 内の共有定数（`REFERENCE_PRICE_PROMPT_RULES`）として単一正本化する。

#### ルールの 3 段階構造

1. **共通の厳守ルール（販売情報・推測の両方で必須）**
   - 通貨は日本円のみ、税込目安の整数（`estimatedPriceYen`）。
   - **容量（`volumeMl`）が異なる商品の相場は絶対に混ぜない**（例: 720ml のボトルに 1800ml の価格をそのまま入れない）。
2. **優先順位 1 — 販売情報ベース（`"estimationBasis": "market"`）**
   - 同一商品・同一容量の日本国内の販売情報（酒販店・公式通販・国内EC等の税込実売価格）が確認できる場合は、それを最優先する。
   - `"estimationBasis": "market"` とし、`note` には容量条件や参照元の種別を簡潔に書く（例: `"720ml 国内酒販店の税込実売目安"`）。
3. **優先順位 2 — 根拠ベースの推測（`"estimationBasis": "inferred"`）**
   - 同一商品・同一容量の国内販売情報が確認できない場合でも、次の **筋の通る根拠（ホワイトリスト 4 類型）** のいずれかがある場合に限り、`estimatedPriceYen` を推測してよい。
     - **根拠① メーカー希望小売価格（定価）・参考小売価格**: 蔵元・ワイナリー・蒸留所・正規輸入元・公式発表等の同一商品・同一容量の定価（税抜表示の場合は消費税 10% を加味した税込目安に換算）。
     - **根拠② 同一商品・同一銘柄の別容量からの換算**: 同一商品の別容量（例: 1800ml／750ml／375ml 等）の価格が確認できる場合、酒類の一般的な容量比・価格体系を踏まえて対象容量相当へ換算。
     - **根拠③ 同一生産者の同格品・同格同容量の類似銘柄の国内相場**: 同一蔵元／生産者の同グレード品、または同じ種類・産地・格付け・特定名称・熟成年数・製法・容量の類似銘柄の国内相場。
     - **根拠④ 海外公式価格・現地小売価格からの国内目安換算**: 日本未流通の輸入酒等で海外の公式価格・現地一般小売価格が確認できる場合、為替と一般的な国内輸入流通水準を踏まえた税込目安。
   - この場合は必ず `"estimationBasis": "inferred"` とし、`note` に **対象容量と推測の根拠を一言（20〜40字程度）で必ず明記** する（例: `"720ml メーカー希望小売価格（税込定価）から推測"` / `"同蔵元・同格の純米大吟醸720ml相場から推測"` / `"同一銘柄1800ml価格から720ml相当を換算推測"`）。
4. **推測禁止の境界（`estimatedPriceYen: null` にすべき場合）**
   - ラベル判読不能・正体不明のプライベートボトル・基準となる類似品や定価が定まらない超希少ヴィンテージ／限定品など、**上記の根拠が何も成り立たない場合は無根拠な当てずっぽうを禁止**し、`estimatedPriceYen` を `null`、`estimationBasis` を省略（または `null`）にする。

### 3.3 `buildGeminiConsultationPrompt` の変更後テンプレート

> [!NOTE]
> `extractJsonFromText` はプロンプト内で最初に現れる ` ```json ... ``` ` コードブロックを抽出する仕様である。AI-2 不変条件（見本 JSON 自体が `JSON.parse` および `parseAndValidateGeminiJson` をエラー 0・警告 0 で通過すること）を維持するため、コードブロックは `【出力JSONフォーマット】` の 1 つだけとし、推測時の記述例は平文の補足として記載する。

```text
添付した写真（お酒の表ラベル、裏ラベル、箱など）から情報を読み取り、Web検索で裏付けを取った上で、下記のJSON形式のみを出力してください。挨拶や補足文は一切含めず、JSONのコードブロック1つだけを出力してください。

【厳守する正確さの原則】
1. ラベルの文字と、信頼できるWeb情報（公式サイト・蔵元/蒸留所・正規輸入元・酒販店等）で確実に裏付けが取れた事実のみを書いてください。
2. 不確かな情報は絶対に推測で埋めず、属性値なら null、解説文中なら「不明」と明記してください。
3. 文体は事実ベースで淡々と書き、「至高の」「極上の」「奇跡の」といった宣伝文句や誇張は禁止します。
4. 解説（description）は4部構成（①ひとことで ②味わい ③背景 ④飲み方）とし、文字数は4部合計で300〜500字を目安としますが、不明点が多い場合は正確さを最優先して短くなって構いません。
5. 相場目安（referencePrice）のみ、下記の【相場目安（referencePrice）のルール】に従って根拠に基づく推測を許可します。銘柄名・属性・解説本文（description）には推測を持ち込まず、原則1〜4を厳守してください。
6. category は特定の種類を前提にせず、必ず写真（ラベル・ボトル形状・箱）とWeb情報の裏付けから判定し、次の12種類の中から最も適切なものを1つ選んでください:
   [${categoryListJson}]
   - 発泡性ワイン（シャンパーニュ・カヴァ・プロセッコ・クレマン・フランチャコルタ等）は「ワイン」ではなく「スパークリングワイン」を選んでください。
   - 梅酒や果実を使ったリキュール（ゆず酒・もも酒・カシス等）は「その他」ではなく「梅酒・果実酒」を選んでください。
   - テキーラ・ラム・紹興酒・ハーブ系リキュール・ミード等は「その他」を選んでください。

【相場目安（referencePrice）のルール】
- 通貨は税込目安の整数・日本円のみとしてください。容量（volumeMl）が異なる商品の相場は絶対に混ぜないでください。
- 優先順位1（販売情報ベース）: 同一商品・同一容量の日本国内の販売情報（酒販店・公式通販・国内EC等）が確認できる場合は、その実売目安を estimatedPriceYen に設定し、estimationBasis を "market"、note に容量条件や参照元の種別を簡潔に記載してください。
- 優先順位2（根拠ベースの推測）: 同一商品・同一容量の国内販売情報が確認できない場合でも、次の筋の通る根拠がある場合に限り estimatedPriceYen を推測して構いません。その場合は必ず estimationBasis を "inferred" とし、note に容量と推測の根拠を一言（20〜40字程度）で明記してください。
  許可する根拠: (a) 同一商品・同一容量のメーカー希望小売価格（定価・税抜なら税込換算）、(b) 同一銘柄の別容量価格からの容量換算、(c) 同一生産者の同格品または同格・同容量（同じ種類・産地/等級/特定名称/熟成年数等）の類似銘柄の国内相場、(d) 海外公式価格・現地小売価格からの国内税込目安換算。
  （推測時の記述例: estimationBasis に "inferred"、note に "720ml メーカー希望小売価格（税込定価）から推測" や "同格の純米大吟醸720ml相場から推測"）
- 推測禁止（null にする条件）: 銘柄や格付け・容量が特定できず上記(a)〜(d)の根拠が何も成り立たない場合は、無根拠な推測をせず estimatedPriceYen を null、estimationBasis を null（または省略）にしてください。
- 推測した価格や根拠は referencePrice 内にのみ記載し、解説本文（description）には書かないでください。

（以下、【解説（description）の記述方針】【複数のお酒が写っている場合（最大6本まで）】【categoryAttributes（種類別の主要属性キー）】は現行のまま変更なし）

【出力JSONフォーマット】
※下記は出力形式の見本（1例）です。実際の出力では、category・categoryAttributes・数値・解説をすべて写真から判定したお酒の内容に置き換えてください。
```json
{
  ...
  "referencePrice": {
    "estimatedPriceYen": 3500,
    "fetchedDate": "${today}",
    "estimationBasis": "market",
    "note": "720ml 国内酒販店の税込実売目安"
  }
}
```
```

### 3.4 JSON 取り込み検証・正規化仕様（`src/domain/geminiPrompt.ts`）

`validateSingleGeminiItem`（単一取り込み・一括取り込み双方で共通利用）の `referencePrice` 処理（セクション 9）に、以下の 2 段階検証・正規化を組み込む。既存のエラー条件（`estimatedPriceYen` の型・負数・`NaN` 拒否）は維持する。

| 入力パターン | 正規化後の `referencePrice` | 結果（エラー / 警告） |
| :--- | :--- | :--- |
| `estPrice >= 0` かつ `estimationBasis` が `'market'` / `'inferred'`（前後空白・大文字小文字は `trim().toLowerCase()` で正規化） | `estimationBasis: 'market' \| 'inferred'` を設定 | 正常（警告なし。※ただし `'inferred'` で `note` が空の場合は下記警告） |
| `estPrice >= 0` かつ `estimationBasis === 'inferred'` かつ `note` が空／未指定 | `estimationBasis: 'inferred'`, `note` 省略 | **警告（通す）**: `相場目安が根拠ベースの推測（inferred）ですが、推測根拠のメモ（note）が空欄です。` |
| `estPrice >= 0` かつ `estimationBasis` が省略または `null` / `''` | `estimationBasis` 省略（`undefined`） | 正常（旧フォーマットとの完全互換・警告なし） |
| `estPrice >= 0` かつ `estimationBasis` が未知の文字列または非文字列（例: `"guess"`, `123`） | `estimationBasis` 省略（`undefined`）へフォールバック | **警告（通す）**: `相場目安の根拠区分（estimationBasis）「...」が未対応の値だったため未指定として取り込みました。` |
| `estPrice === null` かつ `estimationBasis` が指定されている | `estimationBasis` を破棄（`undefined`）。`fetchedDate` / `note` も空なら `referencePrice: null` | 整合性保護のため `estimationBasis` を落とす（`estimationBasis` が `null` / 省略なら警告なし、非空値が付いていた場合のみ警告: `相場目安の金額が null のため根拠区分（estimationBasis）を除外しました。`） |

> [!NOTE]
> `parseAndValidateGeminiJson` / `parseAndValidateGeminiBatchJson` / `parseAndValidateGeminiInput` はすべて `validateSingleGeminiItem` を経由するため、単一取り込み・一括取り込み（最大 6 本）の双方で完全に同一の検証・正規化が適用される。また、`mergeGeminiPayloadIntoBottle` は `{ ...payload.referencePrice }` でディープコピーするため、`userEditedFields` による `'referencePrice'` 保護もそのまま維持される。

---

## 4. 表示・編集 UI の設計

### 4.1 共通バッジコンポーネント（`src/components/Badge.tsx`）

販売情報ベースと根拠ベース推測の視覚的区別を全画面で統一するため、`ReferencePriceBasisBadge` を新設する。

| `estimationBasis` | 表示文言 | スタイル案（Tailwind） | 意図 |
| :--- | :--- | :--- | :--- |
| `'market'` | `販売情報ベース` | `bg-emerald-50 text-emerald-800 border-emerald-200` | 国内販売情報の裏付けに基づく推定であることを落ち着いた色で明示 |
| `'inferred'` | `根拠から推測` | `bg-orange-100 text-orange-900 border-orange-300` | amber 系カード内でも埋もれず、利用者が「販売情報ではなく推測値である」と一目で識別できるコントラストを確保 |
| `undefined` | （表示しない） | — | 旧データ・区分未指定手入力の見た目を壊さない |

> [!TIP]
> 色だけに頼らず、`販売情報ベース` / `根拠から推測` という明確な日本語テキストと、推測時のラベル切替（`推測相場:` ＋ `推測根拠:`）を併用することで、色覚多様性やスマホ屋外視認時でも確実に判別できる。

### 4.2 ボトル詳細モーダル（`src/components/BottleDetailModal.tsx`）

- **不変条件の維持**: セクション 7「購入情報と相場目安」の 2 カラム構成（`grid-cols-1 sm:grid-cols-2 gap-3`、左＝stone 系の購入情報カード／右＝amber 系の相場目安カード）はそのまま維持する。購入情報カードは一切変更しない。
- **相場目安カードのレイアウト変更**:
  1. **ヘッダー行**: 左に `相場目安（市場参考値）`、右に既登録ボトル再推定の入口ボタン（§5 参照）。
     - 価格あり時: **`再推定`** ボタン（コンパクト・`min-h-touch` 確保）
     - 価格なし時: カード内に **`相場目安を調べる`** ボタン（§5 参照）
  2. **更新完了通知バナー**（再推定確定直後のみ表示、`explanationNotice` と同型のエメラルド色バナー＋閉じるボタン）。
  3. **価格・区分・取得日・根拠の表示**:
     - `bottle.referencePrice && bottle.referencePrice.estimatedPriceYen !== null` の場合:
       - 価格行:
         - ラベル: `estimationBasis === 'inferred'` のときは **`推測相場:`**、それ以外（`'market'` / `undefined`）のときは **`推定相場:`**
         - 金額（`¥X,XXX`）の横に `<ReferencePriceBasisBadge basis={bottle.referencePrice.estimationBasis} />` をインライン表示（折り返し対応 `flex flex-wrap items-center gap-1.5`）。
       - 取得日行: `取得日: {fetchedDate ?? '未記録'}`（現行維持）。
       - 根拠／補足行:
         - `estimationBasis === 'inferred'` の場合:
           - 視認しやすい通常体（`text-xs text-amber-950 bg-orange-50/80 border border-orange-200/80 rounded-lg px-2.5 py-1.5` 等）で **`推測根拠:`** ＋ `{note || '未記載'}` を明示表示。
         - `estimationBasis === 'market'` または `undefined` の場合:
           - `note` がある場合のみ従来どおり `補足: {note}` を表示。
     - `bottle.referencePrice === null` または `estimatedPriceYen === null` の場合:
       - `相場目安データはありません`（`note` が残っている場合は補助表示）＋ **`相場目安を調べる`** ボタン。

### 4.3 一括取り込み確認モーダル（`src/components/GeminiBatchImportModal.tsx`）

各ボトルカードの相場目安表示ブロック（L480–499）を以下のように更新する。
- `item.data.referencePrice?.estimatedPriceYen !== null && !== undefined` のとき:
  - ラベル: `estimationBasis === 'inferred'` なら **`相場目安（推測）:`**、それ以外は **`相場目安:`**
  - 金額 `¥X,XXX` の横に `<ReferencePriceBasisBadge basis={item.data.referencePrice.estimationBasis} />` を表示
  - 取得日 `（取得日: YYYY-MM-DD）`
  - `note` がある場合: `estimationBasis === 'inferred'` なら **`根拠: {note}`**（明確に折り返し表示）、それ以外は従来どおり `※{note}`
- これにより、一括取り込みの確定前にどのボトルが販売情報ベースでどのボトルが推測なのかを利用者が即座に見分けられる。

### 4.4 ボトル登録・編集モーダル（`src/components/BottleFormModal.tsx`）

「相場目安（市場参考値・任意）」セクション（L1270–1328）を以下のように拡張する（下部の「購入情報（任意）」セクションとは完全分離を維持）。
- **追加 state**: `estimationBasis: ReferencePriceBasis | ''`（初期値: `initialBottle?.referencePrice?.estimationBasis ?? ''`）
- **ヘッダー行**:
  - 左: `相場目安（市場参考値・任意）` ＋ 分離注記
  - 右（**`isEditing === true` のみ表示**、新規登録時は非表示）: **`相場目安を調べる`**（金額空時）／ **`相場目安を再推定`**（金額あり時）ボタン（§5 参照）
- **フォーム項目**:
  1. `推定相場（円・税込目安）`（既存 `<input type="number">`）
     - 値を空文字へ消去した際、整合性のため `estimationBasis` も自動で `''` にクリアする。
  2. `取得日`（既存 `<input type="date">`）
  3. **`推定の根拠区分`**（新規 `<select>`、`estimatedPriceYen.trim() === ''` のときは `disabled` にして整合性を担保）
     - 選択肢:
       - `""`: `未指定`
       - `"market"`: `販売情報ベース（国内販売価格より）`
       - `"inferred"`: `根拠から推測（定価・類似銘柄等）`
  4. **補足／根拠入力欄**（既存 `<input type="text">`）
     - `estimationBasis === 'inferred'` のとき:
       - ラベル: **`推測の根拠（一言）`**
       - placeholder: `例: 720ml メーカー希望小売価格（税込定価）から推測`
     - それ以外のとき:
       - ラベル: `相場の補足メモ`
       - placeholder: `例: 720ml 国内酒販店の税込実売目安、公式通販価格など`
- **編集保護・データ受け渡し**:
  - `estimationBasis` の変更時も `markUserEdited('referencePrice')` を呼び出す。
  - `useEffect`（モーダル再オープン初期化）、`handleImportGeminiPayload`（`currentInput` 構築とマージ結果反映）、`handleSelectReuseBottle`（流用ドラフト反映）、`handleSubmit`（保存レコード生成）のすべてで `estimationBasis` を漏れなく受け渡す。
  - `handleSubmit` で `numRefPrice === null` の場合は `estimationBasis` を出力しない。

### 4.5 変更しない画面
- `BottleCard.tsx`（在庫一覧グリッド）、`GroupDetailSheet.tsx`（同一銘柄シート）、`BottleHistoryList.tsx`（飲んだ記録／手放した酒）には、既存方針どおり相場目安を表示しない。

---

## 5. 既に登録済みのボトル（相場目安が `null` のもの等）への扱いと再推定導線

### 5.1 既存データの扱い（非破壊・自動改変禁止）
1. **既存の `referencePrice: null`（または `estimatedPriceYen: null`）ボトル**:
   - アプリ起動時やアップグレード時に自動で値を埋めたり書き換えたりせず、そのまま保持する。
   - 詳細画面では「相場目安データはありません」に加え、すぐ近くに **`相場目安を調べる`** ボタンを配置し、ユーザーが必要なボトルだけ任意に再推定できるようにする。
2. **既存の `estimatedPriceYen !== null` かつ `estimationBasis: undefined` ボトル**:
   - 旧データ（販売情報ベースか手入力か確定できない）としてそのまま有効保持し、勝手に `'market'` 等の区分を自動付与しない。
   - ユーザーが相場を見直したいときは **`再推定`** ボタン（または編集フォーム）からいつでも更新できる。

### 5.2 再推定導線の方式比較と採用方針

| 案 | 概要 | 長所 | 短所 | 判定 |
| :--- | :--- | :--- | :--- | :--- |
| **案 1: 専用導線なし**（手入力＋編集画面の汎用 Gemini 再相談のみ） | 既存 UI のみで対応 | 実装量が最小 | 汎用相談は写真添付＋全フィールド再生成が前提のため、写真が手元にない既登録ボトルの相場だけ調べたいニーズに合わず、解説や属性の意図しない上書きリスクもある | **不採用** |
| **案 2: 専用「相場目安を調べる／再推定」フロー（1本単位）**<br>（`ReferencePriceEstimateModal`、`ExplanationCorrectionModal` 同型） | 詳細・編集画面から対象ボトルの公開情報のみで相場専用プロンプトを生成 → Gemini で実行（写真不要） → JSON 貼り付け → 現在値と新推定値を比較して確定時のみ `referencePrice` を保存 | ①**写真不要**で登録済み銘柄情報からすぐ再推定できる<br>②**解説・購入価格・属性・写真へ一切触れない**完全非破壊更新<br>③確定前に金額・区分バッジ・根拠メモを確認できる<br>④`docs/requirements.md` §3「再推定は手動で行い結果で上書きする（履歴は残さない）」および `ExplanationCorrectionModal` と UX が完全統一 | 1 本ずつの実行となる（大量未取得ボトルを一括で一気に埋める用途には不向き） | **採用** |
| **案 3: 未取得ボトルの複数本一括再推定**（配列プロンプト） | 相場 `null` のボトルを複数選んで 1 回で Gemini へ投げる | 未取得件数が多い場合の手間が減る | 銘柄取り違え・ID 紐付け崩れ・一部失敗時の確認 UI が複雑化し、今回の変更スコープを大きく超える | 将来拡張候補 |

> [!NOTE]
> **同一銘柄の複数本レコードの扱い**: `explanation-correction-design.md` §2.2 と同様、`sake-collection` は「1 本＝1 レコード」モデルであるため、再推定は開いている 1 本（`bottle.id`）にのみ適用し、他個体を暗黙上書きしない。なお、更新後に既存銘柄流用（`createReuseDraftFromBottle`）や本数増加（`bottleCountAdjustment`）を行うと、最新の `referencePrice`（`estimationBasis` 含む）が自動で引き継がれる。

### 5.3 ドメインロジック仕様（新規：`src/domain/referencePriceEstimate.ts`）

`src/domain/explanationCorrection.ts` と同じ純粋関数アーキテクチャで設計する。

#### 1. 公開情報スナップショットとプライバシー・バイアス遮断
```ts
/** 相場目安の再推定に必要な対象ボトル情報（購入情報・感想メモは一切含めない） */
export interface ReferencePriceEstimateTarget {
  name: string;
  category: SakeCategory;
  abv: number | null;
  volumeMl: number | null;
  categoryAttributes: CategoryAttributes;
  /** 比較表示用の現在値（プロンプト本文にはアンカリング防止のため含めない） */
  currentReferencePrice: ReferencePriceInfo | null;
}

export function toReferencePriceEstimateTarget(
  bottle: BottleRecord
): ReferencePriceEstimateTarget
```
- **プライバシーと独立性の徹底**: `purchaseInfo`（購入価格・購入日・購入場所）と `tastingNote`（感想メモ）を型レベルで遮断する。購入価格を Gemini に渡さないことで、相場目安が購入価格に引きずられる構造汚染を確実に防ぐ。
- **アンカリング防止**: `currentReferencePrice` はステップ 3 の比較表示専用とし、プロンプト本文には古い推定金額を載せない。

#### 2. 再推定プロンプト構築（`buildReferencePriceEstimatePrompt`）
```ts
export function buildReferencePriceEstimatePrompt(
  target: ReferencePriceEstimateTarget,
  options?: { todayDate?: string }
): string
```
- 対象ボトルの公開情報（銘柄名・種類・容量・度数・種類別属性の非空項目）を列挙する。
  - `volumeMl !== null` の場合: `- 容量: {volumeMl}ml` と明記し、この容量の価格のみを調べるよう指示。
  - `volumeMl === null` の場合: 「容量が未登録のため、この銘柄の標準的な流通容量を前提とする場合は `note` に容量を明記してください。対象容量が特定できない場合は無理に推定せず `estimatedPriceYen` を `null` にしてください。」と補足。
- 相場目安の判断ルールは、`src/domain/geminiPrompt.ts` から export した共通定数（`REFERENCE_PRICE_PROMPT_RULES`）をそのまま組み込み、登録時プロンプトとの完全一致を保証する。
- **出力 JSON フォーマット**:
  - **成功時（価格を推定・推測できた場合）**:
    ```json
    {
      "status": "ok",
      "referencePrice": {
        "estimatedPriceYen": 3500,
        "fetchedDate": "2026-11-29",
        "estimationBasis": "market",
        "note": "720ml 国内酒販店の税込実売目安"
      }
    }
    ```
  - **推定不可・根拠不足時**:
    ```json
    {
      "status": "error",
      "errorCode": "INSUFFICIENT_INFO",
      "reason": "銘柄・格付けや基準となる定価・類似銘柄相場が特定できなかったため推定できませんでした"
    }
    ```
    - `errorCode`: `'INSUFFICIENT_INFO'`（根拠不足で推定不可） / `'ESTIMATION_FAILED'`（その他の推定失敗）

#### 3. 回答 JSON 検証仕様（`parseAndValidateReferencePriceEstimateJson`）
```ts
export const REFERENCE_PRICE_ESTIMATE_ERROR_CODES = [
  'INSUFFICIENT_INFO',
  'ESTIMATION_FAILED',
] as const;

export type ReferencePriceEstimateErrorCode =
  (typeof REFERENCE_PRICE_ESTIMATE_ERROR_CODES)[number];

export interface ReferencePriceEstimateProposal {
  referencePrice: ReferencePriceInfo; // estimatedPriceYen は必ず 0 以上の整数
  warnings: string[];
}

export type ReferencePriceEstimateFailureKind =
  | 'gemini_reported'
  | 'unestimable_null'
  | 'invalid_json'
  | 'invalid_schema';

export interface ReferencePriceEstimateFailure {
  kind: ReferencePriceEstimateFailureKind;
  errorCode?: ReferencePriceEstimateErrorCode;
  title: string;
  reasons: string[];
  hint: string;
}

export type ReferencePriceEstimateValidationResult =
  | { success: true; proposal: ReferencePriceEstimateProposal }
  | { success: false; failure: ReferencePriceEstimateFailure };
```

| ケース | 判定条件 | 戻り値と振る舞い | 現在値への影響 |
| :--- | :--- | :--- | :--- |
| **1. 明示的失敗 JSON** | `obj.status === 'error'` または `obj.errorCode` / `obj.error` が非空（fail-closed: `referencePrice` が同居していてもエラー優先） | `success: false`, `kind: 'gemini_reported'`。理由と対処ヒントを表示 | **変更なし** |
| **2. 根拠不足による `null` 返却** | `status` が `'ok'` または省略で、`referencePrice.estimatedPriceYen === null` | `success: false`, `kind: 'unestimable_null'`。タイトル「根拠が見つからず相場目安を推定できませんでした」＋ Gemini の `note` があれば理由として表示＋「現在の相場目安は変更されません。手入力で設定する場合は編集画面から入力できます。」のヒントを表示 | **変更なし**（既存の相場目安を誤って消さない安全設計） |
| **3. 構文・スキーマ不正** | 空文字、JSON 構文エラー、配列／非オブジェクト、`referencePrice` 欠落、または `estimatedPriceYen` が 0 未満／非数値／`NaN` | `success: false`, `kind: 'invalid_json' \| 'invalid_schema'`。具体的なエラー理由を表示 | **変更なし** |
| **4. 正常な推定案** | `status` が `'ok'` または省略で、有効な `referencePrice`（`estimatedPriceYen` が 0 以上の数値）を含む（※トップレベルに `referencePrice` がある登録形式 JSON でも、`referencePrice` フィールドだけを安全に抽出可。`name` や `description` 等の他フィールドは完全無視） | `success: true`, `proposal: { referencePrice, warnings }`。<br>・`fetchedDate` 欠落／不正時は当日補完＋警告<br>・`estimationBasis` は `trim().toLowerCase()` で正規化、未知値は未指定＋警告<br>・`'inferred'` で `note` 空時は警告<br>・比較画面へ進む | **確定前は変更なし** |

#### 4. レコード適用（`applyReferencePriceEstimate`）とフロー状態遷移
```ts
export function applyReferencePriceEstimate(
  bottle: BottleRecord,
  proposal: ReferencePriceEstimateProposal,
  options?: { nowIso?: string }
): BottleRecord
```
- **更新するフィールドのみ**:
  - `referencePrice`: `{ ...proposal.referencePrice }`（ディープコピー）
  - `userEditedFields`: 既存配列を保持しつつ `'referencePrice'` を重複なく追加（後から汎用 Gemini 再取り込みを行っても再推定結果が上書きされないよう保護）
  - `updatedAt`: `options?.nowIso ?? new Date().toISOString()`（LWW 同期伝播のため更新）
- **完全非破壊（1 ビットも変更しないフィールド）**:
  - `id`, `createdAt`, `deleted`, `name`, `category`, `abv`, `volumeMl`, `categoryAttributes`, `status`, `openedDate`, `finishedDate`, `disposedDate`, `tastingNote`, `wantToBuyAgain`, `description`, `sources`, `purchaseInfo`, `photoIds`, `primaryPhotoId`
- イミュータブルに新しい `BottleRecord` を返し、元の `bottle` を破壊しない。
- モーダル進行状態（`ReferencePriceEstimateFlowState`）も `explanationCorrection.ts` と同様に純粋関数（`createInitialReferencePriceEstimateFlowState`, `advanceToPasteJsonStep`, `applyJsonParseResultToFlowState`, `returnToPromptStep`）で管理し、戻る操作や再オープンで古い `jsonText`・エラー・提案が残留しないようにする。

### 5.4 画面遷移と UI 統合（`ReferencePriceEstimateModal.tsx`）

```mermaid
flowchart TD
    Detail["BottleDetailModal<br/>（相場目安カード）"] -->|"「相場目安を調べる」/「再推定」<br/>（mode: save）"| OpenModal["ReferencePriceEstimateModal 起動"]
    EditForm["BottleFormModal<br/>（既存ボトル編集のみ）"] -->|"「相場目安を調べる」/「相場目安を再推定」<br/>（mode: applyToForm）"| OpenModal

    OpenModal --> Step1["Step 1: 対象情報確認・プロンプトコピー<br/>（銘柄・種類・容量・属性のみ。購入価格は含めない）"]
    Step1 -->|"「プロンプトをコピーして次へ」"| Step2["Step 2: Gemini回答JSON貼り付け"]

    Step2 -->|"「プロンプト確認に戻る」"| Step1
    Step2 -->|"「推定結果を確認する」"| ValidateJson["parseAndValidateReferencePriceEstimateJson"]

    ValidateJson -->|"明示エラー / 根拠不足null / 構文・型エラー"| ErrDisplay["理由とヒントを赤/橙枠表示<br/>（現在の相場目安は一切変更しない）"]
    ErrDisplay --> Step2

    ValidateJson -->|"正常な推定案（market / inferred）"| Step3["Step 3: 現在値と新しい相場目安を比較"]
    Step3 -->|"「JSON貼り付けに戻る」"| Step2
    Step3 -->|"「キャンセル」/ 閉じる"| Cancel["何も変更せず閉じる"]
    Step3 -->|"確定ボタン押下"| BranchMode{"起動モード"}

    BranchMode -->|"mode: save<br/>（詳細画面起点）"| SaveDb["applyReferencePriceEstimate<br/>→ updateBottle で IndexedDB 保存<br/>→ 詳細更新・完了通知表示"]
    BranchMode -->|"mode: applyToForm<br/>（編集画面起点）"| ApplyForm["フォームの相場目安欄・<br/>userEditedFields へ反映して閉じる<br/>（更新を保存で確定）"]
```

#### モーダルの UX 仕様
- **サイズ・アクセシビリティ**: `role="dialog"`, `aria-modal="true"`, `aria-label="相場目安を再推定"`, `w-full max-w-lg md:max-w-2xl h-full h-dvh max-h-dvh sm:h-auto sm:max-h-[90vh] sm:rounded-3xl flex flex-col`。全ボタン `min-h-touch`（44px 以上）。
- **ステップインジケータ**: `1. プロンプトをコピー` → `2. 結果を貼り付け` → `3. 比較して確定` の 3 ステップ。
- **Step 1（プロンプトコピー）**:
  - Gemini へ送信される対象情報（銘柄名・種類・容量・度数・属性）のサマリーと「購入価格・購入日・感想メモは含まれません」の安心注記を表示。
  - 折りたたみ式の「生成されるプロンプトを確認」トグルを用意。
  - 「プロンプトをコピーして次へ」ボタンでコピー＋ Step 2 へ遷移（コピー失敗時もフォールバック対応）。
- **Step 2（JSON 貼り付け）**:
  - JSON 貼り付け欄＋「根拠不足で推定できなかった場合でも、キャンセルすれば現在の相場目安はそのまま残ります」の案内。
  - 検証エラー／`unestimable_null` 時はタイトル・理由・対処ヒントを明示表示し、現在値を一切変更しない。
- **Step 3（比較確認＆確定）**:
  - `md:grid-cols-2`（スマホ幅は縦並び）で **「現在の相場目安」**（未取得時は「未取得」）と **「新しい相場目安」** を並列比較。
  - 新しい相場目安には `<ReferencePriceBasisBadge />`（`販売情報ベース` or `根拠から推測`）・金額・取得日・`推測根拠:` または `補足:` を明確表示。
  - 警告（取得日補完、`inferred` で `note` 空、未知 `estimationBasis` 除外等）がある場合は琥珀色の警告バナーを表示。
  - 確定ボタン:
    - `mode === 'save'`: **「この相場目安を保存する」**（`isSubmitting` で二重実行防止）
    - `mode === 'applyToForm'`: **「この相場目安を編集フォームに反映する」**

---

## 6. 影響範囲監査（変更対象ファイルと変更禁止ファイル）

### 6.1 変更対象ファイル

| ファイル | 種別 | 変更内容 | 担当 PR |
| :--- | :---: | :--- | :---: |
| `docs/reference-price-inference-design.md` | 新規 | 本設計書 | PR 1 |
| `README.md` | 変更 | ドキュメント一覧へ本設計書のリンクを追記 | PR 1 |
| `src/types/sake.ts` | 変更 | `REFERENCE_PRICE_BASES`, `ReferencePriceBasis` を定義し、`ReferencePriceInfo` に `estimationBasis?: ReferencePriceBasis` をオプショナル追加 | PR 1 |
| `src/domain/geminiPrompt.ts` | 変更 | 共通定数 `REFERENCE_PRICE_PROMPT_RULES` 定義、`buildGeminiConsultationPrompt` の原則 5 と見本 JSON 更新、`validateSingleGeminiItem` の `estimationBasis` 正規化・検証・警告追加 | PR 1 |
| `src/domain/validation.ts` | 変更 | `validateBottleRecord` に `estimationBasis` の値・整合性（`estimatedPriceYen === null` 時は不可）および `note` 型検証・`Number.isFinite` 検査を追加 | PR 1 |
| `scripts/verify-data.ts` | 変更 | `verifySampleData` の `referencePrice` 検証に `estimationBasis` と `note` の検査を追加 | PR 1 |
| `src/data/sampleData.ts` | 変更 | サンプルデータの `referencePrice` に `'market'` / `'inferred'`（根拠一言付き）/ 未指定（旧データ互換）/ `null` の 4 パターンを整備 | PR 1 |
| `tests/geminiImport.test.ts` | 変更 | 登録プロンプトの相場推測ルール・原則1〜4不変・AI-2 見本 JSON・`estimationBasis` 取り込み正規化・警告テストを追加・更新 | PR 1 |
| `tests/validation.test.ts` | 変更 | `estimationBasis` 正常系（`'market'` / `'inferred'` / 省略）・異常系（未知値・`estimatedPriceYen: null` 時の指定・非文字列 `note`）テストを追加 | PR 1 |
| `tests/setup.test.ts` | 変更 | サンプルデータに `'market'` / `'inferred'` / 省略 / `null` の各パターンが含まれ整合することを確認するテストを追加 | PR 1 |
| `tests/registrationFlow.test.ts` | 変更 | 流用（`createReuseDraftFromBottle`）および再取り込みマージ（`mergeGeminiPayloadIntoBottle`）で `estimationBasis` が保持・保護されるテストを追加 | PR 1 |
| `src/components/Badge.tsx` | 変更 | `ReferencePriceBasisBadge` コンポーネントを追加 | PR 2 |
| `src/components/BottleDetailModal.tsx` | 変更 | 相場目安カードで根拠区分バッジ・`推測相場:` / `推測根拠:` 表示を実装（PR 2）、再推定ボタン・通知バナー統合（PR 3） | PR 2, PR 3 |
| `src/components/GeminiBatchImportModal.tsx` | 変更 | 一括取り込み確認カードの相場目安欄に根拠区分バッジと推測根拠表示を追加 | PR 2 |
| `src/components/BottleFormModal.tsx` | 変更 | 相場目安セクションに `estimationBasis` state・根拠区分セレクト・動的ラベル切替・保存整合を追加（PR 2）、編集時のみの再推定ボタン＆モーダル統合（PR 3） | PR 2, PR 3 |
| `src/domain/referencePriceEstimate.ts` | 新規 | 既登録ボトルの相場目安再推定ドメイン純粋関数群（スナップショット・プロンプト生成・JSON 検証・レコード適用・フロー状態遷移） | PR 3 |
| `tests/referencePriceEstimate.test.ts` | 新規 | `referencePriceEstimate.ts` の恒常テスト一式（プライバシー遮断・プロンプト・検証・適用・同期マージ整合） | PR 3 |
| `src/components/ReferencePriceEstimateModal.tsx` | 新規 | 既登録ボトルの相場目安再推定 3 ステップモーダル UI | PR 3 |
| `src/App.tsx` | 変更 | 詳細画面起点の `ReferencePriceEstimateModal` 状態・確定保存ハンドラー・通知表示を統合 | PR 3 |

### 6.2 変更禁止ファイル（不変条件の担保対象）
- `src/domain/explanationCorrection.ts`, `src/components/ExplanationCorrectionModal.tsx`, `tests/explanationCorrection.test.ts`（解説修正フローおよび解説の正確さ方針の完全維持）
- `src/storage/db.ts`（`DB_VERSION = 1`・ストア構造不変）
- `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `src/storage/syncService.ts`（同期ロジック不変）
- `gas/*`, `functions/*`（バックエンド・Cloudflare Pages Functions 不変）
- `src/components/BottleCard.tsx`, `src/components/GroupDetailSheet.tsx`, `src/components/BottleHistoryList.tsx`（一覧・履歴画面は相場目安非表示のまま不変）
- `src/domain/categories.ts`, `src/domain/sortAndGroup.ts`, `src/domain/searchAndFilter.ts`, `src/domain/status.ts`, `src/domain/bulkOpen.ts`（種類・並び順・グループ化・検索・状態遷移不変）

---

## 7. 恒常テスト方針

`AGENTS.md` §3 に従い、恒常テストは **ドメインロジック・スキーマ検証・同期マージ整合** のみを対象とし、UI のソース文字列テストは追加しない。

### 7.1 `tests/geminiImport.test.ts`（PR 1）
1. **登録プロンプトの相場目安推測ルールと不変原則の検証**:
   - `buildGeminiConsultationPrompt({ todayDate: '2026-11-29' })` に以下がすべて含まれること:
     - 既存の解説厳格原則（`確実に裏付けが取れた事実のみ`、`「不明」と明記`、`宣伝文句や誇張は禁止`、`300〜500字を目安`）が無変更で残っていること。
     - 緩和対象が相場目安のみであり、銘柄名・属性・解説本文には推測を持ち込まない明示があること。
     - `日本円のみ`、`容量（volumeMl）が異なる商品の相場は絶対に混ぜない` が維持されていること。
     - 優先順位 1（`market`＝国内販売情報）と優先順位 2（`inferred`＝メーカー希望小売価格／別容量換算／同格類似銘柄相場／海外価格換算の根拠範囲、および `note` に根拠を一言記載する指示）、および根拠が成り立たない場合は `estimatedPriceYen` を `null` にする指示が含まれること。
2. **AI-2 見本 JSON の継続パス**:
   - `extractJsonFromText(prompt)` にコメントが含まれず、`JSON.parse` および `parseAndValidateGeminiJson(extracted, { todayDate: '2026-11-29' })` が `success: true`, `warnings: []`, `data.referencePrice?.estimationBasis === 'market'` で通ること。
3. **`parseAndValidateGeminiJson` の `estimationBasis` 検証・正規化テスト**:
   - `estimationBasis: "market"` がそのまま `'market'` として取り込まれ警告 0 であること。
   - `estimationBasis: "inferred"` ＋根拠 `note` あり が `'inferred'` として取り込まれ警告 0 であること。
   - `estimationBasis: " Market "` / `"INFERRED"` の大小文字・前後空白が正規化されて受理されること。
   - `estimationBasis: "inferred"` で `note` が空／欠落の場合は取り込み成功しつつ根拠メモ空欄の警告が出ること。
   - `estimationBasis` 省略／`null`／`""`（旧フォーマット互換）が `estimationBasis: undefined` で警告 0 で通ること。
   - `estimationBasis: "guess"` や `123` など未知・不正型の値はエラーにせず警告付きで `estimationBasis: undefined` にフォールバックすること。
   - `estimatedPriceYen: null` かつ `estimationBasis: "inferred"` の場合は `estimationBasis` が除外され警告が出ること（`estimatedPriceYen: null` かつ `estimationBasis: null` は警告なし）。
4. **配列一括取り込み（`parseAndValidateGeminiBatchJson`）での混在検証**:
   - 1 本目が `'market'`、2 本目が `'inferred'`（根拠 `note` 付き）、3 本目が `referencePrice: null` の配列 JSON を取り込んだ際、各要素の `estimationBasis` と `note` が独立して正しく検証されること。

### 7.2 `tests/validation.test.ts` & `tests/setup.test.ts` & `tests/registrationFlow.test.ts`（PR 1）
1. **`validateBottleRecord` / `validateBackupData`（`tests/validation.test.ts`）**:
   - `estimationBasis: 'market'`、`estimationBasis: 'inferred'`、`estimationBasis` 省略（旧バックアップ互換）、`referencePrice: null` の全パターンがパスすること。
   - `estimationBasis: 'unknown'` や非文字列がエラーで弾かれること。
   - `estimatedPriceYen: null` なのに `estimationBasis: 'inferred'` が付いている矛盾レコードがエラーで弾かれること。
   - `referencePrice.note` が文字列以外の型（数値・配列等）の場合にエラーで弾かれること。
   - `estimatedPriceYen: Number.NaN` がエラーで弾かれること。
   - 購入価格（`purchaseInfo.purchasePriceYen`）と相場目安（`referencePrice.estimatedPriceYen` / `estimationBasis`）の構造分離検証が維持されること。
2. **サンプルデータ確認（`tests/setup.test.ts`）**:
   - `SAMPLE_BOTTLES` に `'market'`・`'inferred'`（非空 `note` 付き）・`estimationBasis` 省略・`referencePrice: null` の全パターンが存在し、全件が `validateBottleRecord` をパスすること。
3. **流用・再取り込み保護（`tests/registrationFlow.test.ts`）**:
   - `createReuseDraftFromBottle` で `estimationBasis: 'inferred'` と `note` が正しく複製され、購入情報はリセットされること。
   - `mergeGeminiPayloadIntoBottle` で `userEditedFields` に `'referencePrice'` がある場合は既存の `estimationBasis` を含めて上書き保護され、ない場合は新しい `estimationBasis` を含めて反映されること。

### 7.3 新規 `tests/referencePriceEstimate.test.ts`（PR 3）
1. **プライバシー・独立性遮断（`toReferencePriceEstimateTarget` & `buildReferencePriceEstimatePrompt`）**:
   - 生成されたプロンプトに対象ボトルの銘柄名・種類・容量・度数・種類別属性および共通の相場目安ルールが含まれること。
   - 対象ボトルの **購入価格・購入日・購入場所・感想メモ・既存の相場目安金額** がプロンプトに一切含まれないこと。
   - `volumeMl === null` のボトルでも破綻なくプロンプト生成され、容量未登録時の注意指示が含まれること。
2. **JSON 検証（`parseAndValidateReferencePriceEstimateJson`）**:
   - 成功 JSON（`estimationBasis: 'market'` および `'inferred'`＋根拠 `note`）が正しく検証・正規化されること。
   - 登録用 JSON 形式（`name` や `description` 等が混在）を貼り付けても `referencePrice` だけを安全に抽出し他フィールドを無視すること。
   - `fetchedDate` 欠落時の当日補完警告、`'inferred'`＋`note` 空時の警告、未知 `estimationBasis` の警告フォールバックが機能すること。
   - `estimatedPriceYen: null` のときは `success: false`, `failure.kind === 'unestimable_null'` となり現在値を保護すること。
   - `status: "error"`（`INSUFFICIENT_INFO` / `ESTIMATION_FAILED` / 未知コード、および `referencePrice` 同居の fail-closed ケース）が `success: false`, `failure.kind === 'gemini_reported'` として理由・ヒントを返すこと。
   - 空文字・壊れた JSON・自然文のみ・JSON 配列・負数・文字列価格が `invalid_json` / `invalid_schema` として弾かれること。
3. **レコード適用・非破壊・同期整合（`applyReferencePriceEstimate`）**:
   - `referencePrice`・`userEditedFields`（`'referencePrice'` 追加・重複なし）・`updatedAt` のみがイミュータブルに更新され、元オブジェクトが破壊されないこと。
   - `description`・`sources`・`purchaseInfo`・`tastingNote`・`status`・日付・`photoIds`・`categoryAttributes` が 1 ビットも変わらないこと。
   - 適用後レコードが `validateBottleRecord` を完全にパスすること。
   - 適用後レコードと旧レコードを `mergeBottleCollections`（LWW 同期マージ）へかけた際、新しい相場目安（`estimationBasis` 含む）が勝つこと。
   - 適用後レコードに対し `mergeGeminiPayloadIntoBottle` で汎用再取り込みを行っても、`userEditedFields` の `'referencePrice'` により再推定結果が保護されること。
4. **フロー状態遷移純粋関数**:
   - Step 1 → Step 2 → 検証失敗 → 再検証成功 → Step 3 → 戻る操作で古いエラーや提案が残留しないこと。

### 7.4 既存テストの非回帰確認
- `tests/explanationCorrection.test.ts`, `tests/syncMerge.test.ts`, `tests/gasBackend.test.ts`, `tests/bottleCountAdjustment.test.ts`, `tests/bulkOpen.test.ts` を無変更のまま実行し全件パスすること。

---

## 8. PR 分割案（全 3 PR）と設計条件チェックリスト

`AGENTS.md` §4 に従い、各 PR が適切なレビュー単位となり、かつ各 PR 単独で `npm run verify` exit 0 を満たすよう、機能スライス別の **3 PR** に分割する。

| PR | ブランチ名 | 概要 | 主な対象ファイル |
| :-: | :--- | :--- | :--- |
| **PR 1** | `feat/reference-price-inference-schema-and-prompt` | 設計書・`README.md`・`ReferencePriceInfo` 型拡張・登録プロンプト改定・取り込み／バックアップ／データ検証・サンプルデータ・恒常テスト | `docs/reference-price-inference-design.md`, `README.md`, `src/types/sake.ts`, `src/domain/geminiPrompt.ts`, `src/domain/validation.ts`, `scripts/verify-data.ts`, `src/data/sampleData.ts`, `tests/geminiImport.test.ts`, `tests/validation.test.ts`, `tests/setup.test.ts`, `tests/registrationFlow.test.ts` |
| **PR 2** | `feat/reference-price-inference-display-ui` | 販売情報ベース vs 根拠ベース推測のバッジ・根拠表示・編集フォーム対応（詳細画面・一括取り込み確認・登録/編集フォーム） | `src/components/Badge.tsx`, `src/components/BottleDetailModal.tsx`, `src/components/GeminiBatchImportModal.tsx`, `src/components/BottleFormModal.tsx` |
| **PR 3** | `feat/reference-price-reestimate-flow` | 既登録ボトル（`referencePrice: null` 等）の専用再推定ドメインロジック・恒常テスト・再推定モーダル UI・詳細/編集画面統合 | `src/domain/referencePriceEstimate.ts`, `tests/referencePriceEstimate.test.ts`, `src/components/ReferencePriceEstimateModal.tsx`, `src/components/BottleDetailModal.tsx`, `src/components/BottleFormModal.tsx`, `src/App.tsx` |

### PR 本文用「設計条件チェックリスト」

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「対応箇所」「検証方法」を記入して PR 本文に含めること。

#### PR 1 チェックリスト（`feat/reference-price-inference-schema-and-prompt`）
- [ ] **データモデルの拡張と完全後方互換**: `src/types/sake.ts` に `REFERENCE_PRICE_BASES`（`'market' | 'inferred'`）と `ReferencePriceInfo.estimationBasis?` がオプショナル追加され、`BackupData.schemaVersion`（`1`）・`purchaseInfo` 分離構造・その他フィールドに変更がないこと
- [ ] **解説本文の正確さ方針の完全維持**: `buildGeminiConsultationPrompt` の原則 1〜4（裏付け必須・不明は「不明」・誇張禁止・4部構成 300〜500字目安）が緩和されておらず、緩和対象が `referencePrice` のみであり推測価格・根拠を解説本文に書かない旨が明示されていること
- [ ] **登録プロンプトの相場目安ルール整備と AI-2 維持**: 優先順位 1（国内販売情報＝`"market"`）、優先順位 2（定価・別容量換算・同格類似銘柄・海外価格換算の根拠範囲＝`"inferred"`＋根拠一言を `note` へ明記）、根拠不在時は `null`、日本円のみ・容量混在禁止が共有定数として定義され、見本 JSON が `extractJsonFromText` → `JSON.parse` → `parseAndValidateGeminiJson` をエラー 0・警告 0 で通過すること
- [ ] **取り込み JSON の 2 段階検証・正規化**: `validateSingleGeminiItem` で `estimationBasis` の正規化、`'inferred'` かつ `note` 空欄時の警告、未知値の警告付き未指定フォールバック、`estimatedPriceYen === null` 時の `estimationBasis` 除外が単一・一括取り込み双方で動作すること
- [ ] **バックアップ・サンプルデータ検証の整合**: `validateBottleRecord` および `scripts/verify-data.ts` で `estimationBasis` の値制約・`estimatedPriceYen === null` 時の非許容・`note` 型・`Number.isFinite` が検査され、`src/data/sampleData.ts` に `'market'` / `'inferred'` / 省略 / `null` の全パターンが整備されていること
- [ ] **非対象領域の不変**: `src/domain/explanationCorrection.ts`, `src/storage/db.ts`, `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `gas/*`, `functions/*` に変更がないこと
- [ ] **恒常テストと標準検証**: 設計書 §7.1〜7.2 の全テストケースが実装され、`npm run verify`（data / types / lint / test / build）が exit 0 であること

#### PR 2 チェックリスト（`feat/reference-price-inference-display-ui`）
- [ ] **販売情報ベースと根拠ベース推測の明確な表示区別**: `ReferencePriceBasisBadge` により `'market'` は「販売情報ベース」、`'inferred'` は「根拠から推測」、未指定（旧データ）はバッジ非表示として統一され、色だけでなく文言・ラベル（`推測相場:` / `推測根拠:`）でも見分けられること
- [ ] **推測根拠の一言表示**: `BottleDetailModal` および `GeminiBatchImportModal` で、`estimationBasis === 'inferred'` のときに推測根拠（`note`）が「推測根拠:」／「根拠:」として一目で分かる形で表示されること
- [ ] **購入価格との分離表示の維持**: `BottleDetailModal` の購入情報カードと相場目安カードの左右別枠構成、および `BottleFormModal` の購入情報セクションと相場目安セクションの完全分離が維持されていること
- [ ] **登録・編集フォームでの完全対応**: `BottleFormModal` で `estimationBasis` の編集（未指定／販売情報ベース／根拠から推測）、`'inferred'` 選択時のラベル切替（`推測の根拠（一言）`）、価格空欄時の `estimationBasis` 自動クリア、手編集保護（`markUserEdited('referencePrice')`）、流用・Gemini 取り込み時の受け渡しが漏れなく動作すること
- [ ] **一覧画面・解説修正・同期の非破壊**: `BottleCard.tsx`, `GroupDetailSheet.tsx`, `BottleHistoryList.tsx`, `ExplanationCorrectionModal.tsx`, `src/domain/syncMerge.ts`, `gas/*` に変更がないこと
- [ ] **標準検証**: `npm run verify`（data / types / lint / test / build）が exit 0 であり、抑制コメントや安易な `any` が含まれないこと

#### PR 3 チェックリスト（`feat/reference-price-reestimate-flow`）
- [ ] **外部 LLM API 直呼び出し禁止と既存データ非破壊**: 既登録ボトルの `referencePrice: null` や旧データを自動書き換えせず、プロンプト生成＋JSON 取り込み方式のみで手動再推定できること
- [ ] **プライバシー遮断とアンカリング防止**: `toReferencePriceEstimateTarget` および `buildReferencePriceEstimatePrompt` が対象ボトルの公開情報のみを含め、購入価格・購入日・購入場所・感想メモ・既存推定金額を一切プロンプトに含めないこと。相場目安ルールは `geminiPrompt.ts` の共通定数と単一正本で一致していること
- [ ] **失敗・根拠不足 `null` 時の完全非破壊**: 明示エラー JSON（`INSUFFICIENT_INFO` / `ESTIMATION_FAILED`）、`estimatedPriceYen: null`、構文・スキーマ不正のいずれでも現在値を一切変更せず、理由と対処ヒントを分かりやすく表示すること
- [ ] **比較確認後の部分更新と保護・同期整合**: `applyReferencePriceEstimate` が `referencePrice`・`userEditedFields`（`'referencePrice'` 追加）・`updatedAt` のみをイミュータブルに更新し、解説・購入情報・属性・状態・写真・感想メモを一切変更せず、`validateBottleRecord` および `mergeBottleCollections` と整合すること
- [ ] **入口配置と 2 起動モードの両立**: `BottleDetailModal`（`mode: 'save'`、即保存＋詳細最新化＋完了通知）および `BottleFormModal`（`isEditing === true` のみ、`mode: 'applyToForm'`、フォーム反映のみ）から `ReferencePriceEstimateModal` を開け、新規登録画面に不要なボタンが出ないこと
- [ ] **レスポンシブ UI と操作性**: モーダルがスマホ幅（縦並び比較・`h-dvh max-h-dvh`）と PC 幅（`md:grid-cols-2` 並列比較）に対応し、全タップ対象が 44px 以上（`min-h-touch`）であること
- [ ] **恒常テストと標準検証**: `tests/referencePriceEstimate.test.ts` に設計書 §7.3 の全ケースが実装され、`npm run verify`（data / types / lint / test / build）が exit 0 であること

---

## 9. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータ（14 本）を読み込んだ状態で、スマホ幅（390px）および PC 幅（1280px）の両方で以下を確認する。

1. **表示の区別確認（詳細画面・4 パターン）**:
   - `'market'` サンプルの詳細を開き、「相場目安（市場参考値）」欄に `販売情報ベース` バッジ・`推定相場:`・`補足:` が表示され、左側の「購入情報」欄と分離されていること。
   - `'inferred'` サンプルの詳細を開き、`根拠から推測` バッジ・`推測相場:`・`推測根拠:`（一言の根拠）が一目で識別できること。
   - `estimationBasis` 省略サンプルの詳細を開き、バッジなしで従来どおり正常表示されること。
   - `referencePrice: null` サンプルの詳細を開き、「相場目安データはありません」と「相場目安を調べる」ボタンが表示されること。
2. **新規登録・一括取り込み確認**:
   - 新規登録モーダルで「相談プロンプトをコピー」を実行し、コピー内容に相場目安の 2 段階ルール（`market` / `inferred` / 根拠範囲 / 根拠不在時は `null`）が含まれ、解説の正確さ原則（裏付け必須・不明は「不明」）が維持されていること。
   - `estimationBasis: "inferred"` と根拠 `note` を含む単一 JSON を取り込み、フォームの根拠区分が「根拠から推測」、欄ラベルが「推測の根拠（一言）」に切り替わり、購入価格欄が空のまま分離されていること。
   - `market` と `inferred` が混在する配列 JSON（2〜3 本）を取り込み、`GeminiBatchImportModal` の各カードで両者のバッジと根拠表示が見分けられること。
3. **既登録ボトル（`referencePrice: null`）の再推定確認（詳細起点）**:
   - `referencePrice: null` のボトル詳細で「相場目安を調べる」をタップ。
   - Step 1 の「生成されるプロンプトを確認」で、購入価格や感想メモが含まれていないことを確認してコピー。
   - Step 2 で `{"status":"ok","referencePrice":{"estimatedPriceYen":4200,"fetchedDate":"2026-11-29","estimationBasis":"inferred","note":"720ml メーカー希望小売価格（税込定価）から推測"}}` を貼り付け → Step 3 で「未取得」vs「推測相場 ¥4,200（根拠から推測）」を比較表示。
   - 「この相場目安を保存する」をタップ → 詳細画面が即座に更新され、完了通知が表示されること。解説・購入情報・写真・状態が一切変わっていないこと。リロード後も保持されること。
4. **失敗・根拠不足・キャンセル時の非破壊確認**:
   - 既に相場目安があるボトルで「再推定」を開き、`{"status":"ok","referencePrice":{"estimatedPriceYen":null,"fetchedDate":"2026-11-29","note":"根拠なし"}}` や `{"status":"error","errorCode":"INSUFFICIENT_INFO","reason":"特定不可"}` を貼り付け → 理由が表示され、既存の相場目安が消されないこと。
   - Step 3 まで進んで「キャンセル」で閉じた場合も現在値が変わらないこと。
5. **編集画面起点の再推定とバックアップ整合**:
   - 編集モーダルで他項目（例: メモ）を編集した状態で「相場目安を再推定」→ 確定するとフォームの相場目安欄だけが更新され未保存メモが保持されること。「更新を保存」で永続化されること。
   - 新規登録モーダルに再推定ボタンが表示されないこと。
   - 「データ管理・設定」からバックアップを書き出し、再読み込み（`validateBackupData`）が正常に完了すること。

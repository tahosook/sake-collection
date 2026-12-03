# sake-collection 種類の改定（10種 → 12種）設計書

作成日: 2026-11-29  
作成者: Argon (Antigravity)  
ステータス: 実装済（履歴記録・現行仕様は docs/architecture.md を参照）  
前提ブランチ / 設計: `main` および `fix/gemini-prompt-category-hint`（[category-hint-fix-design.md](category-hint-fix-design.md) の中立 4 部ガイド方式を前提とする）  
参照文書: [AGENTS.md](../../AGENTS.md) ／ [step1-design.md](step1-design.md) ／ [step2-design.md](step2-design.md) ／ [step3-4-design.md](step3-4-design.md) ／ [explanation-correction-design.md](explanation-correction-design.md) ／ [category-hint-fix-design.md](category-hint-fix-design.md) ／ [step4-operations.md](../step4-operations.md)

---

## 1. 背景・目的・決定事項・不変条件

### 1.1 背景と決定事項
現在の `sake-collection` は固定 10 種類（日本酒・ワイン・ウイスキー・ジン・焼酎・ビール・ブランデー・シェリー・ウォッカ・その他）で運用しているが、実コレクションの構成に合わせて以下の **2 点の改定を行い、固定 12 種類** とする。

1. **`スパークリングワイン` を `ワイン` から独立させる**（従来は `ワイン` の `wineType` 属性で泡として表現。実コレクションでも複数本保有しており、独立管理のニーズがある）
2. **`梅酒・果実酒` を新設する**（従来は `その他` に分類。実コレクションでも梅酒・果実リキュールを一定数保有しており、独立管理のニーズがある）
3. テキーラ・紹興酒（およびラム・ミード・ハーブ系リキュール等）は引き続き **`その他`** のままにする。

#### 確定した 12 種類および並び順（`SAKE_CATEGORIES` の正本順序）

| 順序 (`CATEGORY_ORDER`) | 種類名 (`SakeCategory`) | 変更区分 |
| :-: | :--- | :--- |
| 0 | `日本酒` | 既存 |
| 1 | `ワイン` | 既存（スティルワイン中心へ文言整理） |
| 2 | **`スパークリングワイン`** | **新設**（ワインの直後） |
| 3 | `ウイスキー` | 既存 |
| 4 | `ジン` | 既存 |
| 5 | `焼酎` | 既存 |
| 6 | `ビール` | 既存 |
| 7 | `ブランデー` | 既存 |
| 8 | `シェリー` | 既存 |
| 9 | `ウォッカ` | 既存 |
| 10 | **`梅酒・果実酒`** | **新設**（ウォッカの後、`その他` の前） |
| 11 | `その他` | 既存（例示から果実リキュールを分離し、テキーラ・紹興酒等を明示） |

### 1.2 完了条件
1. 新しい 2 種類（`スパークリングワイン`、`梅酒・果実酒`）について、種類別の属性（`categoryAttributes` と表示ラベル）および説明修正フローで使う解説の記述軸（`CATEGORY_DESCRIPTION_AXES`）が定義されていること。
2. 登録プロンプト（種類リスト・分類ガイド・属性キー案内）と画面の種類選択・フィルター・並び順・まとめ表示・検索・バッジ・サンプルデータ・検証・テストがすべて 12 種に矛盾なく追随し、既存箇所とのドリフトが一切起きないこと。
3. 既存ボトル（泡として登録済みのワインおよび「その他」内の梅酒・果実酒）の移行方針、および同期・取り込み側の種類バリデーションの振る舞い（未知の種類値を受けた側の扱いを含む）が確定していること。
4. 各 PR 単独で標準検証コマンド `npm run verify`（`verify:data` / `verify:types` / `verify:lint` / `verify:test` / `verify:build`）が exit 0 で通ること。

### 1.3 変えてはいけないこと（不変条件）
- **`BottleRecord` のデータ形式そのものは変更しない**:
  - `BottleRecordBase` / `PhotoRecord` / `BackupData`（`schemaVersion: 1`）のフィールド構成・DB バージョン（`DB_VERSION = 1`）・IndexedDB ストア構成は変更しない。
  - 種類の変更は `SAKE_CATEGORIES` 文字列リテラルユニオンへの 2 値追加と、`CategoryAttributesMap` への 2 エントリ追加のみ。
  - 既存の `WineAttributes.wineType` キーは削除せず維持し、旧データ（`category: 'ワイン'` かつ `wineType: '泡'` 等）および旧バックアップ JSON（10 種時代）との完全な後方互換性を保つ。
- **同期の仕組み（`syncMerge`／`syncService`／GAS の同期ロジック）は変更しない**:
  - `src/domain/syncMerge.ts`、`src/services/syncService.ts`、`src/storage/syncService.ts`、`functions/api/sync-config.ts` は **一切変更しない**。
  - `gas/Code.gs` についても、同期プロトコル・LWW マージ・4 フェーズ処理・シート構造・Drive 処理・認証・ガードロジックは **一切変更しない**。
  - **【重要・唯一の GAS 側必要変更】** 調査の結果、`gas/Code.gs`（L33〜44）にはサーバー側ペイロード検証用の許可リスト定数 `VALID_CATEGORIES`（10 種ハードコード）が存在し、L275 でリスト外の `category` を `INVALID_PAYLOAD` として拒否する仕様になっていることが判明した。これを放置すると新 2 種のボトルを同期した際に必ず失敗するため、**同期ロジックは一切変えず、`gas/Code.gs` の許可種類リスト定数 `VALID_CATEGORIES` への 2 要素追加のみ** を実施する（詳細は §5）。
- **外部 LLM API の直接呼び出し禁止・品質ルール（`AGENTS.md` §1, §2, §6）**:
  - 画面文言は日本語、コード識別子は英語。`@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` / `eslint-disable` / 安易な `any` は禁止。実データ・秘匿情報はリポジトリに含めない。

---

## 2. 新 2 種類のデータ定義（`categoryAttributes`・記述軸・バッジ色）

### 2.1 種類別属性（`categoryAttributes`）とラベル定義

既存の他種類（各 2〜4 項目）と粒度を揃えつつ、ワインからの移行互換性とラベル・公式情報からの裏付けやすさを重視して以下を定義する。

#### (1) `スパークリングワイン` (`SparklingWineAttributes` / 4 項目)
ワイン（`WineAttributes`）と共通する 3 キー（`grapeVarieties`, `region`, `vintageYear`）を**完全に同一キー名**で揃えることで、既存「ワイン（泡）」ボトルからの移行時・フォームでの種類切替時に値を損なわず引き継げるようにし、まとめ表示・重複判定のヴィンテージ年処理も統一する。

| 属性キー | 型 | 表示ラベル | 記入例・用途 |
| :--- | :--- | :--- | :--- |
| `grapeVarieties` | `string \| undefined` | `品種` | `"シャルドネ 60%, ピノ・ノワール 40%"` |
| `region` | `string \| undefined` | `産地` | `"フランス シャンパーニュ"`, `"スペイン ペネデス"`, `"イタリア ヴェネト"` |
| `sparklingType` | `string \| undefined` | `タイプ・製法` | `"白・ブリュット（瓶内二次発酵）"`, `"ロゼ・辛口"`, `"エクストラ・ドライ（シャルマ方式）"` 等（色・甘辛度・製法のうち確認できた事実を簡潔に記述） |
| `vintageYear` | `number \| null \| undefined` | `年（ヴィンテージ）` | `2018`（ノンヴィンテージ NV は `null`）。**ワインと同様、まとめ表示の別銘柄判定および重複判定に使用する** |

- **既存 `WineAttributes.wineType` の扱い**:
  - 型・キー名（`wineType?: string;`）およびラベル（`タイプ`）は維持する。
  - コメントおよび登録プロンプトの例示を `赤・白・ロゼ・オレンジ等`（`泡` を除外）へ更新する。既存データに `wineType: '泡'` が残っていてもスキーマ検証は正常に通る。

#### (2) `梅酒・果実酒` (`FruitLiqueurAttributes` / 3 項目)
梅酒と果実リキュール（ゆず酒・もも酒・カシス等）のどちらにも自然に当てはまり、ラベルから確認しやすい最小限の 3 項目とする。

| 属性キー | 型 | 表示ラベル | 記入例・用途 |
| :--- | :--- | :--- | :--- |
| `fruit` | `string \| undefined` | `主な果実` | `"紀州南高梅"`, `"柚子"`, `"白桃"`, `"カシス"` |
| `baseLiquor` | `string \| undefined` | `ベース酒` | `"日本酒"`, `"本格焼酎"`, `"ブランデー"`, `"醸造アルコール"` |
| `producer` | `string \| undefined` | `生産者・蔵元` | `"平和酒造"`, `"チョーヤ梅酒"`, `"梅乃宿酒造"`（酒蔵だけでなく洋酒・リキュールメーカーも包含するため `producer` とする） |

#### (3) `その他` (`OtherAttributes`)
変更なし（`{ [key: string]: never }` / ラベル `{}`）。

### 2.2 解説の記述軸（`CATEGORY_DESCRIPTION_AXES`）

説明修正フロー（`buildExplanationCorrectionPrompt`）で使用される `src/domain/geminiPrompt.ts` の `CATEGORY_DESCRIPTION_AXES` に新 2 種を追加し、既存 2 種（`ワイン`・`その他`）の文言ドリフトも同時に解消する。

| 種類 | 変更区分 | ② 味わい (`tasteAxis`) | ③ 背景 (`backgroundAxis`) | ④ 飲み方 (`servingAxis`) |
| :--- | :--- | :--- | :--- | :--- |
| **`スパークリングワイン`** | **新規** | 泡のきめ細かさや持続性、果実味・酸味・甘辛度（ドサージュ）、熟成由来の香り（ブリオッシュ・トースト等）と余韻 | 生産者（メゾン／ワイナリー）、産地（シャンパーニュ・カヴァ・プロセッコ等のAOC/DOC）と製法（瓶内二次発酵・シャルマ方式等）・熟成期間・ヴィンテージ／NVの特徴 | 適温（6〜10℃等）、グラスの形状（フルート／白ワイングラス等）、相性の良い料理や乾杯・食中酒としての楽しみ方 |
| **`梅酒・果実酒`** | **新規** | 果実由来の香りと甘み・酸味のバランス、ベース酒（日本酒・焼酎・ブランデー等）のコクやアルコール感、口当たり（とろみ・果肉感・すっきり感）と余韻 | 生産者・蔵元の所在地や背景、使用果実の品種・産地、ベース酒や漬け込み・熟成などの製法の特徴 | ロック／ソーダ割り／ストレート／お湯割り／水割り等の定番の飲み方、温度帯や合う料理・デザート |
| **`ワイン`** | 文言整理 | 果実味、酸味、タンニン（渋み）・ボディ（重さ）、余韻<br>（※旧「`または泡の質感`」を削除） | （変更なし）生産者（ドメーヌ／ワイナリー）、産地（AOC/GI等）と畑・ヴィンテージの特徴 | （変更なし）適温、グラスの形状や抜栓後の変化、相性の良い料理 |
| **`その他`** | 文言整理 | （変更なし）主原料・製法に由来する香り、甘み・酸味・苦味・アルコール感のバランス | 生産者・産地、そのお酒の分類（ラム・テキーラ・紹興酒・ハーブ系リキュール・ミード等）と製法<br>（※果実酒分離を反映し、テキーラ・紹興酒を明示） | （変更なし）ストレート／ロック／ソーダ割り等の定番の飲み方 |

### 2.3 バッジ色定義（`src/components/Badge.tsx`）

既存の 10 色（`indigo`, `rose`, `amber`, `teal`, `orange`, `yellow`, `purple`, `red`, `cyan`, `stone`）および `StatusBadge` の色と視認性が衝突しない Tailwind 標準パレットから以下を追加する。

| 種類 | Tailwind クラス | 選定理由 |
| :--- | :--- | :--- |
| `スパークリングワイン` | `bg-sky-50 text-sky-700 border-sky-200` | 一覧で直前に並ぶ `ワイン`（`rose`）と明確に区別でき、泡の爽快感を想起させる |
| `梅酒・果実酒` | `bg-lime-50 text-lime-700 border-lime-200` | 青梅・果実の印象に合い、既存の `teal`（ジン）・`yellow`（ビール）・`emerald`（開封済みバッジ）と区別しやすい |

※`CategoryBadge` では万一未知の種類文字列が渡された場合でもスタイル破綻しないよう、`CATEGORY_COLOR_MAP[category] ?? CATEGORY_COLOR_MAP['その他']` を参照する防御的フォールバックを持たせる。

---

## 3. 全コードベース網羅監査とドリフト防止設計

コードベース全域（`src/`・`scripts/`・`tests/`・`gas/`・`functions/`）を走査し、種類一覧・種類名・属性キー・ワイン固有の `vintageYear` 分岐・サンプル件数を参照している箇所をすべて洗い出した。

### 3.1 網羅監査マトリクス（全 16 領域）

| # | 領域 | ファイル | 現状とドリフト要因 | 設計上の対応方針 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | **種類一覧・型定義** | `src/types/sake.ts` | `SAKE_CATEGORIES` が 10 種。`WineAttributes.wineType` コメントに「泡」、`BottleRecordBase.category` コメントに「固定10種」。 | 12 種・確定順へ更新。`SparklingWineAttributes` / `FruitLiqueurAttributes` 追加、`CategoryAttributesMap` 登録、コメント更新。 |
| 2 | **順序・属性ラベル・共通ヘルパー** | `src/domain/categories.ts` | `CATEGORY_ORDER` は自動導出済。`CATEGORY_ATTRIBUTE_LABELS` が 10 種。`category === 'ワイン'` によるヴィンテージ判定が 5 箇所に散在。 | `CATEGORY_ATTRIBUTE_LABELS` を 12 種化。**`hasVintageYearCategory(category)`**（`'ワイン' \| 'スパークリングワイン'` を判定）およびフォーム切替用の **`migrateCategoryAttributesOnChange(prevCat, nextCat, prevAttrs)`** を新設し、散在ロジックを一元化。 |
| 3 | **解説軸・登録プロンプト・Gemini 検証** | `src/domain/geminiPrompt.ts` | ① `CATEGORY_DESCRIPTION_AXES` が 10 種（ワインに「泡の質感」）。<br>② プロンプト原則 6 に「`次の10種類`」がハードコード。<br>③ プロンプトの `【categoryAttributes】` が 10 行ハードコード、ワインに「`赤/白/泡等`」。<br>④ `validateSingleGeminiItem` L459 の警告文が「`ワインの年号...`」とハードコード。 | ① `CATEGORY_DESCRIPTION_AXES` を 12 種化・既存 2 種整理。<br>② 原則 6 を `次の${SAKE_CATEGORIES.length}種類` に動的化し、スパークリングワイン・梅酒/果実酒・その他の簡潔な分類ガイドを追記。<br>③ `【categoryAttributes】` を 12 種へ更新（`SAKE_CATEGORIES` と順序一致）。<br>④ 警告文を `` `${category}の年号（ヴィンテージ）「${String(val)}」が不正だったため空欄にしました。` `` に汎用化。 |
| 4 | **説明修正プロンプト・検証** | `src/domain/explanationCorrection.ts` | `CATEGORY_DESCRIPTION_AXES[target.category]` と `CATEGORY_ATTRIBUTE_LABELS[target.category]` を動的参照。 | **コード変更不要（自動追随）**。`tests/explanationCorrection.test.ts` で新 2 種の軸・属性展開を検証。 |
| 5 | **レコード／バックアップ検証** | `src/domain/validation.ts` | `SAKE_CATEGORIES` と `CATEGORY_ATTRIBUTE_LABELS[category]` を動的参照。L64 コメントに「固定10種」。 | ロジックは自動追随。コメントのみ「固定12種」に更新。 |
| 6 | **並び順・まとめ表示（グループ化）** | `src/domain/sortAndGroup.ts` | `compareBottles` / `compareGroups` は `CATEGORY_ORDER` 参照で自動追随。**L63 (`generateGroupKey`) と L217 (`groupBottlesForDisplay`) に `category === 'ワイン'` が直書きされており、スパークリングワインのヴィンテージ年がグループ化に反映されない。** | 2 箇所とも `hasVintageYearCategory(...)` に置換。`BottleGroup.vintageYear` の JSDoc も「ワイン・スパークリングワインの年（ヴィンテージ）」へ更新。 |
| 7 | **重複銘柄検出・ボトル生成** | `src/domain/bottleUtils.ts` | **L280 (`findDuplicateBottles`) に `target.category === 'ワイン'` が直書き。** | `hasVintageYearCategory(target.category)` に置換。他関数は型で自動追随。 |
| 8 | **キーワード検索・種類フィルタ** | `src/domain/searchAndFilter.ts` | `filterBottles` は自動追随。**L26〜39 (`extractSearchableText`) の `targetAttrKeys` が 12 キーのハードコード配列であり、新 4 キー（`sparklingType`, `fruit`, `baseLiquor`, `producer`）が検索漏れになる。** | ハードコード配列を廃止し、**`Object.keys(CATEGORY_ATTRIBUTE_LABELS[bottle.category] ?? {})` から非空文字列属性を自動抽出する方式**へ変更（将来の属性追加でも検索ドリフトが起きない）。 |
| 9 | **バッジ表示** | `src/components/Badge.tsx` | `CATEGORY_COLOR_MAP: Record<SakeCategory, string>` が 10 種。 | `スパークリングワイン` (`sky`)・`梅酒・果実酒` (`lime`) を追加し、未知値への防御フォールバックも設定。 |
| 10 | **登録・編集フォーム UI** | `src/components/BottleFormModal.tsx` | `<select>` と属性入力欄は動的参照で自動追随。**ただし ① L346 の重複チェックに `category === 'ワイン'` 直書き、② L914 の種類変更時に `setAttributes({})` で全属性が消去される（泡ワイン移行時に品種・産地・年が消える）、③ L691 の送信時に許可キーでフィルタしていない。** | ① `hasVintageYearCategory(category)` へ置換。<br>② 種類変更時に `migrateCategoryAttributesOnChange(category, newCat, attributes)` を使い共通属性＋`wineType`→`sparklingType` を引き継ぎ、`userEditedFields` からも無効化した旧属性キーを整理。<br>③ 送信時 `cleanAttributes` 生成で `key in currentAttributeLabels` を検査。 |
| 11 | **ボトル詳細モーダル UI** | `src/components/BottleDetailModal.tsx` | 属性一覧は動的参照で自動追随。**L223 に `bottle.category === 'ワイン' && bottle.categoryAttributes.vintageYear` が直書き。** | `hasVintageYearCategory(bottle.category)` へ置換し、スパークリングワインでも基本スペック行に「ヴィンテージ: YYYY年」を表示。 |
| 12 | **まとめて開封 確認モーダル UI** | `src/components/BulkOpenConfirmModal.tsx` | **L145 に `bottle.category === 'ワイン' ? bottle.categoryAttributes.vintageYear : null` が直書き。** | `hasVintageYearCategory(bottle.category)` へ置換。 |
| 13 | **一括取り込み確認モーダル UI** | `src/components/GeminiBatchImportModal.tsx` | 種類バッジ・属性表示は動的参照で自動追随。**L366 の `findDuplicateBottles(allBottles, item.data)` が `categoryAttributes['vintageYear']` を渡していない。** | `hasVintageYearCategory(item.data.category)` の場合に `vintageYear` を抽出して `findDuplicateBottles` へ渡すよう修正。 |
| 14 | **その他 UI（検索バー・カード・展開シート・履歴・流用・アプリ本体）** | `SearchBar.tsx`, `ReuseBottlePickerModal.tsx`, `BottleCard.tsx`, `GroupDetailSheet.tsx`, `BottleHistoryList.tsx`, `ExplanationCorrectionModal.tsx`, `GeminiConsultSection.tsx`, `DataManagementView.tsx`, `App.tsx` | `SearchBar` / `ReuseBottlePickerModal` は `SAKE_CATEGORIES.map(...)` で自動追随（スマホ横スクロール・`md` 以上 `flex-wrap` で 12 種も破綻なし）。**ただし `App.tsx` L460 に「`受入確認用サンプルデータを読み込む（14本）`」と本数がハードコードされている。** | `App.tsx` L460 を `SAMPLE_BOTTLES.length` 参照へ変更し、サンプル本数ドリフトを解消。他コンポーネントは変更不要（自動追随）。 |
| 15 | **GAS バックエンド** | `gas/Code.gs` | **L33〜44 の `VALID_CATEGORIES` が 10 種ハードコード（L275 で拒否）。** | `VALID_CATEGORIES` に `'スパークリングワイン'`, `'梅酒・果実酒'` を `SAKE_CATEGORIES` と同一順で追加（同期ロジックは一切変更しない）。 |
| 16 | **サンプルデータ・検証スクリプト・テスト** | `src/data/sampleData.ts`, `scripts/verify-data.ts`, `tests/*.test.ts` | `verify-data.ts` L152 が全種類の存在を必須チェック。`tests/setup.test.ts` に `toHaveLength(10)`・`CATEGORY_ORDER['その他'] === 9` のハードコード。`tests/geminiBatchImport.test.ts` にスパークリングが `'ワイン'` のテストデータあり。 | `SAMPLE_BOTTLES` 末尾に 3 本追加（計 17 本）。`verify-data.ts` に **`SAKE_CATEGORIES` と `gas/Code.gs` `VALID_CATEGORIES` の完全一致検査**を追加。恒常テスト群を更新・拡充（詳細は §7）。 |

> [!NOTE]
> **確認済み・変更不要な周辺箇所**:
> - `src/storage/db.ts`: `bottles` ストアの `by_category` インデックスは文字列キーであり `DB_VERSION` の引き上げやアップグレード処理は不要。
> - `src/domain/syncMerge.ts` / `src/services/syncService.ts` / `functions/api/sync-config.ts`: 種類名に依存しないため変更不要。

### 3.2 登録プロンプト（`buildGeminiConsultationPrompt`）の詳細更新仕様

`fix/gemini-prompt-category-hint` で導入された「中立 4 部ガイド方式」を維持したまま、12 種に正確に追随させる。

1. **原則 6 の更新**:
   ```text
   6. category は特定の種類を前提にせず、必ず写真（ラベル・ボトル形状・箱）とWeb情報の裏付けから判定し、次の${SAKE_CATEGORIES.length}種類の中から最も適切なものを1つ選んでください:
      [${categoryListJson}]
      - 発泡性ワイン（シャンパーニュ・カヴァ・プロセッコ・クレマン・フランチャコルタ等）は「ワイン」ではなく「スパークリングワイン」を選んでください。
      - 梅酒や果実を使ったリキュール（ゆず酒・もも酒・カシス等）は「その他」ではなく「梅酒・果実酒」を選んでください。
      - テキーラ・ラム・紹興酒・ハーブ系リキュール・ミード等は「その他」を選んでください。
   ```
2. **`【categoryAttributes（種類別の主要属性キー）】` の更新（12 種、`SAKE_CATEGORIES` 順）**:
   ```text
   - 日本酒: brewery（蔵元）, ricePolishingRatio（精米歩合、例: "50%"）, specificName（特定名称、例: "純米大吟醸"）
   - ワイン: grapeVarieties（品種）, region（産地）, wineType（赤/白/ロゼ/オレンジ等）, vintageYear（年、西暦数値またはnull）
   - スパークリングワイン: grapeVarieties（品種）, region（産地）, sparklingType（タイプ・製法、例: "白・ブリュット（瓶内二次発酵）"）, vintageYear（年、西暦数値またはnull。NVはnull）
   - ウイスキー: distillery（蒸留所）, ageStatement（熟成年数、例: "12年"）
   - ジン: distillery（蒸留所）, botanicals（主なボタニカル）
   - 焼酎: ingredients（原材料）, brewery（蔵元）
   - ビール: beerStyle（スタイル）, brewery（醸造所）
   - ブランデー: region（産地）, grade（等級、例: "XO"）
   - シェリー: sherryType（タイプ、例: "Fino"）, bodega（ボデガ）
   - ウォッカ: ingredients（原料）, region（産地）
   - 梅酒・果実酒: fruit（主な果実、例: "南高梅"）, baseLiquor（ベース酒、例: "日本酒"）, producer（生産者・蔵元）
   - その他: 空オブジェクト {}
   ```
3. **見本 JSON（AI-2 不変条件）の維持**:
   - コードブロック内の見本 JSON は引き続きコメントなしの純粋 JSON とし、`parseAndValidateGeminiJson` をエラー 0・警告 0 で通ることを維持する。
4. **ドリフト防止の機械保証**:
   - 恒常テスト（`tests/geminiImport.test.ts`）で、`SAKE_CATEGORIES` の全 12 種名および `CATEGORY_ATTRIBUTE_LABELS` に定義された全属性キーが `buildGeminiConsultationPrompt()` の出力文字列に含まれていることを自動検証する。

### 3.3 共通ヘルパー設計（`src/domain/categories.ts`）

```ts
/** ヴィンテージ年（vintageYear）をまとめ表示・重複判定・基本スペック表示に使う種類か判定する */
export function hasVintageYearCategory(
  category: SakeCategory
): category is 'ワイン' | 'スパークリングワイン' {
  return category === 'ワイン' || category === 'スパークリングワイン';
}

/**
 * 編集画面などで種類を変更した際、変更後の種類でも有効な属性を引き継ぎ、
 * 無効になる旧属性キーを除去する純粋関数。
 * ワイン → スパークリングワイン変更時は、wineType が非空かつ sparklingType が未設定なら
 * sparklingType へ初期値として引き継ぐ（既存泡ワインの手動移行を省力化）。
 */
export function migrateCategoryAttributesOnChange(
  prevCategory: SakeCategory,
  nextCategory: SakeCategory,
  prevAttributes: Record<string, string | number>
): Record<string, string | number>
```

- `BottleFormModal.tsx` の種類 `<select>` 変更時:
  1. `nextAttrs = migrateCategoryAttributesOnChange(category, newCat, attributes)` を適用する。
  2. `userEditedFields` から、変更後の種類に存在しない `categoryAttributes.<key>` エントリを除去する（`categoryAttributes.` 以外の保護キーは維持し、`category` を保護対象に追加）。
  3. フォーム送信時の `cleanAttributes` 構築でも `key in currentAttributeLabels` を満たすキーのみを出力する。

### 3.4 サンプルデータ追加設計（`src/data/sampleData.ts`）

既存 14 本の ID・順序・状態構成（`finished` 1 本・`disposed` 1 本・先頭ボトルのインデックス）を一切壊さないよう、**`SAMPLE_BOTTLES` 配列の末尾に `status: 'unopened'` の 3 本を追加（計 17 本）** する。

| # | 固定 UUID | 種類 | 銘柄名 | 主な検証目的 |
| :-: | :--- | :--- | :--- | :--- |
| 15 | `00000000-0013-4000-8000-000000000001` | `スパークリングワイン` | `シャンパーニュ・ミレジメ・ブリュット` (2018年・750ml) | 新設種類の表示・検索・4部解説/出典・ヴィンテージ分離（1/2） |
| 16 | `00000000-0013-4000-8000-000000000002` | `スパークリングワイン` | `シャンパーニュ・ミレジメ・ブリュット` (2019年・750ml) | スパークリングワインの年違いが別グループになることの実機・テスト検証（2/2） |
| 17 | `00000000-0014-4000-8000-000000000001` | `梅酒・果実酒` | `紀州南高梅 熟成梅酒` (720ml) | 新設種類の属性（`fruit` / `baseLiquor` / `producer`）・検索・4部解説/出典の検証 |

- `SAMPLE_BOTTLES` の ID 集合は `src/domain/syncMerge.ts` の `hasSampleDataRecords` が自動参照するため、サンプルデータ混入防止ガードも自動で 17 本すべてに追随する。

---

## 4. 既存ボトルの移行方針

対象となる実コレクションの既存ボトルは、ワインの泡（複数本）および「その他」内の梅酒・果実リキュール（一定数）であり、手作業での段階的な移行が現実的な規模である。

### 4.1 移行方式の比較検討

| 方式 | 概要 | メリット | デメリット・リスク | 判定 |
| :--- | :--- | :--- | :--- | :---: |
| **案 1: 起動時自動マイグレーション** | IndexedDB 読み込み時に `wineType` に「泡／スパークリング」を含むワインを自動変換 | 泡ワインのみ操作不要 | ① LWW 同期との衝突リスク（2 端末が別タイミングで自動変換すると意図しない上書きが起きやすい）。<br>② `wineType` の表記ゆれ・未入力・微発泡ワイン等の誤判定／取りこぼし。<br>③ **「その他」は `categoryAttributes: {}` で属性が空のため自動判定が構造上不可能**。<br>④ 1 回きりの移行コードが `db.ts` に永続負債として残る。 | **不採用** |
| **案 2: データ管理画面に一時的な一括移行ツールを追加** | 候補抽出（`wineType`＋銘柄名キーワード）とチェックボックス確認 UI を新設し一括更新 | 画面上で一括実行できる | 1 回限りの一定数の移行のために専用ドメイン＋確認 UI＋テストを開発し、移行後に負債化（または削除 PR が必要）。梅酒・果実酒は結局 `fruit` / `baseLiquor` / `producer` を後から 1 本ずつ補完することになる。 | 不採用（将来 100 本超の改定があれば再検討） |
| **案 3: 編集画面による手動移行 ＋ 種類切替時の属性自動引き継ぎ支援** | 自動変換は入れず、ユーザーが種類フィルタ（`ワイン` / `その他`）で絞り込んで編集画面から種類を切り替えて保存する。`migrateCategoryAttributesOnChange` により、**ワイン → スパークリングワイン切替時に品種・産地・ヴィンテージ年・タイプを消さず自動引き継ぎする**。 | ① **誤変換ゼロ・100% ユーザー確認済み**。<br>② 通常編集と同一経路（`updatedAt` 更新→通常同期）のため LWW 同期と完全整合し、DB スキーマ変更・一回限りの負債コードが不要。<br>③ 旧種類のままでも完全合法（エラーにならない）ため、数回に分けて段階的に移行できる。<br>④ 泡ワインは「編集 → 種類をスパークリングワインに変更 → 更新を保存」の最小手数で品種・産地・年・タイプを保持したまま完了でき、梅酒・果実酒も必要に応じて属性を同時に整えられる。 | 対象ボトルを 1 本ずつ編集して保存する手間がかかる（一定数であるため段階的な対応も可能）。 | **採用** |
| **案 4: バックアップ JSON をローカル加工して復元** | バックアップ書き出し→JSON 置換→復元 | 一括変換できる | `importBackupData` は全レコードの `updatedAt` 昇格と全写真の `driveFileId: null` リセット（全写真再同期）を伴うため、既存ボトルの種類変更の用途には過剰でリスクが高い。 | **不採用** |

### 4.2 採用する移行運用手順（リリース後の実運用）

1. **事前準備**:
   - PR 1 マージ後、GAS を `clasp` で先行再デプロイし（[step4-operations.md](../step4-operations.md) §6.4）、`ping` 疎通確認する。
   - PR 2 マージ後、Cloudflare Pages へ自動公開されるのを確認し、利用する **すべての端末（PC・スマホ PWA）で再読み込み（新版 12 種へ更新）** する。
   - 念のためメイン端末で「バックアップを書き出す（JSON）」を取得しておく。
2. **泡ワイン（複数本）の移行**:
   - 一覧（および飲んだ記録／手放した酒）で種類フィルタ **`ワイン`** を選択（検索欄に `泡` や `スパークリング` を入れるとさらに絞り込みやすい）。
   - 対象ボトルを開き「編集」→ 種類を **`スパークリングワイン`** に変更。
   - 品種（`grapeVarieties`）・産地（`region`）・ヴィンテージ年（`vintageYear`）・タイプ（`wineType` → `sparklingType`）が自動で引き継がれていることを確認（必要なら `sparklingType` を整える）→「更新を保存」。
3. **梅酒・果実酒（一定数）の移行**:
   - 種類フィルタ **`その他`** を選択。
   - 梅酒・果実リキュールの対象ボトルを開き「編集」→ 種類を **`梅酒・果実酒`** に変更 → 必要に応じて `主な果実`・`ベース酒`・`生産者・蔵元` を入力（空欄のままでも保存可）→「更新を保存」。
4. **同期反映**:
   - 移行作業を行った端末で「今すぐ同期」を実行し、他端末でも「今すぐ同期」を実行して反映を確認する（途中段階での同期も安全に行える）。

---

## 5. 同期・取り込み側の種類バリデーション設計（未知の種類値の扱いを含む）

種類（`category`）を検証・通過する全 5 経路について、新 2 種および未知の種類値を受けたときの挙動を定義する。

### 5.1 全 5 経路の振る舞い一覧

| 経路 | 実装箇所 | バリデーション方式 | 新 2 種への挙動 | 未知の種類値を受けたときの扱い |
| :--- | :--- | :--- | :--- | :--- |
| **① Gemini 単一／配列取り込み** | `src/domain/geminiPrompt.ts` (`validateSingleGeminiItem`) | `isSakeCategory()` で厳格検証 | 12 種を受理 | **厳格拒否（fail-closed）**。エラーに許可 12 種一覧を表示し取り込まない（配列時は当該要素のみ登録不可、他の有効要素は継続可）。`'シャンパン'` や `'梅酒'` を暗黙変換しない。 |
| **② バックアップ書き出し・復元** | `src/domain/validation.ts` (`validateBottleRecord` / `validateBackupData`) | `SAKE_CATEGORIES.includes()` ＋ `CATEGORY_ATTRIBUTE_LABELS[category]` で厳格検証 | 12 種＋新属性を受理。旧 10 種バックアップも 100% 受理（上位互換） | **アトミックに全体拒否（fail-closed）**。既存端末データを一切変更せず、未知の種類名と許可リストをエラー表示する。 |
| **③ 同期マージ（純粋関数）** | `src/domain/syncMerge.ts` | 種類バリデーションなし（変更なし） | そのまま LWW マージ | 文字列のまま透過（データ欠損させない）。 |
| **④ 同期クライアントサービス** | `src/services/syncService.ts` | ボトルの種類バリデーションなし（変更なし） | そのまま送受信 | サーバー返却レコードを透過的に IndexedDB へ反映。 |
| **⑤ 同期バックエンド（GAS）** | `gas/Code.gs` (`validateBottlePayload`) | `VALID_CATEGORIES.indexOf(b.category) === -1` で厳格検証 | **`VALID_CATEGORIES` を 12 種へ更新することで受理**（同期ロジック不変） | **`INVALID_PAYLOAD` で同期リクエスト全体を拒否（fail-closed）** し、スプレッドシート・Drive を一切書き換えない。 |

### 5.2 未知の種類値を「暗黙に `'その他'` へ変換しない」理由
- もし旧版クライアントや GAS が未知の種類値を `'その他'` へ暗黙変換して保存・同期すると、LWW 同期によって**他端末やサーバー上の正しい種類および種類別属性が恒久的に破壊・上書き**される恐れがある。
- したがって、書き込み・取り込み・同期境界（Gemini 取り込み・バックアップ検証・GAS `validateBottlePayload`）では **一貫して fail-closed（厳格拒否・非破壊）** を維持する。
- 一方で、表示専用コンポーネント（`Badge.tsx` や `CATEGORY_ATTRIBUTE_LABELS[cat] ?? {}`、`CATEGORY_ORDER[cat] ?? 999`）では万一未知値が IndexedDB に存在しても画面がクラッシュしないフォールバックを維持する。

### 5.3 バージョン混在・デプロイ順序における挙動と安全手順

| 組み合わせ | 起きる挙動 | 対策 |
| :--- | :--- | :--- |
| **新版フロント (12種) → 旧版 GAS (10種)** | 新 2 種を含むボトルの同期が `INVALID_PAYLOAD` で失敗（シート非破壊）。 | **PR 1 で GAS を先行更新・再デプロイ**してから PR 2 をマージする（GAS 12 種版は旧 10 種フロントと完全互換）。 |
| **旧版フロント (10種・PWA キャッシュ残存) ← 新版 GAS (12種データあり)** | 同期自体は完了するが、旧版クライアント上で新 2 種ボトルのバックアップ書き出しが `validateBottleRecord` 失敗したり、説明修正モーダルで軸未定義エラーになり得る。 | PR 2 公開後、**全端末で PWA を再読み込み（SW 更新）して新版へ揃えてから**既存ボトル移行を開始する。万一旧端末で現象が出ても、アプリを再読み込みすれば即解消する（データ損失なし）。 |
| **新版フロント (12種) ← 旧版バックアップ (10種)** | 10 種は 12 種の真部分集合かつ `wineType` も維持されているため、**100% 正常に復元可能**。 | 追加対策不要。 |
| **旧版フロント (10種) ← 新版バックアップ (12種含む)** | `validateBackupData` が「未知の種類です」で安全に拒否（端末データ保護）。 | アプリを新版に更新してから再復元する。 |

### 5.4 `gas/Code.gs` と `SAKE_CATEGORIES` のドリフト防止の仕組み
`gas/Code.gs` は Google Apps Script 単体ファイルのため TypeScript から直接 import できない。そこで、今回の改定で以下の **二重の機械検査** を導入し、将来さらに種類を改定する際も二度とドリフトしないようにする：
1. **`scripts/verify-data.ts`**: `gas/Code.gs` から `VALID_CATEGORIES` 配列を抽出し、`src/types/sake.ts` の `SAKE_CATEGORIES` と要素・順序が完全一致していることを検証する（不一致時は `npm run verify` が exit 1）。
2. **`tests/gasBackend.test.ts`**: `SAKE_CATEGORIES` 全 12 種のボトルが `sync_metadata` を通過し、未定義の種類（例: `'テキーラ'`, `'存在しない酒類'`）が `INVALID_PAYLOAD` で拒否されることを恒常テストで検証する。

---

## 6. 対象ファイル一覧と各箇所の変更内容

### 6.1 変更対象ファイル一覧

| PR | ファイル | 種別 | 変更内容 |
| :-: | :--- | :--- | :--- |
| **PR 1** | `docs/category-revision-design.md` | 新規 | 本設計書 |
| **PR 1** | `README.md` | 変更 | ドキュメント一覧へ本設計書のリンクを追記 |
| **PR 1** | `gas/Code.gs` | 変更 | `VALID_CATEGORIES`（L33〜44）に `'スパークリングワイン'`（ワインの直後）と `'梅酒・果実酒'`（ウォッカの後）を追加。同期ロジックは一切変更しない |
| **PR 1** | `tests/gasBackend.test.ts` | 変更 | 新 2 種（`'スパークリングワイン'`, `'梅酒・果実酒'`）を含むボトルが `sync_metadata` で正常同期でき、未定義の種類（`'テキーラ'`, `'存在しない酒類'`）は引き続き `INVALID_PAYLOAD` で拒否されるテストを追加 |
| **PR 2** | `src/types/sake.ts` | 変更 | `SAKE_CATEGORIES` を確定 12 種・確定順へ更新。`SparklingWineAttributes` / `FruitLiqueurAttributes` を追加し `CategoryAttributesMap` へ登録。`WineAttributes.wineType` および `BottleRecordBase.category` のコメント更新 |
| **PR 2** | `src/domain/categories.ts` | 変更 | `CATEGORY_ATTRIBUTE_LABELS` に `'スパークリングワイン'`・`'梅酒・果実酒'` を追加。`hasVintageYearCategory` および `migrateCategoryAttributesOnChange` を追加 |
| **PR 2** | `src/domain/geminiPrompt.ts` | 変更 | `CATEGORY_DESCRIPTION_AXES` に新 2 種追加・`ワイン` と `その他` の文言整理。`buildGeminiConsultationPrompt` の件数を `${SAKE_CATEGORIES.length}種類` へ動的化、分類ガイド追記、`【categoryAttributes】` を 12 種へ更新。`validateSingleGeminiItem` の `vintageYear` 警告文を `${category}` ベースに汎用化 |
| **PR 2** | `src/domain/validation.ts` | 変更 | L64 コメントを「固定12種」へ更新（ロジック自体は `SAKE_CATEGORIES` / `CATEGORY_ATTRIBUTE_LABELS` 動的参照のため変更不要） |
| **PR 2** | `src/domain/sortAndGroup.ts` | 変更 | `generateGroupKey`（L63）および `groupBottlesForDisplay`（L217）の `category === 'ワイン'` を `hasVintageYearCategory(...)` に置換。JSDoc コメント更新 |
| **PR 2** | `src/domain/bottleUtils.ts` | 変更 | `findDuplicateBottles`（L280）の `target.category === 'ワイン'` を `hasVintageYearCategory(target.category)` に置換 |
| **PR 2** | `src/domain/searchAndFilter.ts` | 変更 | `extractSearchableText` のハードコード `targetAttrKeys` を廃止し、`CATEGORY_ATTRIBUTE_LABELS[bottle.category]` のキーから非空文字列属性を動的抽出する方式へ変更 |
| **PR 2** | `src/components/Badge.tsx` | 変更 | `CATEGORY_COLOR_MAP` に `'スパークリングワイン'`（`sky`）・`'梅酒・果実酒'`（`lime`）を追加。未定義値フォールバック（`?? CATEGORY_COLOR_MAP['その他']`）を適用 |
| **PR 2** | `src/components/BottleFormModal.tsx` | 変更 | ① L346 の重複判定 `category === 'ワイン'` を `hasVintageYearCategory(category)` に置換。<br>② L911〜916 の種類変更時に `migrateCategoryAttributesOnChange(category, newCat, attributes)` を呼び、無効化した旧属性の `userEditedFields` エントリも整理。<br>③ L691 の送信時 `cleanAttributes` 構築で `key in currentAttributeLabels` チェックを追加 |
| **PR 2** | `src/components/BottleDetailModal.tsx` | 変更 | L223 の `bottle.category === 'ワイン' && ...` を `hasVintageYearCategory(bottle.category)` へ置換 |
| **PR 2** | `src/components/BulkOpenConfirmModal.tsx` | 変更 | L145 の `bottle.category === 'ワイン' ? ...` を `hasVintageYearCategory(bottle.category)` へ置換 |
| **PR 2** | `src/components/GeminiBatchImportModal.tsx` | 変更 | L366 の `findDuplicateBottles` 呼び出しで、`hasVintageYearCategory(item.data.category)` の場合に `categoryAttributes['vintageYear']` を `vintageYear` として渡すよう修正 |
| **PR 2** | `src/App.tsx` | 変更 | L460 のサンプル読込ボタン文言「`（14本）`」を `SAMPLE_BOTTLES.length` 参照へ変更 |
| **PR 2** | `src/data/sampleData.ts` | 変更 | `SAMPLE_BOTTLES` 末尾に 3 本追加（スパークリングワイン 2018年・2019年の 2 本、梅酒・果実酒 1 本、いずれも `status: 'unopened'`、計 17 本） |
| **PR 2** | `scripts/verify-data.ts` | 変更 | コメント「固定10種類」を「固定12種類」へ更新。さらに `gas/Code.gs` の `VALID_CATEGORIES` と `SAKE_CATEGORIES` の完全一致検証を追加 |
| **PR 2** | `tests/setup.test.ts` | 変更 | 12 種数・`CATEGORY_ORDER`（`スパークリングワイン: 2`, `梅酒・果実酒: 10`, `その他: 11`）・`hasVintageYearCategory`・`migrateCategoryAttributesOnChange` のテスト更新・追加 |
| **PR 2** | `tests/sortAndGroup.test.ts` | 変更 | 種類順（`ワイン` → `スパークリングワイン` → `ウイスキー`、`ウォッカ` → `梅酒・果実酒` → `その他`）およびスパークリングワインのヴィンテージ年違い／NV 分離グループ化テストを追加 |
| **PR 2** | `tests/searchAndFilter.test.ts` | 変更 | 新 2 種の種類フィルタおよび新属性（`sparklingType`, `fruit`, `baseLiquor`, `producer`）の検索ヒットテストを追加 |
| **PR 2** | `tests/geminiImport.test.ts` | 変更 | 12 種の解説軸網羅・プロンプト 12 種＋全 `CATEGORY_ATTRIBUTE_LABELS` キー網羅検査・分類ガイド確認・新 2 種の JSON 取り込み検証・スパークリングワイン `vintageYear` 検証＆重複検出テストを追加 |
| **PR 2** | `tests/geminiBatchImport.test.ts` | 変更 | 新 2 種混在の配列取り込みテスト追加（既存テスト内の `'スパークリング A'` 等は整合を確認のうえ必要に応じて明確化） |
| **PR 2** | `tests/explanationCorrection.test.ts` | 変更 | `スパークリングワイン`・`梅酒・果実酒` の説明修正プロンプトで新記述軸と新属性ラベルが展開されるテストを追加 |
| **PR 2** | `tests/validation.test.ts` | 変更 | 新 2 種および新属性の `validateBottleRecord` 受理、新 2 種に対する不正属性キー（例: スパークリングワインに `wineType`、梅酒・果実酒に `brewery`）の拒否、および旧 10 種バックアップの互換復元テストを追加 |
| **PR 2** | `tests/gasBackend.test.ts` | 変更 | `SAKE_CATEGORIES` 全 12 種をループで `sync_metadata` へ送信してすべて受理される恒常テストを追加 |

### 6.2 変更禁止ファイル（不変条件の担保対象）
- `src/domain/syncMerge.ts`
- `src/services/syncService.ts`, `src/storage/syncService.ts`
- `src/storage/db.ts`, `src/storage/useCollection.ts`
- `src/domain/explanationCorrection.ts`（※動的参照で自動追随）
- `functions/api/sync-config.ts`
- `gas/appsscript.json`
- `src/components/SearchBar.tsx`, `src/components/ReuseBottlePickerModal.tsx`, `src/components/BottleCard.tsx`, `src/components/GroupDetailSheet.tsx`, `src/components/BottleHistoryList.tsx`, `src/components/ExplanationCorrectionModal.tsx`, `src/components/GeminiConsultSection.tsx`, `src/components/DataManagementView.tsx`, `src/components/SyncSection.tsx`（※動的参照で自動追随するため変更不要）

---

## 7. 恒常テスト方針

`AGENTS.md` §3 に従い、UI ソース文字列テストは追加せず、ロジック・検証・整合性テストのみを拡充する。

1. **種類定義・順序・ヘルパー（`tests/setup.test.ts`）**:
   - `SAKE_CATEGORIES` が 12 種であり、確定順序（`日本酒: 0`, `ワイン: 1`, `スパークリングワイン: 2`, ..., `ウォッカ: 9`, `梅酒・果実酒: 10`, `その他: 11`）であること。
   - `isSakeCategory` が `'スパークリングワイン'`, `'梅酒・果実酒'` で `true`、`'テキーラ'`, `'紹興酒'`, `'シャンパン'` で `false` を返すこと。
   - `hasVintageYearCategory` が `'ワイン'` と `'スパークリングワイン'` のみ `true`、他 10 種で `false` を返すこと。
   - `migrateCategoryAttributesOnChange`:
     - `ワイン` → `スパークリングワイン` で `grapeVarieties`, `region`, `vintageYear` が保持され、`wineType` が `sparklingType` へ引き継がれ、`wineType` キー自体は出力から除外されること。
     - `ワイン` → `スパークリングワイン` で `wineType` が空文字なら `sparklingType` を生成しないこと。
     - `その他` → `梅酒・果実酒` で空オブジェクトが返ること。
     - `日本酒` → `焼酎` で共通キー `brewery` が保持され、焼酎に存在しない `ricePolishingRatio`・`specificName` が除去されること。
     - `日本酒` → `その他` で全キーが除去されること。
2. **グループ化・並び順・重複検出（`tests/sortAndGroup.test.ts`, `tests/geminiImport.test.ts`）**:
   - `generateGroupKey` / `groupBottlesForDisplay`: スパークリングワインの 2018 年と 2019 年（および NV `null`）が別グループに分かれ、`BottleGroup.vintageYear` が正しく設定されること。
   - `compareBottles` / `compareGroups`: `ワイン` < `スパークリングワイン` < `ウイスキー` および `ウォッカ` < `梅酒・果実酒` < `その他` の順になること。
   - `findDuplicateBottles`: スパークリングワインの同名同容量でもヴィンテージ違いは `exactMatches` に含まれず、同ヴィンテージは `exactMatches` に含まれること。
3. **検索・フィルタ（`tests/searchAndFilter.test.ts`）**:
   - `filterBottles` で `'スパークリングワイン'`, `'梅酒・果実酒'` の絞り込みが機能すること。
   - `extractSearchableText` / `matchesQuery` で `sparklingType`, `fruit`, `baseLiquor`, `producer` の各属性値が検索ヒットすること。
4. **登録プロンプト・Gemini 取り込み・説明修正（`tests/geminiImport.test.ts`, `tests/geminiBatchImport.test.ts`, `tests/explanationCorrection.test.ts`）**:
   - **ドリフト防止契約テスト**:
     - `SAKE_CATEGORIES` 全 12 種に `CATEGORY_ATTRIBUTE_LABELS`・`CATEGORY_DESCRIPTION_AXES` が定義されていること。
     - `buildGeminiConsultationPrompt()` に全 12 種名、`${SAKE_CATEGORIES.length}種類`、分類ガイド、および `CATEGORY_ATTRIBUTE_LABELS` に定義された全属性キーが含まれていること。
     - 見本 JSON が引き続き `parseAndValidateGeminiJson` をエラー 0・警告 0 で通ること（AI-2）。
   - `parseAndValidateGeminiJson`: `スパークリングワイン`（`vintageYear: 2018`, `vintageYear: null`, 不正年号時の警告）および `梅酒・果実酒`（`fruit`, `baseLiquor`, `producer`）の正常取り込みと未定義キー警告。`'テキーラ'`, `'紹興酒'`, `'シャンパン'` がエラーで弾かれること。
   - `buildExplanationCorrectionPrompt`: `スパークリングワイン`・`梅酒・果実酒` で新記述軸と新属性ラベルがプロンプトへ反映されること。
5. **レコード検証・互換性・GAS 一致（`tests/validation.test.ts`, `tests/gasBackend.test.ts`, `scripts/verify-data.ts`）**:
   - `validateBottleRecord`: 新 2 種・新属性の受理、ワインの旧データ（`wineType: '泡'`）の継続受理、許可外キー（スパークリングワインに `wineType`、梅酒・果実酒に `brewery` 等）の拒否。
   - `gas/Code.gs`: `SAKE_CATEGORIES` 全 12 種が `sync_metadata` で受理され、未知種類が `INVALID_PAYLOAD` で拒否されること。
   - `scripts/verify-data.ts`: `SAMPLE_BOTTLES` に全 12 種が存在すること、および `gas/Code.gs` の `VALID_CATEGORIES` が `SAKE_CATEGORIES` と順序含め完全一致すること。

---

## 8. PR 分割案と PR ごとの設計条件チェックリスト

本番環境（Cloudflare Pages 自動公開 ＋ GAS 手動 `clasp` 再デプロイ）での安全なロールアウト順序を保証するため、**全 2 PR 構成**とする。

| PR | ブランチ名 | 概要 | デプロイ・実行順序 |
| :-: | :--- | :--- | :--- |
| **PR 1** | `feat/category-revision-gas` | 設計書配置・`README.md` 追記・`gas/Code.gs` の `VALID_CATEGORIES` 12 種先行追加・GAS 恒常テスト追加 | **先にマージ** → マージ直後に `clasp` で本番 GAS を再デプロイ（既存 10 種フロントエンドと 100% 互換） |
| **PR 2** | `feat/category-revision-app` | アプリ本体全域の 12 種追随（型・ドメイン・解説軸・プロンプト・UI・サンプルデータ・`verify-data.ts` GAS 一致検査・全恒常テスト） | **GAS 再デプロイ確認後にマージ** → Cloudflare Pages 自動公開 → 全端末リロード後に既存の対象ボトルを手動移行 |

#### 2 PR 分割の理由
1. **本番同期エラー時間帯をゼロにするため**: PR 1 で GAS の許可種類リストを先行デプロイすることで、PR 2 が Cloudflare Pages へ自動公開された瞬間から新 2 種の同期が 100% 成功する。
2. **型・検証の一体性を保つため**: PR 2 側（`src/types/sake.ts` → `categories.ts` → `geminiPrompt.ts` → `Badge.tsx` → `sampleData.ts` → `verify-data.ts` → 各テスト）は `Record<SakeCategory, ...>` と全種類必須チェックで密結合しており、1 PR で一括追随させることで中間ドリフトを防ぎつつ `npm run verify` の exit 0 を担保できる。

---

### PR 1 本文用「設計条件チェックリスト」（`feat/category-revision-gas`）

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「設計条件・対応箇所・検証方法」を記入して PR 本文に含めること。

- [ ] **設計書配置と README 更新**: `docs/category-revision-design.md` が配置され、`README.md` のドキュメント一覧へリンクが追記されていること
- [ ] **GAS 許可種類リストの 12 種追随**: `gas/Code.gs` の `VALID_CATEGORIES` が確定 12 種・確定順（`日本酒`, `ワイン`, `スパークリングワイン`, `ウイスキー`, `ジン`, `焼酎`, `ビール`, `ブランデー`, `シェリー`, `ウォッカ`, `梅酒・果実酒`, `その他`）へ更新されていること
- [ ] **同期ロジックおよびクライアントコードの不変**: `gas/Code.gs` の認証・LWW マージ・シート読み書き・Drive 処理・各種ガードロジックに変更がなく、`src/`・`scripts/`・`functions/`・`gas/appsscript.json` にも一切変更がないこと
- [ ] **GAS 恒常テストの追加**: `tests/gasBackend.test.ts` で `'スパークリングワイン'`・`'梅酒・果実酒'` を含むボトルが `sync_metadata` で正常受理され、未知の種類（`'テキーラ'`, `'存在しない酒類'` 等）は引き続き `INVALID_PAYLOAD` で拒否されることが検証されていること
- [ ] **標準検証の通過と品質ルール遵守**: `npm run verify`（`verify:data` / `verify:types` / `verify:lint` / `verify:test` / `verify:build`）が exit 0 であり、抑制コメント・秘匿情報・実データが含まれないこと

---

### PR 2 本文用「設計条件チェックリスト」（`feat/category-revision-app`）

> `AGENTS.md` §4 に従い、実装（Flash）は下記のチェックリスト項目を変更せず、各項目に「設計条件・対応箇所・検証方法」を記入して PR 本文に含めること。

- [ ] **12 種定義と属性型・ラベルの追加**: `src/types/sake.ts`（`SAKE_CATEGORIES`, `SparklingWineAttributes`, `FruitLiqueurAttributes`, `CategoryAttributesMap`）および `src/domain/categories.ts`（`CATEGORY_ATTRIBUTE_LABELS`）が設計書 §1・§2.1 のとおり 12 種・確定順で定義され、`BottleRecordBase` のフィールド構造および既存 `WineAttributes.wineType` が維持されていること
- [ ] **解説記述軸の 12 種化と既存文言整理**: `src/domain/geminiPrompt.ts` の `CATEGORY_DESCRIPTION_AXES` に `スパークリングワイン`・`梅酒・果実酒` の 3 軸が追加され、`ワイン`（泡の質感の削除）および `その他`（テキーラ・紹興酒等の明示）の文言ドリフトが解消されていること
- [ ] **登録プロンプトの 12 種追随と AI-2 維持**: `buildGeminiConsultationPrompt` の種類件数が `${SAKE_CATEGORIES.length}種類` で動的化され、12 種リスト・分類ガイド・12 種分の `categoryAttributes` 案内が含まれ、中立 4 部ガイド方針および見本 JSON の純粋性（警告 0 通過）が維持されていること。`validateSingleGeminiItem` の `vintageYear` 警告文が汎用化されていること
- [ ] **ヴィンテージ判定の一元化とドリフト解消**: `src/domain/categories.ts` に `hasVintageYearCategory` が新設され、`src/domain/sortAndGroup.ts`（`generateGroupKey` / `groupBottlesForDisplay`）・`src/domain/bottleUtils.ts`（`findDuplicateBottles`）・`src/components/BottleFormModal.tsx`・`src/components/BottleDetailModal.tsx`・`src/components/BulkOpenConfirmModal.tsx`・`src/components/GeminiBatchImportModal.tsx` のすべてで `ワイン` と `スパークリングワイン` の両方がヴィンテージ対応として統一されていること
- [ ] **検索・フィルタ・バッジ・種類変更時属性引き継ぎの追随**: `src/domain/searchAndFilter.ts`（`extractSearchableText`）が `CATEGORY_ATTRIBUTE_LABELS` 準拠で新属性を漏れなく検索でき、`src/components/Badge.tsx` に新 2 種の色と未知値フォールバックが設定され、`src/components/BottleFormModal.tsx` の種類切替時に `migrateCategoryAttributesOnChange` で共通属性および `wineType` → `sparklingType` が引き継がれ、無効な旧属性と `userEditedFields` キーが除去されること
- [ ] **サンプルデータ・本数表示・データ検証の整合**: `src/data/sampleData.ts` 末尾に新 2 種 3 本（計 17 本、既存 14 本非破壊）が追加され、`src/App.tsx` のサンプル本数表示が `SAMPLE_BOTTLES.length` 参照になっており、`scripts/verify-data.ts` で 12 種網羅および `gas/Code.gs` `VALID_CATEGORIES` と `SAKE_CATEGORIES` の完全一致が機械検証されていること
- [ ] **同期・DB・説明修正ドメインの不変**: `src/domain/syncMerge.ts`, `src/services/syncService.ts`, `src/storage/syncService.ts`, `src/storage/db.ts`, `src/storage/useCollection.ts`, `src/domain/explanationCorrection.ts`, `functions/api/sync-config.ts`, `gas/Code.gs` に変更がないこと
- [ ] **恒常テスト網羅と標準検証**: 設計書 §7 の全テストケースが追加・更新され（UI ソース文字列テストは追加しない）、`npm run verify`（`verify:data` / `verify:types` / `verify:lint` / `verify:test` / `verify:build`）が exit 0 であり、抑制コメントや安易な `any` が含まれないこと

---

## 9. 受け入れ確認手順（サンプルデータ使用）

実データは使用せず、サンプルデータ（17 本）を読み込んだ状態でスマホ幅（390px）および PC 幅（1280px）の両方で確認する（`AGENTS.md` §6）。

1. **一覧・フィルタ・並び順・まとめ表示**:
   - 検索バーの種類フィルタチップに 12 種が確定順で表示され、スマホは横スクロール、PC は折り返しで崩れなく選択できること。
   - `スパークリングワイン` フィルタで「シャンパーニュ・ミレジメ・ブリュット」の 2018 年・2019 年が別カード（別グループ）として表示され、バッジ色（`sky`）とヴィンテージ年バッジが出ること。
   - `梅酒・果実酒` フィルタで「紀州南高梅 熟成梅酒」が表示され、バッジ色（`lime`）が出ること。
   - 検索欄に `ブリュット` / `紀州南高梅` / `紀伊国酒造` と入力し、それぞれ新属性でヒットすること。
2. **詳細画面・説明修正フロー**:
   - スパークリングワイン詳細で基本スペック横に「ヴィンテージ: 2018年」、属性欄に「品種／産地／タイプ・製法／年（ヴィンテージ）」が表示されること。
   - スパークリングワインおよび梅酒・果実酒の詳細画面から「説明を修正する」を開き、生成されたプロンプトにそれぞれの新記述軸と属性ラベルが入っていること。
3. **登録・編集・移行アシスト**:
   - 新規登録モーダルで「相談プロンプトをコピー」し、12 種リスト・分類ガイド・12 種分の `categoryAttributes` が含まれていること。
   - 既存「ワイン」ボトル（例: シャトー・グラン・レゼルヴ 2018年）の編集モーダルで種類を `スパークリングワイン` に切り替えた際、品種・産地・ヴィンテージ年・タイプが消えずに引き継がれること（確認後はキャンセルして戻す）。
   - `梅酒・果実酒` を選んだ際、属性欄に「主な果実／ベース酒／生産者・蔵元」が表示されること。
4. **まとめて開封・バックアップ往復**:
   - 一覧の「まとめて開封」でスパークリングワインを選択し、確認モーダルにヴィンテージ年バッジが表示されること。
   - データ管理画面でバックアップ書き出し→復元がエラーなく完了すること。

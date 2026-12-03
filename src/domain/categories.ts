import { CategoryAttributes, SAKE_CATEGORIES, SakeCategory } from '../types/sake';

export { SAKE_CATEGORIES };
export type { SakeCategory };

export type CategoryAttributeInputType = 'text' | 'number';

export interface CategoryAttributeFieldDef {
  key: string;
  label: string;
  inputType: CategoryAttributeInputType;
  promptHint?: string;
}

/**
 * 種類の固定順序マップ（配列の記載順）
 * 並び順の比較関数などで使用
 */
export const CATEGORY_ORDER: Record<SakeCategory, number> = SAKE_CATEGORIES.reduce(
  (acc, category, index) => {
    acc[category] = index;
    return acc;
  },
  {} as Record<SakeCategory, number>
);

/**
 * 種類別属性のメタデータ定義（単一正本）
 */
export const CATEGORY_ATTRIBUTE_DEFS: Record<
  SakeCategory,
  readonly CategoryAttributeFieldDef[]
> = {
  '日本酒': [
    { key: 'brewery', label: '蔵元', inputType: 'text', promptHint: '蔵元' },
    {
      key: 'ricePolishingRatio',
      label: '精米歩合',
      inputType: 'text',
      promptHint: '精米歩合、例: "50%"',
    },
    {
      key: 'specificName',
      label: '特定名称',
      inputType: 'text',
      promptHint: '特定名称、例: "純米大吟醸"',
    },
  ],
  'ワイン': [
    { key: 'grapeVarieties', label: '品種', inputType: 'text', promptHint: '品種' },
    { key: 'region', label: '産地', inputType: 'text', promptHint: '産地' },
    { key: 'wineType', label: 'タイプ', inputType: 'text', promptHint: '赤/白/ロゼ/オレンジ等' },
    {
      key: 'vintageYear',
      label: '年（ヴィンテージ）',
      inputType: 'number',
      promptHint: '年、西暦数値またはnull',
    },
  ],
  'スパークリングワイン': [
    { key: 'grapeVarieties', label: '品種', inputType: 'text', promptHint: '品種' },
    { key: 'region', label: '産地', inputType: 'text', promptHint: '産地' },
    {
      key: 'sparklingType',
      label: 'タイプ・製法',
      inputType: 'text',
      promptHint: 'タイプ・製法、例: "白・ブリュット（瓶内二次発酵）"',
    },
    {
      key: 'vintageYear',
      label: '年（ヴィンテージ）',
      inputType: 'number',
      promptHint: '年、西暦数値またはnull。NVはnull',
    },
  ],
  'ウイスキー': [
    { key: 'distillery', label: '蒸留所', inputType: 'text', promptHint: '蒸留所' },
    {
      key: 'ageStatement',
      label: '熟成年数',
      inputType: 'text',
      promptHint: '熟成年数、例: "12年"',
    },
  ],
  'ジン': [
    { key: 'distillery', label: '蒸留所', inputType: 'text', promptHint: '蒸留所' },
    { key: 'botanicals', label: '主なボタニカル', inputType: 'text', promptHint: '主なボタニカル' },
  ],
  '焼酎': [
    { key: 'ingredients', label: '原材料', inputType: 'text', promptHint: '原材料' },
    { key: 'brewery', label: '蔵元', inputType: 'text', promptHint: '蔵元' },
  ],
  'ビール': [
    { key: 'beerStyle', label: 'スタイル', inputType: 'text', promptHint: 'スタイル' },
    { key: 'brewery', label: '醸造所', inputType: 'text', promptHint: '醸造所' },
  ],
  'ブランデー': [
    { key: 'region', label: '産地', inputType: 'text', promptHint: '産地' },
    { key: 'grade', label: '等級', inputType: 'text', promptHint: '等級、例: "XO"' },
  ],
  'シェリー': [
    { key: 'sherryType', label: 'タイプ', inputType: 'text', promptHint: 'タイプ、例: "Fino"' },
    { key: 'bodega', label: 'ボデガ', inputType: 'text', promptHint: 'ボデガ' },
  ],
  'ウォッカ': [
    { key: 'ingredients', label: '原料', inputType: 'text', promptHint: '原料' },
    { key: 'region', label: '産地', inputType: 'text', promptHint: '産地' },
  ],
  '梅酒・果実酒': [
    { key: 'fruit', label: '主な果実', inputType: 'text', promptHint: '主な果実、例: "南高梅"' },
    { key: 'baseLiquor', label: 'ベース酒', inputType: 'text', promptHint: 'ベース酒、例: "日本酒"' },
    { key: 'producer', label: '生産者・蔵元', inputType: 'text', promptHint: '生産者・蔵元' },
  ],
  'その他': [],
};

/**
 * 種類別属性の表示ラベル定義（日本語）
 * CATEGORY_ATTRIBUTE_DEFS から自動導出し、既存参照との互換性を保つ
 */
export const CATEGORY_ATTRIBUTE_LABELS: {
  [K in SakeCategory]: Record<string, string>;
} = SAKE_CATEGORIES.reduce(
  (acc, category) => {
    const labelMap: Record<string, string> = {};
    for (const def of CATEGORY_ATTRIBUTE_DEFS[category]) {
      labelMap[def.key] = def.label;
    }
    acc[category] = labelMap;
    return acc;
  },
  {} as { [K in SakeCategory]: Record<string, string> }
);

/**
 * 指定種類の属性メタデータ定義一覧を取得する
 */
export function getCategoryAttributeDefs(
  category: SakeCategory
): readonly CategoryAttributeFieldDef[] {
  return CATEGORY_ATTRIBUTE_DEFS[category] ?? [];
}

/**
 * 渡された文字列が有効な SakeCategory か判定するガード関数
 */
export function isSakeCategory(value: unknown): value is SakeCategory {
  return typeof value === 'string' && SAKE_CATEGORIES.includes(value as SakeCategory);
}

/**
 * 指定された種類に対して属性キーが許可されているかを自前プロパティ限定で判定する
 * （constructor / toString / __proto__ 等のプロトタイプ由来キーを拒否）
 */
export function isAllowedCategoryAttributeKey(
  category: SakeCategory,
  key: string
): boolean {
  const allowedAttrs = CATEGORY_ATTRIBUTE_LABELS[category];
  return allowedAttrs !== undefined && Object.hasOwn(allowedAttrs, key);
}

/**
 * ヴィンテージ年（vintageYear）をまとめ表示・重複判定・基本スペック表示に使う種類か判定する
 */
export function hasVintageYearCategory(
  category: SakeCategory
): category is 'ワイン' | 'スパークリングワイン' {
  return category === 'ワイン' || category === 'スパークリングワイン';
}

/**
 * 種類別属性をメタデータ定義に沿ってサニタイズ・型正規化する純粋関数
 * - 許可されたキーのみ保持
 * - 空文字・null・undefined を除外
 * - inputType === 'number' の項目は整数へ正規化
 */
export function sanitizeCategoryAttributes(
  category: SakeCategory,
  rawAttributes: Record<string, unknown>
): CategoryAttributes {
  const defs = getCategoryAttributeDefs(category);
  const clean: Record<string, string | number> = {};

  for (const def of defs) {
    if (!Object.hasOwn(rawAttributes, def.key)) continue;
    const val = rawAttributes[def.key];
    if (val === undefined || val === null || val === '') continue;

    if (def.inputType === 'number') {
      if (typeof val === 'string' && val.trim() === '') continue;
      const num = typeof val === 'number' ? val : Number(val);
      if (Number.isInteger(num)) {
        clean[def.key] = num;
      }
    } else {
      clean[def.key] = typeof val === 'string' ? val : String(val);
    }
  }

  return clean as CategoryAttributes;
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
): Record<string, string | number> {
  const allowedPrevKeys = CATEGORY_ATTRIBUTE_LABELS[prevCategory] ?? {};
  if (prevCategory === nextCategory) {
    const cloned: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(prevAttributes)) {
      if (Object.hasOwn(allowedPrevKeys, key)) {
        cloned[key] = value;
      }
    }
    return cloned;
  }

  const allowedNextKeys = CATEGORY_ATTRIBUTE_LABELS[nextCategory] ?? {};
  const nextAttributes: Record<string, string | number> = {};

  for (const [key, value] of Object.entries(prevAttributes)) {
    if (Object.hasOwn(allowedNextKeys, key) && value !== undefined && value !== null && value !== '') {
      nextAttributes[key] = value;
    }
  }

  if (prevCategory === 'ワイン' && nextCategory === 'スパークリングワイン') {
    const rawWineType = prevAttributes['wineType'];
    const trimmedWineType = typeof rawWineType === 'string' ? rawWineType.trim() : '';
    const existingSparklingType = nextAttributes['sparklingType'];
    if (trimmedWineType.length > 0 && (existingSparklingType === undefined || existingSparklingType === '')) {
      nextAttributes['sparklingType'] = trimmedWineType;
    }
  }

  return nextAttributes;
}

/**
 * 種類変更時に userEditedFields を移行する純粋関数
 * - 新しい種類で無効になる categoryAttributes.* キーを除去
 * - ワイン → スパークリングワインで wineType が引き継がれた場合は sparklingType 保護を引き継ぐ
 * - 'category' を手編集済みとして付与
 */
export function migrateUserEditedFieldsOnCategoryChange(
  prevCategory: SakeCategory,
  nextCategory: SakeCategory,
  prevFields: Iterable<string>,
  nextAttributes: Record<string, string | number>
): Set<string> {
  const prevSet = new Set(prevFields);
  const next = new Set<string>();

  for (const field of prevSet) {
    if (field.startsWith('categoryAttributes.')) {
      const attrKey = field.slice('categoryAttributes.'.length);
      if (isAllowedCategoryAttributeKey(nextCategory, attrKey)) {
        next.add(field);
      }
    } else {
      next.add(field);
    }
  }

  if (
    prevCategory === 'ワイン' &&
    nextCategory === 'スパークリングワイン' &&
    prevSet.has('categoryAttributes.wineType') &&
    Object.hasOwn(nextAttributes, 'sparklingType')
  ) {
    next.add('categoryAttributes.sparklingType');
  }

  next.add('category');
  return next;
}

/**
 * 指定された酒の種類の属性キーが数値型（inputType === 'number'）かどうかを判定する
 */
export function isNumberCategoryAttribute(category: SakeCategory, key: string): boolean {
  return CATEGORY_ATTRIBUTE_DEFS[category].some(
    (def) => def.key === key && def.inputType === 'number'
  );
}

/**
 * ボトルのヴィンテージ年を型安全に取得する（対象外種類または未設定/不正値は null）
 */
export function getBottleVintageYear(bottle: {
  category: SakeCategory;
  categoryAttributes: CategoryAttributes | Record<string, unknown>;
}): number | null {
  if (!hasVintageYearCategory(bottle.category)) {
    return null;
  }
  const raw =
    'vintageYear' in bottle.categoryAttributes ? bottle.categoryAttributes.vintageYear : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

import { SAKE_CATEGORIES, SakeCategory } from '../types/sake';

export { SAKE_CATEGORIES };
export type { SakeCategory };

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
 * 種類別属性の表示ラベル定義（日本語）
 */
export const CATEGORY_ATTRIBUTE_LABELS: {
  [K in SakeCategory]: Record<string, string>;
} = {
  '日本酒': {
    brewery: '蔵元',
    ricePolishingRatio: '精米歩合',
    specificName: '特定名称',
  },
  'ワイン': {
    grapeVarieties: '品種',
    region: '産地',
    wineType: 'タイプ',
    vintageYear: '年（ヴィンテージ）',
  },
  'スパークリングワイン': {
    grapeVarieties: '品種',
    region: '産地',
    sparklingType: 'タイプ・製法',
    vintageYear: '年（ヴィンテージ）',
  },
  'ウイスキー': {
    distillery: '蒸留所',
    ageStatement: '熟成年数',
  },
  'ジン': {
    distillery: '蒸留所',
    botanicals: '主なボタニカル',
  },
  '焼酎': {
    ingredients: '原材料',
    brewery: '蔵元',
  },
  'ビール': {
    beerStyle: 'スタイル',
    brewery: '醸造所',
  },
  'ブランデー': {
    region: '産地',
    grade: '等級',
  },
  'シェリー': {
    sherryType: 'タイプ',
    bodega: 'ボデガ',
  },
  'ウォッカ': {
    ingredients: '原料',
    region: '産地',
  },
  '梅酒・果実酒': {
    fruit: '主な果実',
    baseLiquor: 'ベース酒',
    producer: '生産者・蔵元',
  },
  'その他': {},
};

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

import { SAKE_CATEGORIES, SakeCategory, SakeDescription } from '../types/sake';
import { CATEGORY_ATTRIBUTE_LABELS } from '../domain/categories';

/**
 * 4 部構成解説の見出し定義（共通表示順）
 */
export const DESCRIPTION_SECTION_DEFS: ReadonlyArray<{
  key: keyof SakeDescription;
  title: string;
}> = [
  { key: 'summary', title: '① ひとことで' },
  { key: 'tasteProfile', title: '② 味わい' },
  { key: 'background', title: '③ 背景・歴史' },
  { key: 'servingSuggestion', title: '④ おすすめの飲み方' },
];

const BASIC_FIELD_LABELS: Record<string, string> = {
  name: '銘柄名',
  category: '種類',
  abv: '度数',
  volumeMl: '容量',
  'description.summary': '解説（ひとことで）',
  'description.tasteProfile': '解説（味わい）',
  'description.background': '解説（背景・歴史）',
  'description.servingSuggestion': '解説（おすすめの飲み方）',
  sources: '出典',
  referencePrice: '相場目安',
};

/**
 * 日本円金額を ja-JP ロケールの ¥ 表記に整形する
 */
export function formatYen(amount: number): string {
  return `¥${amount.toLocaleString('ja-JP')}`;
}

/**
 * ISO 日時文字列をローカル時刻の YYYY-MM-DD HH:mm 形式に整形する
 * 不正な日付文字列の場合は入力値をそのまま返す
 */
export function formatDateTime(isoString: string): string {
  if (!isoString) {
    return isoString;
  }
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) {
    return isoString;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * userEditedFields / skippedFields の内部フィールドキーを日本語表示ラベルへ変換する
 */
export function formatBottleFieldLabel(fieldKey: string, category?: SakeCategory): string {
  if (Object.hasOwn(BASIC_FIELD_LABELS, fieldKey)) {
    return BASIC_FIELD_LABELS[fieldKey]!;
  }

  const attrPrefix = 'categoryAttributes.';
  if (fieldKey.startsWith(attrPrefix)) {
    const attrKey = fieldKey.slice(attrPrefix.length);
    if (category) {
      const catLabels = CATEGORY_ATTRIBUTE_LABELS[category];
      if (catLabels && Object.hasOwn(catLabels, attrKey)) {
        return catLabels[attrKey]!;
      }
    }
    for (const cat of SAKE_CATEGORIES) {
      const catLabels = CATEGORY_ATTRIBUTE_LABELS[cat];
      if (catLabels && Object.hasOwn(catLabels, attrKey)) {
        return catLabels[attrKey]!;
      }
    }
  }

  return fieldKey;
}

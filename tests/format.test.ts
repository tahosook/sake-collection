import { describe, it, expect } from 'vitest';
import { SAKE_CATEGORIES } from '../src/types/sake';
import { CATEGORY_ATTRIBUTE_LABELS } from '../src/domain/categories';
import {
  DESCRIPTION_SECTION_DEFS,
  formatBottleFieldLabel,
  formatDateTime,
  formatYen,
} from '../src/utils/format';

describe('format ユーティリティテスト', () => {
  describe('formatYen', () => {
    it('0・3桁・4桁以上の数値を ja-JP の ¥ 表記へ整形すること', () => {
      expect(formatYen(0)).toBe('¥0');
      expect(formatYen(980)).toBe('¥980');
      expect(formatYen(3500)).toBe('¥3,500');
      expect(formatYen(1234567)).toBe('¥1,234,567');
    });
  });

  describe('formatDateTime', () => {
    it('有効な ISO 日時文字列を YYYY-MM-DD HH:mm 形式に整形すること', () => {
      const iso = '2026-12-02T03:05:00.000Z';
      const d = new Date(iso);
      const pad = (n: number) => String(n).padStart(2, '0');
      const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

      expect(formatDateTime(iso)).toBe(expected);
      expect(formatDateTime(iso)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    });

    it('空文字や不正な日時文字列では NaN を含めず入力をそのまま返すこと', () => {
      expect(formatDateTime('')).toBe('');
      expect(formatDateTime('not-a-date')).toBe('not-a-date');
      expect(formatDateTime('not-a-date')).not.toContain('NaN');
    });
  });

  describe('DESCRIPTION_SECTION_DEFS', () => {
    it('4 部解説の順序とキーが過不足なく定義されていること', () => {
      expect(DESCRIPTION_SECTION_DEFS.map((d) => d.key)).toEqual([
        'summary',
        'tasteProfile',
        'background',
        'servingSuggestion',
      ]);
      for (const def of DESCRIPTION_SECTION_DEFS) {
        expect(def.title.length).toBeGreaterThan(0);
      }
    });
  });

  describe('formatBottleFieldLabel', () => {
    it('基本項目・解説・出典・相場目安を日本語ラベルに変換すること', () => {
      const basicKeys = [
        'name',
        'category',
        'abv',
        'volumeMl',
        'description.summary',
        'description.tasteProfile',
        'description.background',
        'description.servingSuggestion',
        'sources',
        'referencePrice',
      ];
      for (const key of basicKeys) {
        const label = formatBottleFieldLabel(key);
        expect(label).not.toBe(key);
        expect(label.length).toBeGreaterThan(0);
      }
    });

    it('全 12 種類の全種類別属性キーを日本語ラベルに変換すること', () => {
      for (const cat of SAKE_CATEGORIES) {
        const attrs = CATEGORY_ATTRIBUTE_LABELS[cat];
        for (const [attrKey, expectedLabel] of Object.entries(attrs)) {
          expect(formatBottleFieldLabel(`categoryAttributes.${attrKey}`, cat)).toBe(
            expectedLabel
          );
        }
      }
    });

    it('同名属性キーが種類に応じて適切な日本語ラベルになること', () => {
      expect(formatBottleFieldLabel('categoryAttributes.brewery', '日本酒')).toBe('蔵元');
      expect(formatBottleFieldLabel('categoryAttributes.brewery', 'ビール')).toBe('醸造所');
      expect(formatBottleFieldLabel('categoryAttributes.ingredients', '焼酎')).toBe('原材料');
      expect(formatBottleFieldLabel('categoryAttributes.ingredients', 'ウォッカ')).toBe('原料');
    });

    it('種類省略時や未知キーでも安全にフォールバックすること', () => {
      expect(formatBottleFieldLabel('categoryAttributes.vintageYear')).toBe('年（ヴィンテージ）');
      expect(formatBottleFieldLabel('unknownFieldKey')).toBe('unknownFieldKey');
      expect(formatBottleFieldLabel('categoryAttributes.unknownAttr', '日本酒')).toBe(
        'categoryAttributes.unknownAttr'
      );
    });
  });
});

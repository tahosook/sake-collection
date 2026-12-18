import React from 'react';
import { SakeCategory } from '../../types/sake';
import { getCategoryAttributeDefs } from '../../domain/categories';
import { BOTTLE_TEXT_MAX_LENGTHS } from '../../domain/validation';

export interface CategoryAttributesSectionProps {
  category: SakeCategory;
  attributes: Record<string, string | number>;
  onAttributeChange: (attrKey: string, value: string | number) => void;
}

/**
 * CATEGORY_ATTRIBUTE_DEFS 駆動の種類別追加属性入力セクション
 */
export const CategoryAttributesSection: React.FC<CategoryAttributesSectionProps> = ({
  category,
  attributes,
  onAttributeChange,
}) => {
  const attributeDefs = getCategoryAttributeDefs(category);
  if (attributeDefs.length === 0) {
    return null;
  }

  return (
    <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 space-y-3">
      <h3 className="text-xs font-bold text-stone-700">
        {category}の追加属性（任意）
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {attributeDefs.map((def) => {
          const val = attributes[def.key] ?? '';
          return (
            <div key={def.key}>
              <label className="block text-xs font-medium text-stone-600 mb-1">
                {def.label}
              </label>
              <input
                type={def.inputType}
                step={def.inputType === 'number' ? 1 : undefined}
                inputMode={def.inputType === 'number' ? 'numeric' : undefined}
                maxLength={def.inputType === 'number' ? undefined : BOTTLE_TEXT_MAX_LENGTHS.generalText}
                value={val}
                onChange={(e) => {
                  const raw = e.target.value;
                  onAttributeChange(
                    def.key,
                    def.inputType === 'number' ? (raw ? Number(raw) : '') : raw
                  );
                }}
                placeholder={`例: ${def.label}`}
                className="w-full min-h-touch px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm outline-hidden"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};

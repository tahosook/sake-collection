import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  stripJsComments,
  parseGasStringArrayConstant,
  verifyGasSchemaConstantsAlignmentFromSource,
} from '../scripts/verify-data';
import { BOTTLE_STATUSES, SAKE_CATEGORIES } from '../src/types/sake';

function buildValidGasConstantsSource(): string {
  const categories = SAKE_CATEGORIES.map((c) => `'${c}'`).join(', ');
  const statuses = BOTTLE_STATUSES.map((s) => `'${s}'`).join(', ');
  return `var VALID_CATEGORIES = [${categories}];\nvar VALID_STATUSES = [${statuses}];\n`;
}

describe('verify-data GAS 定数照合', () => {
  it('リポジトリの gas/Code.gs がスキーマ定数と一致する', () => {
    const gasPath = path.resolve(process.cwd(), 'gas', 'Code.gs');
    const gasSource = fs.readFileSync(gasPath, 'utf8');
    const result = verifyGasSchemaConstantsAlignmentFromSource(gasSource);
    expect(result.categoryCount).toBe(SAKE_CATEGORIES.length);
    expect(result.statusCount).toBe(BOTTLE_STATUSES.length);
  });

  it('行コメントアウトされた var VALID_STATUSES が本物の定義より前にあってもずれを検出する', () => {
    const categories = SAKE_CATEGORIES.map((c) => `'${c}'`).join(', ');
    const validStatuses = BOTTLE_STATUSES.map((s) => `'${s}'`).join(', ');
    const driftedStatuses = BOTTLE_STATUSES.slice(0, -1)
      .map((s) => `'${s}'`)
      .join(', ');

    const sourceWithCommentedDeclaration = [
      `// var VALID_STATUSES = [${validStatuses}];`,
      `var VALID_CATEGORIES = [${categories}];`,
      `var VALID_STATUSES = [${driftedStatuses}];`,
    ].join('\n');

    expect(() =>
      verifyGasSchemaConstantsAlignmentFromSource(sourceWithCommentedDeclaration)
    ).toThrow(/VALID_STATUSES/);
  });

  it('ブロックコメントアウトされた var VALID_CATEGORIES / VALID_STATUSES を無視して本物の定義を検証する', () => {
    const validCategories = SAKE_CATEGORIES.map((c) => `'${c}'`).join(', ');
    const validStatuses = BOTTLE_STATUSES.map((s) => `'${s}'`).join(', ');
    const driftedCategories = SAKE_CATEGORIES.slice(0, -1)
      .map((c) => `'${c}'`)
      .join(', ');

    const sourceWithBlockComment = [
      '/*',
      `var VALID_CATEGORIES = [${validCategories}];`,
      `var VALID_STATUSES = ['wrong'];`,
      '*/',
      `var VALID_CATEGORIES = [${driftedCategories}];`,
      `var VALID_STATUSES = [${validStatuses}];`,
    ].join('\n');

    expect(() =>
      verifyGasSchemaConstantsAlignmentFromSource(sourceWithBlockComment)
    ).toThrow(/VALID_CATEGORIES/);
  });

  it('コメント除外のみが正しく、文字列リテラル内の // や /* */ は破壊しない', () => {
    const source = [
      `var URL = 'https://example.com//path/*kept*/'; // trailing comment`,
      `var LABEL = "/* also kept */"; /* block comment */`,
      buildValidGasConstantsSource(),
    ].join('\n');

    const stripped = stripJsComments(source);
    expect(stripped).toContain("'https://example.com//path/*kept*/'");
    expect(stripped).toContain('"/* also kept */"');
    expect(stripped).not.toContain('trailing comment');
    expect(stripped).not.toContain('block comment');

    expect(parseGasStringArrayConstant(source, 'VALID_STATUSES')).toEqual([...BOTTLE_STATUSES]);
  });
});

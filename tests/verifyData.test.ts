import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  stripJsComments,
  parseGasStringArrayConstant,
  verifyGasSchemaConstantsAlignmentFromSource,
  checkDirectLlmApiContent,
  checkGeminiApiCallerContent,
  checkSecretOrCrossAppContent,
  listDirectLlmRepoRootFiles,
  ALLOWED_GEMINI_API_SOURCE_FILES,
  MAX_ALLOWED_GEMINI_DIST_FILES,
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

describe('verify-data 外部 LLM API 許可リスト・秘密情報検査', () => {
  const geminiEndpoint = ['generativelanguage', 'googleapis', 'com'].join('.');
  const openaiEndpoint = ['api', 'openai', 'com'].join('.');
  const sdkPackage = '@' + 'google/genai';
  const syntheticApiKey = 'AI' + 'za' + 'X'.repeat(35);

  it('PR-2 引き締め後は functions/api/gemini.ts のみ Gemini REST API 参照を許可し dist/ は上限 0 であること', () => {
    expect([...ALLOWED_GEMINI_API_SOURCE_FILES]).toEqual(['functions/api/gemini.ts']);
    expect(MAX_ALLOWED_GEMINI_DIST_FILES).toBe(0);

    const sampleCode = `export const BASE = 'https://${geminiEndpoint}/v1beta/models';`;
    const allowed = checkDirectLlmApiContent(sampleCode, 'functions/api/gemini.ts', 'repo');
    expect(allowed.errors).toEqual([]);
    expect(allowed.matchedGeminiEndpoint).toBe(true);

    for (const disallowedPath of [
      'src/services/geminiApiService.ts',
      'src/App.tsx',
      'src/components/FoodPairingConsultModal.tsx',
      'functions/api/sync-config.ts',
      'functions/_lib/accessJwt.ts',
      'gas/Code.gs',
      'public/sw.js',
    ]) {
      const res = checkDirectLlmApiContent(sampleCode, disallowedPath, 'repo');
      expect(res.errors.length).toBeGreaterThan(0);
    }
  });

  it('許可ファイル内であっても他社 LLM API や SDK 参照は拒否する', () => {
    const openaiCode = `fetch('https://${openaiEndpoint}/v1/chat/completions');`;
    const sdkCode = `import { GoogleGenAI } from '${sdkPackage}';`;

    expect(
      checkDirectLlmApiContent(openaiCode, 'src/services/geminiApiService.ts', 'repo').errors.length
    ).toBeGreaterThan(0);
    expect(
      checkDirectLlmApiContent(sdkCode, 'src/services/geminiApiService.ts', 'repo').errors.length
    ).toBeGreaterThan(0);
  });

  it('dist モードでは dist/assets/*.js のみ Gemini API エンドポイントを許可し他ファイルを拒否する', () => {
    const sampleBundle = `const u="https://${geminiEndpoint}/v1beta/models";`;
    expect(checkDirectLlmApiContent(sampleBundle, 'dist/assets/index-abc123.js', 'dist').errors).toEqual([]);
    expect(checkDirectLlmApiContent(sampleBundle, 'dist/sw.js', 'dist').errors.length).toBeGreaterThan(0);
    expect(checkDirectLlmApiContent(sampleBundle, 'dist/index.html', 'dist').errors.length).toBeGreaterThan(0);
  });

  it('リポジトリ直下の設定ファイル・index.html が LLM API 検査対象に含まれ、許可外参照を拒否する', () => {
    const rootFiles = listDirectLlmRepoRootFiles(process.cwd()).map((filePath) =>
      path.basename(filePath)
    );
    expect(rootFiles).toContain('vite.config.ts');
    expect(rootFiles).toContain('eslint.config.js');
    expect(rootFiles).toContain('playwright.config.ts');
    expect(rootFiles).toContain('index.html');

    const geminiCode = `export const endpoint = 'https://${geminiEndpoint}/v1beta/models';`;
    const openaiCode = `fetch('https://${openaiEndpoint}/v1/chat/completions');`;
    const sdkCode = `import { GoogleGenAI } from '${sdkPackage}';`;

    for (const rootFile of ['vite.config.ts', 'eslint.config.js', 'playwright.config.ts', 'index.html']) {
      expect(checkDirectLlmApiContent(geminiCode, rootFile, 'repo').errors.length).toBeGreaterThan(0);
      expect(checkDirectLlmApiContent(openaiCode, rootFile, 'repo').errors.length).toBeGreaterThan(0);
      expect(checkDirectLlmApiContent(sdkCode, rootFile, 'repo').errors.length).toBeGreaterThan(0);
    }
  });

  it('クライアント埋め込み Gemini 環境変数と Google API キー形式の混入を検出する', () => {
    const viteEnvLine = 'const k = import.meta.env.' + 'VITE_' + 'GEMINI_' + 'API_KEY;';
    expect(checkSecretOrCrossAppContent(viteEnvLine, 'src/App.tsx', 'repo').length).toBeGreaterThan(0);
    expect(checkSecretOrCrossAppContent(viteEnvLine, 'dist/assets/app.js', 'dist').length).toBeGreaterThan(0);
    expect(checkSecretOrCrossAppContent(viteEnvLine, 'docs/architecture.md', 'repo')).toEqual([]);

    const keyLine = `const leaked = '${syntheticApiKey}';`;
    expect(checkSecretOrCrossAppContent(keyLine, 'src/App.tsx', 'repo').length).toBeGreaterThan(0);
    expect(checkSecretOrCrossAppContent(keyLine, 'docs/architecture.md', 'repo').length).toBeGreaterThan(0);
    expect(checkSecretOrCrossAppContent(keyLine, 'dist/assets/app.js', 'dist').length).toBeGreaterThan(0);
  });

  it('呼び出し元許可リスト（ファイル×シンボル単位）が厳密に強制されること', () => {
    const foodPairingImport = `import { generateFoodPairingWithGemini } from '../services/geminiApiService';`;
    const refPriceImport = `import { generateReferencePriceEstimateWithGemini } from '../services/geminiApiService';`;
    const regImport = `import { generateBottleRegistrationWithGemini } from '../services/geminiApiService';`;
    const statusImport = `import { fetchGeminiProxyStatus } from '../services/geminiApiService';`;
    const typeOnlyImport = `import type { GeminiApiError } from '../services/geminiApiService';`;
    const helperImport = `import { sanitizeGeminiErrorMessage } from '../services/geminiApiService';`;
    const namespaceImport = `import * as geminiApi from '../services/geminiApiService';`;
    const dynamicImport = `const mod = await import('../services/geminiApiService');`;
    const requireImport = `const mod = require('../services/geminiApiService');`;
    const commentOnly = `// import { foo } from '../services/geminiApiService';`;

    // FoodPairingConsultModal.tsx: food_pairing + status のみ許可、他アクション禁止
    expect(checkGeminiApiCallerContent(foodPairingImport, 'src/components/FoodPairingConsultModal.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(statusImport, 'src/components/FoodPairingConsultModal.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(typeOnlyImport, 'src/components/FoodPairingConsultModal.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(refPriceImport, 'src/components/FoodPairingConsultModal.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(regImport, 'src/components/FoodPairingConsultModal.tsx').length).toBeGreaterThan(0);

    // ReferencePriceEstimateModal.tsx: reference_price + status のみ許可、他アクション禁止
    expect(checkGeminiApiCallerContent(refPriceImport, 'src/components/ReferencePriceEstimateModal.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(statusImport, 'src/components/ReferencePriceEstimateModal.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(typeOnlyImport, 'src/components/ReferencePriceEstimateModal.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(foodPairingImport, 'src/components/ReferencePriceEstimateModal.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(regImport, 'src/components/ReferencePriceEstimateModal.tsx').length).toBeGreaterThan(0);

    // GeminiConsultSection.tsx: bottle_registration + photoRecordToGeminiInlineImage + status のみ許可
    const inlineImgImport = `import { photoRecordToGeminiInlineImage } from '../services/geminiApiService';`;
    expect(checkGeminiApiCallerContent(regImport, 'src/components/GeminiConsultSection.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(inlineImgImport, 'src/components/GeminiConsultSection.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(statusImport, 'src/components/GeminiConsultSection.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(typeOnlyImport, 'src/components/GeminiConsultSection.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(foodPairingImport, 'src/components/GeminiConsultSection.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(refPriceImport, 'src/components/GeminiConsultSection.tsx').length).toBeGreaterThan(0);

    // GeminiApiSettingsPanel.tsx: status のみ許可
    expect(checkGeminiApiCallerContent(statusImport, 'src/components/GeminiApiSettingsPanel.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(typeOnlyImport, 'src/components/GeminiApiSettingsPanel.tsx')).toEqual([]);
    expect(checkGeminiApiCallerContent(foodPairingImport, 'src/components/GeminiApiSettingsPanel.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(refPriceImport, 'src/components/GeminiApiSettingsPanel.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(helperImport, 'src/components/GeminiApiSettingsPanel.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(namespaceImport, 'src/components/GeminiApiSettingsPanel.tsx').length).toBeGreaterThan(0);

    // 動的 import / require は許可ファイル内でも禁止
    expect(checkGeminiApiCallerContent(dynamicImport, 'src/components/FoodPairingConsultModal.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(requireImport, 'src/components/ReferencePriceEstimateModal.tsx').length).toBeGreaterThan(0);
    expect(checkGeminiApiCallerContent(requireImport, 'src/components/GeminiConsultSection.tsx').length).toBeGreaterThan(0);

    // 自身は免除
    expect(checkGeminiApiCallerContent(foodPairingImport, 'src/services/geminiApiService.ts')).toEqual([]);

    // 説明修正・同期・ストレージ・Functions・GAS・SW は参照不可
    for (const disallowedPath of [
      'src/components/ExplanationCorrectionModal.tsx',
      'src/services/syncService.ts',
      'src/storage/bottleStore.ts',
      'functions/api/sync-config.ts',
      'gas/Code.gs',
      'public/sw.js',
    ]) {
      expect(checkGeminiApiCallerContent(foodPairingImport, disallowedPath).length).toBeGreaterThan(0);
      expect(checkGeminiApiCallerContent(refPriceImport, disallowedPath).length).toBeGreaterThan(0);
      expect(checkGeminiApiCallerContent(regImport, disallowedPath).length).toBeGreaterThan(0);
      expect(checkGeminiApiCallerContent(statusImport, disallowedPath).length).toBeGreaterThan(0);
      expect(checkGeminiApiCallerContent(dynamicImport, disallowedPath).length).toBeGreaterThan(0);
      expect(checkGeminiApiCallerContent(requireImport, disallowedPath).length).toBeGreaterThan(0);
      expect(checkGeminiApiCallerContent(commentOnly, disallowedPath)).toEqual([]);
    }
  });
});

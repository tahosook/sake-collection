import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import { SAKE_CATEGORIES, BOTTLE_STATUSES } from '../src/types/sake';
import { validateBackupData } from '../src/domain/validation';

const __filename = fileURLToPath(import.meta.url);

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`[verify:data] 検証エラー: ${message}`);
  }
}

const PHOTO_EXTENSIONS = [
  '.jpg', '.jpeg', '.png', '.webp', '.heic',
  '.bmp', '.gif', '.svg', '.avif', '.ico', '.tiff',
];

// 許可された静的画像アセット（PWA アイコンホワイトリスト方式）
// 実写真の混入を防ぐため、固定パスかつ 32KB 以下の軽量アセットのみ許可
const ALLOWED_IMAGE_PATHS = new Set([
  'public/icons/icon.svg',
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/icons/icon-maskable-512.png',
  'public/icons/apple-touch-icon.png',
  'dist/icons/icon.svg',
  'dist/icons/icon-192.png',
  'dist/icons/icon-512.png',
  'dist/icons/icon-maskable-512.png',
  'dist/icons/apple-touch-icon.png',
]);
const MAX_ICON_BYTE_SIZE = 32 * 1024; // 32KB

// リポジトリ内で許可された JSON ファイルの相対パス一覧（ホワイトリスト方式）
const ALLOWED_JSON_FILES = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'gas/appsscript.json',
  '.clasp.json',
]);

const BINARY_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz',
]);

/**
 * 1. サンプルデータ・スキーマ整合性検証（validation.ts に一本化＋サンプル網羅性・実バイトSHA-256検査）
 */
function verifySampleData(): void {
  console.log('--- 1. サンプルデータ整合性検証 ---');
  assert(Array.isArray(SAMPLE_BOTTLES) && SAMPLE_BOTTLES.length > 0, 'SAMPLE_BOTTLES が空です');
  assert(Array.isArray(SAMPLE_PHOTOS) && SAMPLE_PHOTOS.length > 0, 'SAMPLE_PHOTOS が空です');

  // スキーマ・型・日付・価格分離・双方向参照整合性は正本バリデータへ委譲
  const validationResult = validateBackupData({
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    bottles: SAMPLE_BOTTLES,
    photos: SAMPLE_PHOTOS,
  });
  assert(validationResult.success, validationResult.success ? '' : validationResult.error);

  const statusCounts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};

  for (const bottle of SAMPLE_BOTTLES) {
    statusCounts[bottle.status] = (statusCounts[bottle.status] ?? 0) + 1;
    categoryCounts[bottle.category] = (categoryCounts[bottle.category] ?? 0) + 1;
  }

  // 全4状態の存在確認
  for (const status of BOTTLE_STATUSES) {
    assert((statusCounts[status] ?? 0) > 0, `サンプルデータに状態 '${status}' のボトルが存在しません`);
  }

  // 固定12種類すべてが存在することを確認
  for (const cat of SAKE_CATEGORIES) {
    assert((categoryCounts[cat] ?? 0) > 0, `サンプルデータに種類 '${cat}' のボトルが存在しません`);
  }

  // 実際の JPEG/WebP バイト列から計算した SHA-256 ハッシュおよびバイト長との整合性検証
  for (const photo of SAMPLE_PHOTOS) {
    const expectedPrefix = `data:${photo.mimeType};base64,`;
    const base64Data = photo.dataUrl.slice(expectedPrefix.length);
    const imageBuffer = Buffer.from(base64Data, 'base64');
    const calculatedHash = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    assert(
      calculatedHash.toLowerCase() === photo.contentHash.toLowerCase(),
      `Photo contentHash が画像バイト列の実際の SHA-256 値と一致しません (期待値: ${calculatedHash}, 実際値: ${photo.contentHash}): ${photo.id}`
    );
    assert(
      photo.byteSize === imageBuffer.length,
      `Photo byteSize (${photo.byteSize}) が実際の画像バイト長 (${imageBuffer.length}) と一致しません: ${photo.id}`
    );
  }

  console.log(`✓ サンプルデータ検証完了: ボトル ${SAMPLE_BOTTLES.length}件、写真 ${SAMPLE_PHOTOS.length}件 (正本バリデータ＋SHA-256確認済)`);
}

/**
 * 2. 禁止記述の機械検査（public/ を含めて検査）
 */
function verifyNoForbiddenComments(): void {
  console.log('--- 2. 禁止コメント検査 ---');
  const targetDirs = ['src', 'scripts', 'tests', 'functions', 'gas', 'public', 'e2e'];
  const targetFiles = [
    'eslint.config.js',
    'vite.config.ts',
    'playwright.config.ts',
  ];
  const patterns = [
    { name: '@' + 'ts' + '-ignore', regex: new RegExp('@' + 'ts' + '-ignore') },
    { name: '@' + 'ts' + '-expect-error', regex: new RegExp('@' + 'ts' + '-expect-error') },
    { name: '@' + 'ts' + '-nocheck', regex: new RegExp('@' + 'ts' + '-nocheck') },
    { name: 'eslint' + '-disable', regex: new RegExp('eslint' + '-disable') },
  ];

  const currentScriptPath = path.resolve(__filename);
  const projectRoot = process.cwd();
  const foundErrors: string[] = [];

  function checkFile(fullPath: string): void {
    if (path.resolve(fullPath) === currentScriptPath) {
      return;
    }
    if (!fs.existsSync(fullPath)) return;
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split('\n');
    lines.forEach((line, index) => {
      for (const pattern of patterns) {
        if (pattern.regex.test(line)) {
          foundErrors.push(`${fullPath}:${index + 1} に禁止記述 '${pattern.name}' が含まれています: ${line.trim()}`);
        }
      }
    });
  }

  function scanDir(dirPath: string): void {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.isFile() && /\.(ts|tsx|js|jsx|gs|mjs|cjs)$/.test(entry.name)) {
        checkFile(fullPath);
      }
    }
  }

  for (const dir of targetDirs) {
    scanDir(path.resolve(projectRoot, dir));
  }
  for (const file of targetFiles) {
    checkFile(path.resolve(projectRoot, file));
  }

  if (foundErrors.length > 0) {
    console.error('禁止記述が検出されました:');
    foundErrors.forEach((err) => console.error(`  - ${err}`));
    throw new Error(`[verify:data] 禁止記述が ${foundErrors.length} 箇所で検出されました。抑制コメントは禁止です。`);
  }

  console.log('✓ 禁止コメント検査完了: 禁止記述なし');
}

const ROOT_GITIGNORED_OUTPUT_DIRS = new Set([
  'local-data',
  'test-results',
  'playwright-report',
  '.playwright-artifacts',
  'visual-evidence-output',
]);

/**
 * 3. 許可外JSON・画像ファイル混入防止検査（AGENTS.md §2 / §6 準拠）
 */
function verifyNoRealPhotosOrData(scanRootSubdir?: string): void {
  const label = scanRootSubdir ? `dist/ 対象` : 'リポジトリ対象';
  console.log(`--- 3. 許可外JSON・画像ファイル混入防止検査 (${label}) ---`);
  const projectRoot = process.cwd();
  const ignoredDirs = new Set(['.git', 'node_modules', '.gemini']);

  function isExcludedRootOutputDir(normalizedRelativePath: string): boolean {
    return !scanRootSubdir && ROOT_GITIGNORED_OUTPUT_DIRS.has(normalizedRelativePath);
  }

  // local-data/ および Playwright 一時出力ディレクトリ配下が Git に追跡されていないことを検査 (D1)
  if (!scanRootSubdir && fs.existsSync(path.join(projectRoot, '.git'))) {
    const trackedOutputFiles = execFileSync(
      'git',
      ['ls-files', '--', ...Array.from(ROOT_GITIGNORED_OUTPUT_DIRS)],
      {
        cwd: projectRoot,
        encoding: 'utf8',
      }
    ).trim();
    if (trackedOutputFiles.length > 0) {
      console.error('Git 管理対象外の出力ディレクトリ配下が Git に追跡されています:');
      trackedOutputFiles.split('\n').forEach((f) => console.error(`  - ${f}`));
      throw new Error('[verify:data] local-data/ または Playwright 一時出力ファイルが Git 管理対象に含まれています');
    }
  }

  const foundPhotoFiles: string[] = [];
  const foundOversizedIcons: string[] = [];
  const foundDisallowedJsonFiles: string[] = [];

  function scan(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const normalizedRelativePath = path.relative(projectRoot, fullPath).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        if (!ignoredDirs.has(entry.name) && !isExcludedRootOutputDir(normalizedRelativePath)) {
          scan(fullPath);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (PHOTO_EXTENSIONS.includes(ext)) {
          if (ALLOWED_IMAGE_PATHS.has(normalizedRelativePath)) {
            const stats = fs.statSync(fullPath);
            if (stats.size > MAX_ICON_BYTE_SIZE) {
              foundOversizedIcons.push(
                `${normalizedRelativePath} (${stats.size} bytes > 上限 ${MAX_ICON_BYTE_SIZE} bytes)`
              );
            }
          } else {
            foundPhotoFiles.push(normalizedRelativePath);
          }
        }
        if (ext === '.json') {
          if (!ALLOWED_JSON_FILES.has(normalizedRelativePath)) {
            foundDisallowedJsonFiles.push(normalizedRelativePath);
          }
        }
      }
    }
  }

  const startDir = scanRootSubdir ? path.resolve(projectRoot, scanRootSubdir) : projectRoot;
  if (scanRootSubdir) {
    assert(fs.existsSync(startDir), `${scanRootSubdir}/ ディレクトリが存在しません（先にビルドを実行してください）`);
  }
  scan(startDir);

  if (foundPhotoFiles.length > 0) {
    console.error('許可外の画像ファイルが検出されました（リポジトリ内・成果物への画像ファイル配置は禁止です）:');
    foundPhotoFiles.forEach((file) => console.error(`  - ${file}`));
    throw new Error('[verify:data] 許可外の画像ファイルが存在します');
  }

  if (foundOversizedIcons.length > 0) {
    console.error('上限サイズ(32KB)を超えるアイコンファイルが検出されました（実写真偽装防止）:');
    foundOversizedIcons.forEach((file) => console.error(`  - ${file}`));
    throw new Error('[verify:data] アイコンファイルのサイズが上限を超えています');
  }

  if (foundDisallowedJsonFiles.length > 0) {
    console.error('許可外の JSON ファイルが検出されました（実データや余計な JSON の混入は禁止です）:');
    foundDisallowedJsonFiles.forEach((file) => console.error(`  - ${file}`));
    throw new Error('[verify:data] 許可外の JSON ファイルが存在します');
  }

  console.log(`✓ 許可外JSON・画像ファイル混入防止検査完了 (${label}): 混入ファイルなし`);
}

export const ALLOWED_GEMINI_API_SOURCE_FILES = new Set([
  'functions/api/gemini.ts',
]);
/**
 * ファイル×許可シンボル単位の厳密な呼び出し元許可リスト
 * （PR-3: GeminiConsultSection を追加。説明修正・他モジュールは参照禁止）
 */
export const ALLOWED_GEMINI_API_CALLER_SYMBOLS = new Map<string, ReadonlySet<string>>([
  [
    'src/components/FoodPairingConsultModal.tsx',
    new Set(['generateFoodPairingWithGemini', 'fetchGeminiProxyStatus']),
  ],
  [
    'src/components/ReferencePriceEstimateModal.tsx',
    new Set(['generateReferencePriceEstimateWithGemini', 'fetchGeminiProxyStatus']),
  ],
  [
    'src/components/GeminiConsultSection.tsx',
    new Set([
      'generateBottleRegistrationWithGemini',
      'photoRecordToGeminiInlineImage',
      'fetchGeminiProxyStatus',
    ]),
  ],
  [
    'src/components/GeminiApiSettingsPanel.tsx',
    new Set(['fetchGeminiProxyStatus']),
  ],
]);
export const ALLOWED_GEMINI_API_EXECUTE_CALLERS = new Set([
  'src/components/FoodPairingConsultModal.tsx',
  'src/components/ReferencePriceEstimateModal.tsx',
  'src/components/GeminiConsultSection.tsx',
]);
export const ALLOWED_GEMINI_API_STATUS_CALLERS = new Set([
  'src/components/FoodPairingConsultModal.tsx',
  'src/components/GeminiApiSettingsPanel.tsx',
  'src/components/ReferencePriceEstimateModal.tsx',
  'src/components/GeminiConsultSection.tsx',
]);
export const MAX_ALLOWED_GEMINI_DIST_FILES = 0;

const GEMINI_API_DYNAMIC_OR_REQUIRE_REGEX =
  /\b(?:import|require)\s*\(\s*['"][^'"]*geminiApiService(?:\.(?:ts|tsx|js|jsx|mjs|cjs))?['"]\s*\)/g;
const GEMINI_API_STATIC_IMPORT_REGEX =
  /\b(?:import|export)\s+(type\s+)?([^;'"]*?)\s+from\s+['"][^'"]*geminiApiService(?:\.(?:ts|tsx|js|jsx|mjs|cjs))?['"]/g;
const GEMINI_API_SIDE_EFFECT_IMPORT_REGEX =
  /\bimport\s+['"][^'"]*geminiApiService(?:\.(?:ts|tsx|js|jsx|mjs|cjs))?['"]/g;

function extractNamedValueSpecifiers(clause: string): {
  valid: boolean;
  valueNames: string[];
  reason?: string;
} {
  const trimmed = clause.trim();
  if (trimmed.includes('*')) {
    return { valid: false, valueNames: [], reason: '名前空間インポート（*）は禁止されています' };
  }
  const openBrace = trimmed.indexOf('{');
  const closeBrace = trimmed.lastIndexOf('}');
  if (openBrace === -1 || closeBrace === -1 || closeBrace < openBrace) {
    return { valid: false, valueNames: [], reason: 'デフォルトインポートまたは不正な形式は禁止されています' };
  }
  const beforeBrace = trimmed.slice(0, openBrace).trim();
  if (beforeBrace.length > 0) {
    return { valid: false, valueNames: [], reason: 'デフォルトインポートの併用は禁止されています' };
  }
  const inside = trimmed.slice(openBrace + 1, closeBrace);
  const valueNames: string[] = [];
  for (const rawPart of inside.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    if (part.startsWith('type ')) continue;
    const origName = part.split(/\s+as\s+/)[0]?.trim();
    if (origName) {
      valueNames.push(origName);
    }
  }
  return { valid: true, valueNames };
}

/**
 * 呼び出し元許可リスト（ファイル×シンボル単位）と参照形式を検査する
 */
export function checkGeminiApiCallerContent(
  content: string,
  normalizedRelPath: string
): string[] {
  if (normalizedRelPath === 'src/services/geminiApiService.ts') {
    return [];
  }

  const allowedSymbols = ALLOWED_GEMINI_API_CALLER_SYMBOLS.get(normalizedRelPath);
  const stripped = stripJsComments(content);
  const errors: string[] = [];

  const lineNumberAt = (offset: number): number =>
    stripped.slice(0, offset).split('\n').length;

  // 1. 動的 import() / require() は全面禁止（許可ファイル内も含む）
  GEMINI_API_DYNAMIC_OR_REQUIRE_REGEX.lastIndex = 0;
  let dynMatch: RegExpExecArray | null;
  while ((dynMatch = GEMINI_API_DYNAMIC_OR_REQUIRE_REGEX.exec(stripped)) !== null) {
    errors.push(
      `${normalizedRelPath}:${lineNumberAt(dynMatch.index)} は geminiApiService の動的 import / require を使用しています（許可リスト検証の迂回防止のため禁止）`
    );
  }

  // 2. 副作用 import
  GEMINI_API_SIDE_EFFECT_IMPORT_REGEX.lastIndex = 0;
  let sideMatch: RegExpExecArray | null;
  while ((sideMatch = GEMINI_API_SIDE_EFFECT_IMPORT_REGEX.exec(stripped)) !== null) {
    errors.push(
      `${normalizedRelPath}:${lineNumberAt(sideMatch.index)} は geminiApiService の副作用 import を使用しています`
    );
  }

  // 3. 静的 import / re-export
  GEMINI_API_STATIC_IMPORT_REGEX.lastIndex = 0;
  let staticMatch: RegExpExecArray | null;
  while ((staticMatch = GEMINI_API_STATIC_IMPORT_REGEX.exec(stripped)) !== null) {
    const lineNum = lineNumberAt(staticMatch.index);
    const isTypeOnly = Boolean(staticMatch[1]);
    const clause = staticMatch[2] ?? '';

    if (!allowedSymbols) {
      errors.push(
        `${normalizedRelPath}:${lineNum} は geminiApiService の呼び出し元許可リスト（ALLOWED_GEMINI_API_CALLER_SYMBOLS）に含まれていません`
      );
      continue;
    }

    if (isTypeOnly) {
      continue;
    }

    const parsed = extractNamedValueSpecifiers(clause);
    if (!parsed.valid) {
      errors.push(
        `${normalizedRelPath}:${lineNum} の geminiApiService import 形式は許可されていません（${parsed.reason ?? '不明'}）`
      );
      continue;
    }

    for (const symbol of parsed.valueNames) {
      if (!allowedSymbols.has(symbol)) {
        errors.push(
          `${normalizedRelPath}:${lineNum} は許可リスト外のシンボル '${symbol}' を参照しています`
        );
      }
    }
  }

  return errors;
}

/**
 * 4b. Gemini API 呼び出し元モジュール許可リスト検査（DEC-023 準拠）
 */
function verifyGeminiApiCallers(): void {
  console.log('--- 4b. Gemini API 呼び出し元許可リスト検査 ---');
  const projectRoot = process.cwd();
  const currentScriptPath = path.resolve(__filename);
  const targetDirs = ['src', 'functions', 'gas', 'public', 'scripts'].map((d) =>
    path.resolve(projectRoot, d)
  );
  const foundErrors: string[] = [];

  function checkFile(fullPath: string): void {
    if (path.resolve(fullPath) === currentScriptPath) {
      return;
    }
    if (!DIRECT_LLM_REPO_FILE_EXT_REGEX.test(path.basename(fullPath))) {
      return;
    }
    const normalizedRelPath = path.relative(projectRoot, fullPath).replace(/\\/g, '/');
    const content = fs.readFileSync(fullPath, 'utf8');
    foundErrors.push(...checkGeminiApiCallerContent(content, normalizedRelPath));
  }

  function scan(currentDir: string): void {
    if (!fs.existsSync(currentDir)) return;
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        scan(fullPath);
      } else if (entry.isFile()) {
        checkFile(fullPath);
      }
    }
  }

  for (const rootFile of listDirectLlmRepoRootFiles(projectRoot)) {
    checkFile(rootFile);
  }
  for (const dir of targetDirs) {
    scan(dir);
  }

  if (foundErrors.length > 0) {
    console.error('許可リスト外の geminiApiService 呼び出しが検出されました:');
    foundErrors.forEach((err) => console.error(`  - ${err}`));
    throw new Error(
      `[verify:data] Gemini API 呼び出し元許可リスト違反が ${foundErrors.length} 箇所で検出されました`
    );
  }

  console.log('✓ Gemini API 呼び出し元許可リスト検査完了: 許可外参照なし');
}

const GEMINI_API_ENDPOINT_REGEX = new RegExp(
  ['generativelanguage', 'googleapis', 'com'].join('\\.')
);

const ALWAYS_FORBIDDEN_LLM_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: 'OpenAI API Endpoint', regex: new RegExp(['api', 'openai', 'com'].join('\\.')) },
  { name: 'Anthropic API Endpoint', regex: new RegExp(['api', 'anthropic', 'com'].join('\\.')) },
  { name: 'Google Generative AI SDK', regex: new RegExp('@' + 'google/generative-ai') },
  { name: 'Google GenAI SDK', regex: new RegExp('@' + 'google/genai') },
  { name: 'Anthropic SDK', regex: new RegExp('@' + 'anthropic-ai') },
];

const FORBIDDEN_LLM_PACKAGES = [
  '@' + 'google/generative-ai',
  '@' + 'google/genai',
  'openai',
  '@' + 'anthropic-ai/sdk',
  '@' + 'anthropic-ai',
];

function isAllowedGeminiDistAsset(normalizedRelPath: string): boolean {
  return /^dist\/assets\/[^/]+\.js$/.test(normalizedRelPath);
}

export function checkDirectLlmApiContent(
  content: string,
  normalizedRelPath: string,
  mode: 'repo' | 'dist'
): { errors: string[]; matchedGeminiEndpoint: boolean } {
  const errors: string[] = [];
  const lines = content.split('\n');

  for (const pattern of ALWAYS_FORBIDDEN_LLM_PATTERNS) {
    if (pattern.regex.test(content)) {
      const matchingLineIdx = lines.findIndex((l) => pattern.regex.test(l));
      const lineInfo = matchingLineIdx !== -1 ? `:${matchingLineIdx + 1}` : '';
      errors.push(
        `${normalizedRelPath}${lineInfo} に禁止対象の外部 LLM API / SDK 参照 '${pattern.name}' が含まれています`
      );
    }
  }

  const matchedGeminiEndpoint = GEMINI_API_ENDPOINT_REGEX.test(content);
  if (matchedGeminiEndpoint) {
    const isAllowed =
      mode === 'repo'
        ? ALLOWED_GEMINI_API_SOURCE_FILES.has(normalizedRelPath)
        : isAllowedGeminiDistAsset(normalizedRelPath);
    if (!isAllowed) {
      const matchingLineIdx = lines.findIndex((l) => GEMINI_API_ENDPOINT_REGEX.test(l));
      const lineInfo = matchingLineIdx !== -1 ? `:${matchingLineIdx + 1}` : '';
      errors.push(
        `${normalizedRelPath}${lineInfo} に許可リスト外の Gemini API エンドポイント参照が含まれています`
      );
    }
  }

  return { errors, matchedGeminiEndpoint };
}

export const DIRECT_LLM_REPO_FILE_EXT_REGEX = /\.(ts|tsx|js|jsx|gs|mjs|cjs|html)$/;

/**
 * リポジトリ直下に置かれた LLM API 検査対象ファイル（設定ファイル・index.html 等）を列挙する
 */
export function listDirectLlmRepoRootFiles(projectRoot: string): string[] {
  if (!fs.existsSync(projectRoot)) return [];
  return fs
    .readdirSync(projectRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && DIRECT_LLM_REPO_FILE_EXT_REGEX.test(entry.name))
    .map((entry) => path.join(projectRoot, entry.name))
    .sort();
}

/**
 * 4. 外部 LLM API 直呼び出し制限検査（AGENTS.md §1 準拠）
 * - functions/api/gemini.ts のみ Gemini REST API 参照を許可（ブラウザ側 src/ および dist/ は 0 件）
 * - それ以外のファイル（リポジトリ直下設定ファイル・index.html・src/, functions/, gas/, public/, scripts/ 等）、他社 LLM API、全 LLM SDK パッケージを禁止
 */
function verifyNoDirectLlmApi(scanRootSubdir?: string): void {
  const mode: 'repo' | 'dist' = scanRootSubdir ? 'dist' : 'repo';
  const label = mode === 'dist' ? 'dist/ 対象' : 'ソース・設定・スクリプト対象';
  console.log(`--- 4. 外部 LLM API 直呼び出し制限検査 (${label}) ---`);
  const projectRoot = process.cwd();
  const currentScriptPath = path.resolve(__filename);
  const targetDirs = scanRootSubdir
    ? [path.resolve(projectRoot, scanRootSubdir)]
    : ['src', 'functions', 'gas', 'public', 'scripts'].map((d) => path.resolve(projectRoot, d));

  const foundErrors: string[] = [];
  const geminiDistMatchedFiles: string[] = [];

  function checkFile(fullPath: string): void {
    if (path.resolve(fullPath) === currentScriptPath) {
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const isTargetExt = scanRootSubdir
      ? !BINARY_EXTENSIONS.has(ext)
      : DIRECT_LLM_REPO_FILE_EXT_REGEX.test(path.basename(fullPath));
    if (!isTargetExt) {
      return;
    }
    const normalizedRelPath = path.relative(projectRoot, fullPath).replace(/\\/g, '/');
    const content = fs.readFileSync(fullPath, 'utf8');
    const res = checkDirectLlmApiContent(content, normalizedRelPath, mode);
    foundErrors.push(...res.errors);
    if (
      mode === 'dist' &&
      res.matchedGeminiEndpoint &&
      isAllowedGeminiDistAsset(normalizedRelPath)
    ) {
      geminiDistMatchedFiles.push(normalizedRelPath);
    }
  }

  function scan(currentDir: string): void {
    if (!fs.existsSync(currentDir)) return;
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        scan(fullPath);
      } else if (entry.isFile()) {
        checkFile(fullPath);
      }
    }
  }

  if (!scanRootSubdir) {
    for (const rootFile of listDirectLlmRepoRootFiles(projectRoot)) {
      checkFile(rootFile);
    }
  }

  for (const dir of targetDirs) {
    scan(dir);
  }

  if (mode === 'dist' && geminiDistMatchedFiles.length > MAX_ALLOWED_GEMINI_DIST_FILES) {
    foundErrors.push(
      `dist/assets/*.js 内で Gemini API エンドポイント参照が上限 (${MAX_ALLOWED_GEMINI_DIST_FILES} ファイル) を超えています: ${geminiDistMatchedFiles.join(', ')}`
    );
  }

  if (!scanRootSubdir) {
    const packageJsonPath = path.resolve(projectRoot, 'package.json');
    if (fs.existsSync(packageJsonPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as Record<string, unknown>;
        const depSections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
        for (const section of depSections) {
          if (typeof pkg[section] === 'object' && pkg[section] !== null) {
            const deps = Object.keys(pkg[section] as Record<string, unknown>);
            for (const dep of deps) {
              for (const forbiddenPkg of FORBIDDEN_LLM_PACKAGES) {
                if (dep === forbiddenPkg || dep.startsWith(forbiddenPkg + '/')) {
                  foundErrors.push(`package.json の ${section} に禁止対象の LLM SDK '${dep}' が含まれています`);
                }
              }
            }
          }
        }
      } catch (err) {
        foundErrors.push(`package.json の読み込み・構文解析に失敗しました: ${String(err)}`);
      }
    }
  }

  if (foundErrors.length > 0) {
    console.error('許可リスト外の外部 LLM API 呼び出し・SDK 参照が検出されました:');
    foundErrors.forEach((err) => console.error(`  - ${err}`));
    throw new Error(`[verify:data] 外部 LLM API / SDK 違反が ${foundErrors.length} 箇所で検出されました`);
  }

  console.log(
    mode === 'dist'
      ? `✓ 外部 LLM API 制限検査完了 (${label}): 許可範囲内 (Gemini 参照ファイル数: ${geminiDistMatchedFiles.length})`
      : `✓ 外部 LLM API 制限検査完了 (${label}): 許可ファイル外参照・SDK 参照なし`
  );
}

/**
 * 5. 秘密情報（合言葉・実デプロイURL・APIキー）および他アプリ識別子の混入防止検査
 */
export function checkSecretOrCrossAppContent(
  content: string,
  normalizedRelPath: string,
  mode: 'repo' | 'dist'
): string[] {
  const isDocPath = (relPath: string): boolean =>
    mode === 'repo' &&
    (relPath === 'AGENTS.md' ||
      relPath === 'README.md' ||
      relPath.startsWith('docs/'));

  const forbiddenPatterns: Array<{
    name: string;
    regex: RegExp;
    isForbiddenForFile: (relPath: string) => boolean;
  }> = [
    {
      name: '実 GAS デプロイ URL (script.google.com/macros/s/.../exec)',
      regex: new RegExp(['https?:\\/\\/script', 'google', 'com\\/macros\\/s\\/[A-Za-z0-9_-]{10,}'].join('\\.')),
      isForbiddenForFile: () => true,
    },
    {
      name: 'クライアント埋め込み GAS 環境変数 (VITE_GAS_*)',
      regex: /VITE_GAS_/i,
      isForbiddenForFile: (relPath) => !isDocPath(relPath),
    },
    {
      name: 'クライアント埋め込み Gemini 環境変数 (VITE_GEMINI_*)',
      regex: /VITE_GEMINI_/i,
      isForbiddenForFile: (relPath) => !isDocPath(relPath),
    },
    {
      name: 'Google API キー形式 (AIza...)',
      regex: new RegExp(['AI', 'za', '[0-9A-Za-z_-]{35}'].join('')),
      isForbiddenForFile: () => true,
    },
    {
      name: 'Smart Closet リソース識別子 (smart-closet / smart_closet / smartcloset / SMART_CLOSET)',
      regex: new RegExp(['smart', 'closet'].join('[-_]?'), 'i'),
      isForbiddenForFile: () => true,
    },
    {
      name: 'Smart Closet 言及 (コード・設定・テスト・CI・ビルド成果物への混入)',
      regex: new RegExp(['smart', 'closet'].join('\\s+'), 'i'),
      isForbiddenForFile: (relPath) => !isDocPath(relPath),
    },
  ];

  const foundErrors: string[] = [];
  const lines = content.split('\n');
  lines.forEach((line, index) => {
    for (const pattern of forbiddenPatterns) {
      if (pattern.isForbiddenForFile(normalizedRelPath) && pattern.regex.test(line)) {
        const preview = line.length > 200 ? `${line.slice(0, 200)}...` : line.trim();
        foundErrors.push(
          `${normalizedRelPath}:${index + 1} に禁止パターン '${pattern.name}' が含まれています: ${preview}`
        );
      }
    }
  });

  return foundErrors;
}

function verifyNoSecretsOrCrossAppIdentifiers(mode: 'repo' | 'dist'): void {
  const label = mode === 'dist' ? 'dist/ 成果物対象' : 'リポジトリ全域対象';
  console.log(`--- 5. 秘密情報・他アプリ識別子混入防止検査 (${label}) ---`);
  const projectRoot = process.cwd();
  const currentScriptPath = path.resolve(__filename);

  const ignoredDirs = new Set(
    mode === 'dist'
      ? ['node_modules', '.git', '.gemini']
      : ['node_modules', '.git', 'dist', '.gemini']
  );

  const foundErrors: string[] = [];

  function checkContent(filePath: string): void {
    if (!fs.existsSync(filePath)) return;
    const normalizedRelPath = path.relative(projectRoot, filePath).replace(/\\/g, '/');
    const ext = path.extname(filePath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      return;
    }

    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      return;
    }

    foundErrors.push(...checkSecretOrCrossAppContent(content, normalizedRelPath, mode));
  }

  function scan(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const normalizedRelPath = path.relative(projectRoot, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        const isExcludedRepoOutput =
          mode === 'repo' && ROOT_GITIGNORED_OUTPUT_DIRS.has(normalizedRelPath);
        if (!ignoredDirs.has(entry.name) && !isExcludedRepoOutput) {
          scan(fullPath);
        }
      } else if (entry.isFile()) {
        if (path.resolve(fullPath) === currentScriptPath) {
          continue;
        }
        checkContent(fullPath);
      }
    }
  }

  const startDir = mode === 'dist' ? path.resolve(projectRoot, 'dist') : projectRoot;
  if (mode === 'dist') {
    assert(fs.existsSync(startDir), 'dist/ ディレクトリが存在しません（先にビルドを実行してください）');
  }
  scan(startDir);

  if (foundErrors.length > 0) {
    console.error(`秘密情報または他アプリ識別子の混入が検出されました (${label}):`);
    foundErrors.forEach((err) => console.error(`  - ${err}`));
    throw new Error(
      `[verify:data] 秘密情報・他アプリ識別子が ${foundErrors.length} 箇所で検出されました`
    );
  }

  console.log(`✓ 秘密情報・他アプリ識別子混入防止検査完了 (${label}): 混入なし`);
}

/**
 * JavaScript / GAS ソースから文字列リテラル外のコメント（// および /* ... *\/）を除去する
 * 行境界を保つため、改行以外のコメント文字は空白に置換する
 */
export function stripJsComments(source: string): string {
  let result = '';
  let i = 0;
  let quote: "'" | '"' | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        result += ch;
      } else {
        result += ' ';
      }
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        result += '  ';
        i += 2;
      } else {
        result += ch === '\n' || ch === '\r' ? ch : ' ';
        i += 1;
      }
      continue;
    }

    if (quote !== null) {
      result += ch;
      if (ch === '\\' && i + 1 < source.length) {
        result += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      result += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      result += '  ';
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      result += '  ';
      i += 2;
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

export function parseGasStringArrayConstant(gasSource: string, varName: string): string[] {
  const strippedSource = stripJsComments(gasSource);
  const regex = new RegExp(`^\\s*var\\s+${varName}\\s*=\\s*\\[([\\s\\S]*?)\\];`, 'm');
  const match = strippedSource.match(regex);
  assert(match !== null && match[1] !== undefined, `gas/Code.gs に ${varName} 定義が見つかりません`);

  return Array.from(match[1].matchAll(/'([^']+)'|"([^"]+)"/g)).map(
    (m) => m[1] ?? m[2] ?? ''
  );
}

/**
 * 6. gas/Code.gs ソース内の VALID_CATEGORIES / VALID_STATUSES と src/types/sake.ts の完全一致検査
 */
export function verifyGasSchemaConstantsAlignmentFromSource(gasSource: string): {
  categoryCount: number;
  statusCount: number;
} {
  const gasCategories = parseGasStringArrayConstant(gasSource, 'VALID_CATEGORIES');
  assert(
    gasCategories.length === SAKE_CATEGORIES.length,
    `gas/Code.gs の VALID_CATEGORIES 件数 (${gasCategories.length}) が SAKE_CATEGORIES (${SAKE_CATEGORIES.length}) と一致しません`
  );
  for (let i = 0; i < SAKE_CATEGORIES.length; i++) {
    assert(
      gasCategories[i] === SAKE_CATEGORIES[i],
      `gas/Code.gs の VALID_CATEGORIES[${i}] ('${String(gasCategories[i])}') が SAKE_CATEGORIES[${i}] ('${SAKE_CATEGORIES[i]}') と一致しません`
    );
  }

  const gasStatuses = parseGasStringArrayConstant(gasSource, 'VALID_STATUSES');
  assert(
    gasStatuses.length === BOTTLE_STATUSES.length,
    `gas/Code.gs の VALID_STATUSES 件数 (${gasStatuses.length}) が BOTTLE_STATUSES (${BOTTLE_STATUSES.length}) と一致しません`
  );
  for (let i = 0; i < BOTTLE_STATUSES.length; i++) {
    assert(
      gasStatuses[i] === BOTTLE_STATUSES[i],
      `gas/Code.gs の VALID_STATUSES[${i}] ('${String(gasStatuses[i])}') が BOTTLE_STATUSES[${i}] ('${BOTTLE_STATUSES[i]}') と一致しません`
    );
  }

  return {
    categoryCount: gasCategories.length,
    statusCount: gasStatuses.length,
  };
}

/**
 * 6. gas/Code.gs の VALID_CATEGORIES / VALID_STATUSES と src/types/sake.ts の完全一致検査
 */
function verifyGasSchemaConstantsAlignment(): void {
  console.log('--- 6. GAS VALID_CATEGORIES / VALID_STATUSES 一致検査 ---');
  const gasPath = path.resolve(process.cwd(), 'gas', 'Code.gs');
  assert(fs.existsSync(gasPath), 'gas/Code.gs が見つかりません');

  const gasSource = fs.readFileSync(gasPath, 'utf8');
  const { categoryCount, statusCount } = verifyGasSchemaConstantsAlignmentFromSource(gasSource);

  console.log(
    `✓ GAS 定数一致検査完了: VALID_CATEGORIES ${categoryCount}種・VALID_STATUSES ${statusCount}種 完全一致`
  );
}

/**
 * 7. Cloudflare Pages _headers のパースおよび必須セキュリティ・キャッシュヘッダ検査
 */
export function parsePagesHeaders(content: string): Map<string, Map<string, string>> {
  const routes = new Map<string, Map<string, string>>();
  let currentRoute: string | null = null;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (!/^\s/.test(rawLine)) {
      currentRoute = trimmed;
      if (!routes.has(currentRoute)) {
        routes.set(currentRoute, new Map<string, string>());
      }
      continue;
    }

    assert(currentRoute !== null, `_headers ${i + 1}行目: ルート指定の前にヘッダ行が存在します`);
    const colonIdx = trimmed.indexOf(':');
    assert(colonIdx > 0, `_headers ${i + 1}行目: 'Header: value' 形式ではありません`);

    const headerName = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const headerValue = trimmed.slice(colonIdx + 1).trim();
    routes.get(currentRoute)!.set(headerName, headerValue);
  }

  return routes;
}

function hasCacheControlDirective(headerValue: string | undefined, directive: string): boolean {
  if (!headerValue) {
    return false;
  }
  return headerValue
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .includes(directive.toLowerCase());
}

export function verifySecurityHeadersContent(content: string, label = '_headers'): void {
  const routes = parsePagesHeaders(content);

  const globalHeaders = routes.get('/*');
  assert(globalHeaders !== undefined, `${label}: グローバルルート '/*' の定義がありません`);

  const requiredGlobalHeaders: Array<{ name: string; expected: string }> = [
    { name: 'x-content-type-options', expected: 'nosniff' },
    { name: 'x-frame-options', expected: 'DENY' },
    { name: 'referrer-policy', expected: 'strict-origin-when-cross-origin' },
    { name: 'permissions-policy', expected: 'camera=(), microphone=(), geolocation=()' },
  ];

  for (const req of requiredGlobalHeaders) {
    const actual = globalHeaders.get(req.name);
    assert(
      actual === req.expected,
      `${label}: '/*' の '${req.name}' が期待値 '${req.expected}' と一致しません (実際値: '${String(actual)}')`
    );
  }

  const syncConfigHeaders = routes.get('/api/sync-config');
  assert(syncConfigHeaders !== undefined, `${label}: '/api/sync-config' の定義がありません`);
  assert(
    hasCacheControlDirective(syncConfigHeaders.get('cache-control'), 'no-store'),
    `${label}: '/api/sync-config' の Cache-Control に 'no-store' が含まれていません`
  );

  const geminiProxyHeaders = routes.get('/api/gemini');
  assert(geminiProxyHeaders !== undefined, `${label}: '/api/gemini' の定義がありません`);
  assert(
    hasCacheControlDirective(geminiProxyHeaders.get('cache-control'), 'no-store'),
    `${label}: '/api/gemini' の Cache-Control に 'no-store' が含まれていません`
  );

  for (const noCacheRoute of ['/sw.js', '/manifest.webmanifest', '/index.html', '/']) {
    const routeHeaders = routes.get(noCacheRoute);
    assert(routeHeaders !== undefined, `${label}: '${noCacheRoute}' の定義がありません`);
    assert(
      hasCacheControlDirective(routeHeaders.get('cache-control'), 'no-cache'),
      `${label}: '${noCacheRoute}' の Cache-Control に 'no-cache' が含まれていません`
    );
  }
}

function verifySecurityHeadersFile(relativePath: string): void {
  console.log(`--- 7. セキュリティヘッダ検査 (${relativePath}) ---`);
  const fullPath = path.resolve(process.cwd(), relativePath);
  assert(fs.existsSync(fullPath), `${relativePath} が見つかりません`);
  const content = fs.readFileSync(fullPath, 'utf8');
  verifySecurityHeadersContent(content, relativePath);
  console.log(`✓ セキュリティヘッダ検査完了 (${relativePath}): 必須ヘッダ・キャッシュ制御一致`);
}

function main(): void {
  const isDistMode = process.argv.includes('--dist');
  try {
    if (isDistMode) {
      verifyNoRealPhotosOrData('dist');
      verifyNoDirectLlmApi('dist');
      verifyNoSecretsOrCrossAppIdentifiers('dist');
      verifySecurityHeadersFile('dist/_headers');
      console.log('\n[verify:dist] ビルド成果物 (dist/) の全検証に成功しました (exit 0)');
    } else {
      verifySampleData();
      verifyNoForbiddenComments();
      verifyNoRealPhotosOrData();
      verifyNoDirectLlmApi();
      verifyGeminiApiCallers();
      verifyNoSecretsOrCrossAppIdentifiers('repo');
      verifyGasSchemaConstantsAlignment();
      verifySecurityHeadersFile('public/_headers');
      console.log('\n[verify:data] 全ての検証に成功しました (exit 0)');
    }
    process.exit(0);
  } catch (error) {
    console.error('\n' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}

const entryPath = process.argv[1];
const isDirectExecution =
  typeof entryPath === 'string' &&
  fs.existsSync(entryPath) &&
  fs.realpathSync(entryPath) === fs.realpathSync(__filename);

if (isDirectExecution) {
  main();
}

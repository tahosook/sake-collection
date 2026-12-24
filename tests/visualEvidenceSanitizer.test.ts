import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

const WORKFLOW_PATH = path.resolve(process.cwd(), '.github/workflows/visual-evidence.yml');
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

interface SanitizerParams {
  artifactDir: string;
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  runId: number | string;
}

interface StickyCommentResult {
  posted: boolean;
  skippedReason?: string;
}

interface FakeGitHubClient {
  paginate: (fn: unknown, params: Record<string, unknown>) => Promise<Array<{ id: number; body?: string }>>;
  rest: {
    issues: {
      listComments: unknown;
      updateComment: (params: Record<string, unknown>) => Promise<void>;
      createComment: (params: Record<string, unknown>) => Promise<void>;
    };
  };
}

interface PostCommentParams {
  github: FakeGitHubClient;
  core: { info: (message: string) => void };
  owner: string;
  repo: string;
  prNumber: number;
  body: string;
}

interface LoadedWorkflowHelpers {
  sanitizeManifestAndBuildComment: (params: SanitizerParams) => string;
  postStickyPrComment: (params: PostCommentParams) => Promise<StickyCommentResult>;
}

const DEPENDABOT_CONFIG_PATH = path.resolve(process.cwd(), '.github/dependabot.yml');
const VERIFY_WORKFLOW_PATH = path.resolve(process.cwd(), '.github/workflows/verify.yml');

function loadWorkflowHelpers(): LoadedWorkflowHelpers {
  const workflowSource = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const startMarker = '// BEGIN_VISUAL_EVIDENCE_SANITIZER';
  const endMarker = '// END_VISUAL_EVIDENCE_SANITIZER';
  const startIdx = workflowSource.indexOf(startMarker);
  const endIdx = workflowSource.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error('Sanitizer block markers not found in visual-evidence.yml');
  }

  const rawBlock = workflowSource.slice(startIdx + startMarker.length, endIdx);
  const lines = rawBlock.split('\n');
  const nonEmptyIndents = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => line.match(/^\s*/)?.[0].length ?? 0);
  const minIndent = nonEmptyIndents.length > 0 ? Math.min(...nonEmptyIndents) : 0;
  const dedented = lines.map((line) => line.slice(minIndent)).join('\n');

  const script = new vm.Script(
    `${dedented}\nmodule.exports = { sanitizeManifestAndBuildComment, postStickyPrComment };`
  );
  const sandbox = {
    fs,
    path,
    Buffer,
    Set,
    module: { exports: {} as Partial<LoadedWorkflowHelpers> },
  };
  script.runInNewContext(sandbox);
  if (
    typeof sandbox.module.exports.sanitizeManifestAndBuildComment !== 'function' ||
    typeof sandbox.module.exports.postStickyPrComment !== 'function'
  ) {
    throw new Error('Workflow helpers were not exported');
  }
  return {
    sanitizeManifestAndBuildComment: sandbox.module.exports.sanitizeManifestAndBuildComment,
    postStickyPrComment: sandbox.module.exports.postStickyPrComment,
  };
}

function loadWorkflowSanitizer(): (params: SanitizerParams) => string {
  return loadWorkflowHelpers().sanitizeManifestAndBuildComment;
}

function createValidArtifactDir(
  manifestOverrides: Record<string, unknown> = {},
  entryOverrides: Record<string, unknown> = {},
  pngBytes: Buffer = PNG_HEADER
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sake-visual-evidence-test-'));
  const fileName =
    typeof entryOverrides.fileName === 'string'
      ? entryOverrides.fileName
      : 'inventory-empty-mobile-390x844.png';

  fs.writeFileSync(path.join(dir, 'inventory-empty-mobile-390x844.png'), pngBytes);

  const entry = {
    screenId: 'inventory-empty',
    viewport: 'mobile-390x844',
    fileName,
    status: 'captured',
    width: 390,
    height: 844,
    byteSize: pngBytes.length,
    ...entryOverrides,
  };

  const manifest = {
    schemaVersion: 1,
    generatedAt: '2026-12-18T14:00:00.000Z',
    entries: [entry],
    ...manifestOverrides,
  };

  fs.writeFileSync(path.join(dir, 'evidence-manifest.json'), JSON.stringify(manifest), 'utf8');
  return dir;
}

describe('visual-evidence ワークフロー境界・許可リスト無害化', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('ワークフローが 1 ワークフロー 2 ジョブ分離（capture=contents:read / comment=pull-requests:write・非checkout・同一リポPR限定）になっていること', () => {
    const workflow = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    expect(workflow).toMatch(/^permissions:\s*\{\s*\}\s*$/m);

    const captureSectionMatch = workflow.match(/ {2}capture:\n([\s\S]*?)\n {2}comment:\n([\s\S]*)$/);
    expect(captureSectionMatch).not.toBeNull();
    const captureSection = captureSectionMatch?.[1] ?? '';
    const commentSection = captureSectionMatch?.[2] ?? '';

    expect(captureSection).toContain('contents: read');
    expect(captureSection).toContain('persist-credentials: false');
    expect(captureSection).not.toContain('pull-requests: write');

    expect(commentSection).toContain('needs: capture');
    expect(commentSection).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(commentSection).toContain('pull-requests: write');
    expect(commentSection).not.toContain('actions/checkout');
    expect(commentSection).toContain('await core.summary.addRaw(body).write();');
    expect(workflow).toContain('concurrency:');
    expect(workflow).toContain('cancel-in-progress: true');

    const verifyWorkflow = fs.readFileSync(VERIFY_WORKFLOW_PATH, 'utf8');
    expect(verifyWorkflow).toContain('concurrency:');
    expect(verifyWorkflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });

  it('verify ワークフローが最小権限（permissions: {} / contents: read・write 権限なし）と persist-credentials: false を明示していること', () => {
    const verifyWorkflow = fs.readFileSync(VERIFY_WORKFLOW_PATH, 'utf8');
    expect(verifyWorkflow).toMatch(/^permissions:\s*\{\s*\}\s*$/m);

    const verifyJobMatch = verifyWorkflow.match(/ {2}verify:\n([\s\S]*)$/);
    expect(verifyJobMatch).not.toBeNull();
    const verifyJobSection = verifyJobMatch?.[1] ?? '';

    expect(verifyJobSection).toMatch(/^ {4}permissions:\s*\n {6}contents:\s*read\s*$/m);
    expect(verifyJobSection).not.toMatch(/:\s*write\b/);
    expect(verifyJobSection).toMatch(
      /uses:\s*actions\/checkout@[^\s]+\s*\n {8}with:\s*\n {10}persist-credentials:\s*false\b/
    );
  });

  it('postStickyPrComment が通常時に新規作成・更新を行い、read-only token 起因の HTTP 403 のみスキップしてその他 403・エラーを再送出すること', async () => {
    const { postStickyPrComment } = loadWorkflowHelpers();
    const infoLogs: string[] = [];
    const core = { info: (msg: string) => { infoLogs.push(msg); } };

    // 新規作成
    const created: Array<Record<string, unknown>> = [];
    const updated: Array<Record<string, unknown>> = [];
    const createResult = await postStickyPrComment({
      github: {
        paginate: async () => [],
        rest: {
          issues: {
            listComments: {},
            updateComment: async (params) => { updated.push(params); },
            createComment: async (params) => { created.push(params); },
          },
        },
      },
      core,
      owner: 'tahosook',
      repo: 'sake-collection',
      prNumber: 111,
      body: '<!-- sake-collection-visual-evidence -->\nbody',
    });
    expect(createResult).toEqual({ posted: true });
    expect(created).toHaveLength(1);
    expect(updated).toHaveLength(0);

    // 既存マーカー更新
    const updatedOnly: Array<Record<string, unknown>> = [];
    const createdOnUpdate: Array<Record<string, unknown>> = [];
    const updateResult = await postStickyPrComment({
      github: {
        paginate: async () => [{ id: 42, body: '<!-- sake-collection-visual-evidence -->\nold' }],
        rest: {
          issues: {
            listComments: {},
            updateComment: async (params) => { updatedOnly.push(params); },
            createComment: async (params) => { createdOnUpdate.push(params); },
          },
        },
      },
      core,
      owner: 'tahosook',
      repo: 'sake-collection',
      prNumber: 111,
      body: '<!-- sake-collection-visual-evidence -->\nnew',
    });
    expect(updateResult).toEqual({ posted: true });
    expect(updatedOnly).toHaveLength(1);
    expect(updatedOnly[0]?.comment_id).toBe(42);
    expect(createdOnUpdate).toHaveLength(0);

    // read-only GITHUB_TOKEN 起因の HTTP 403（Dependabot 初回 PR 等）はスキップして正常終了
    const readOnlyForbiddenErrors = [
      Object.assign(new Error('Resource not accessible by integration'), { status: 403 }),
      Object.assign(
        new Error('Resource not accessible by integration - https://docs.github.com/rest/issues/comments#create-an-issue-comment'),
        { status: 403 }
      ),
      Object.assign(new Error('Request failed with status code 403'), {
        status: 403,
        response: { data: { message: 'Resource not accessible by integration' } },
      }),
      Object.assign(
        new Error('Resource not accessible by integration - https://docs.github.com/rest/issues/comments#update-an-issue-comment'),
        {
          status: 403,
          response: { data: { message: 'Resource not accessible by integration' } },
        }
      ),
    ];

    for (const err of readOnlyForbiddenErrors) {
      infoLogs.length = 0;
      const forbiddenResult = await postStickyPrComment({
        github: {
          paginate: async () => {
            throw err;
          },
          rest: {
            issues: {
              listComments: {},
              updateComment: async () => {},
              createComment: async () => {},
            },
          },
        },
        core,
        owner: 'tahosook',
        repo: 'sake-collection',
        prNumber: 111,
        body: '<!-- sake-collection-visual-evidence -->\nbody',
      });
      expect(forbiddenResult).toEqual({ posted: false, skippedReason: 'forbidden' });
      expect(infoLogs.some((m) => m.includes('Resource not accessible by integration'))).toBe(true);
    }

    // read-only token 起因以外の HTTP 403（rate limit / abuse / その他）は fail-closed で再送出
    const nonReadOnlyForbiddenErrors = [
      Object.assign(new Error('API rate limit exceeded for installation'), {
        status: 403,
        response: { data: { message: 'API rate limit exceeded for installation' } },
      }),
      Object.assign(new Error('You have exceeded a secondary rate limit.'), { status: 403 }),
      Object.assign(new Error('Forbidden'), { status: 403 }),
      Object.assign(new Error('Resource not accessible by integration'), {
        status: 403,
        response: { data: { message: 'API rate limit exceeded' } },
      }),
      Object.assign(new Error('Resource not accessible by integration (unexpected)'), {
        status: 403,
      }),
    ];

    for (const err of nonReadOnlyForbiddenErrors) {
      await expect(
        postStickyPrComment({
          github: {
            paginate: async () => {
              throw err;
            },
            rest: {
              issues: {
                listComments: {},
                updateComment: async () => {},
                createComment: async () => {},
              },
            },
          },
          core,
          owner: 'tahosook',
          repo: 'sake-collection',
          prNumber: 111,
          body: '<!-- sake-collection-visual-evidence -->\nbody',
        })
      ).rejects.toThrow(err.message);
    }

    // HTTP 403 以外は握りつぶさず再送出
    for (const status of [422, 500]) {
      await expect(
        postStickyPrComment({
          github: {
            paginate: async () => {
              const err = Object.assign(new Error(`API error ${status}`), { status });
              throw err;
            },
            rest: {
              issues: {
                listComments: {},
                updateComment: async () => {},
                createComment: async () => {},
              },
            },
          },
          core,
          owner: 'tahosook',
          repo: 'sake-collection',
          prNumber: 111,
          body: '<!-- sake-collection-visual-evidence -->\nbody',
        })
      ).rejects.toThrow(`API error ${status}`);
    }
  });

  it('Dependabot 設定が npm / github-actions の週次スケジュール（月曜 08:00 / 08:15 Asia/Tokyo）および TypeScript major ignore を含むこと', () => {
    const config = fs.readFileSync(DEPENDABOT_CONFIG_PATH, 'utf8');
    expect(config).toContain('version: 2');
    expect(config).toContain('package-ecosystem: "npm"');
    expect(config).toContain('package-ecosystem: "github-actions"');
    expect(config.match(/interval:\s*"weekly"/g)).toHaveLength(2);
    expect(config).toMatch(/dependency-name:\s*"typescript"[\s\S]*?version-update:semver-major/);

    const [npmSection = '', githubActionsSection = ''] = config.split(
      /^\s*-\s*package-ecosystem:\s*"github-actions"\s*$/m
    );
    expect(npmSection).toMatch(
      /package-ecosystem:\s*"npm"[\s\S]*?schedule:\s*\n\s*interval:\s*"weekly"\s*\n\s*day:\s*"monday"\s*\n\s*time:\s*"08:00"\s*\n\s*timezone:\s*"Asia\/Tokyo"/
    );
    expect(githubActionsSection).toMatch(
      /schedule:\s*\n\s*interval:\s*"weekly"\s*\n\s*day:\s*"monday"\s*\n\s*time:\s*"08:15"\s*\n\s*timezone:\s*"Asia\/Tokyo"/
    );
  });

  it('妥当なマニフェストと PNG から固定マーカー付きの安全な PR コメントを生成すること', () => {
    const sanitize = loadWorkflowSanitizer();
    const dir = createValidArtifactDir();
    tempDirs.push(dir);

    const body = sanitize({
      artifactDir: dir,
      owner: 'tahosook',
      repo: 'sake-collection',
      prNumber: 108,
      headSha: 'abcdef1234567890',
      runId: '123456789',
    });

    expect(body).toContain('<!-- sake-collection-visual-evidence -->');
    expect(body).toContain('`abcdef1`');
    expect(body).toContain('https://github.com/tahosook/sake-collection/actions/runs/123456789');
    expect(body).toContain('| 空コレクション初期画面 | モバイル (390x844) | `inventory-empty-mobile-390x844.png` | 390x844 | 10 B | 撮影済 |');
  });

  it('許可リスト外の screenId・viewport・status を拒否すること', () => {
    const sanitize = loadWorkflowSanitizer();

    for (const badEntry of [
      { screenId: 'unknown-screen', fileName: 'unknown-screen-mobile-390x844.png' },
      { viewport: 'tablet-768x1024', fileName: 'inventory-empty-tablet-768x1024.png' },
      { status: 'skipped' },
    ]) {
      const dir = createValidArtifactDir({}, badEntry);
      tempDirs.push(dir);
      expect(() =>
        sanitize({
          artifactDir: dir,
          owner: 'tahosook',
          repo: 'sake-collection',
          prNumber: 108,
          headSha: 'abcdef1',
          runId: 1,
        })
      ).toThrow();
    }
  });

  it('パストラバーサルや Markdown 構文文字を含む fileName および自由記述フィールドを拒否すること', () => {
    const sanitize = loadWorkflowSanitizer();

    for (const badEntry of [
      { fileName: '../evil.png' },
      { fileName: '[click](https://evil.invalid).png' },
      { fileName: 'inventory-empty-desktop-1280x800.png' }, // screenId/viewport と不一致
      { error: 'free text must not pass' },
      { note: 'arbitrary markdown [x](y)' },
    ]) {
      const dir = createValidArtifactDir({}, badEntry);
      tempDirs.push(dir);
      expect(() =>
        sanitize({
          artifactDir: dir,
          owner: 'tahosook',
          repo: 'sake-collection',
          prNumber: 108,
          headSha: 'abcdef1',
          runId: 1,
        })
      ).toThrow();
    }
  });

  it('PNG シグネチャ不正・サイズ不一致・シンボリックリンク・重複エントリを拒否すること', () => {
    const sanitize = loadWorkflowSanitizer();

    // 非 PNG ファイル
    const badPngDir = createValidArtifactDir({}, {}, Buffer.from('not-a-png-file'));
    tempDirs.push(badPngDir);
    expect(() =>
      sanitize({
        artifactDir: badPngDir,
        owner: 'tahosook',
        repo: 'sake-collection',
        prNumber: 108,
        headSha: 'abcdef1',
        runId: 1,
      })
    ).toThrow(/signature/i);

    // byteSize 不一致
    const mismatchDir = createValidArtifactDir({}, { byteSize: PNG_HEADER.length + 1 });
    tempDirs.push(mismatchDir);
    expect(() =>
      sanitize({
        artifactDir: mismatchDir,
        owner: 'tahosook',
        repo: 'sake-collection',
        prNumber: 108,
        headSha: 'abcdef1',
        runId: 1,
      })
    ).toThrow(/byte size/i);

    // シンボリックリンク
    const symlinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sake-visual-symlink-'));
    tempDirs.push(symlinkDir);
    const targetPng = path.join(symlinkDir, 'target.png');
    fs.writeFileSync(targetPng, PNG_HEADER);
    fs.symlinkSync(targetPng, path.join(symlinkDir, 'inventory-empty-mobile-390x844.png'));
    fs.writeFileSync(
      path.join(symlinkDir, 'evidence-manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-12-18T14:00:00.000Z',
        entries: [
          {
            screenId: 'inventory-empty',
            viewport: 'mobile-390x844',
            fileName: 'inventory-empty-mobile-390x844.png',
            status: 'captured',
            width: 390,
            height: 844,
            byteSize: PNG_HEADER.length,
          },
        ],
      }),
      'utf8'
    );
    expect(() =>
      sanitize({
        artifactDir: symlinkDir,
        owner: 'tahosook',
        repo: 'sake-collection',
        prNumber: 108,
        headSha: 'abcdef1',
        runId: 1,
      })
    ).toThrow(/regular file/i);

    // 重複エントリ
    const dupDir = createValidArtifactDir({
      entries: [
        {
          screenId: 'inventory-empty',
          viewport: 'mobile-390x844',
          fileName: 'inventory-empty-mobile-390x844.png',
          status: 'captured',
          width: 390,
          height: 844,
          byteSize: PNG_HEADER.length,
        },
        {
          screenId: 'inventory-empty',
          viewport: 'mobile-390x844',
          fileName: 'inventory-empty-mobile-390x844.png',
          status: 'captured',
          width: 390,
          height: 844,
          byteSize: PNG_HEADER.length,
        },
      ],
    });
    tempDirs.push(dupDir);
    expect(() =>
      sanitize({
        artifactDir: dupDir,
        owner: 'tahosook',
        repo: 'sake-collection',
        prNumber: 108,
        headSha: 'abcdef1',
        runId: 1,
      })
    ).toThrow(/Duplicate/i);
  });
});

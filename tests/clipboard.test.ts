import { describe, it, expect, vi, afterEach } from 'vitest';
import { copyTextToClipboard } from '../src/utils/clipboard';

interface MockTextarea {
  value: string;
  style: Record<string, string>;
  parentNode: { removeChild: (el: MockTextarea) => void } | null;
  setAttribute: (name: string, value: string) => void;
  focus: () => void;
  select: () => void;
}

function createMockDocument(execResult: boolean | Error): {
  body: {
    appendChild: (el: MockTextarea) => void;
    removeChild: (el: MockTextarea) => void;
  };
  createElement: (tag: string) => MockTextarea;
  execCommand: (cmd: string) => boolean;
  getCreatedTextarea: () => MockTextarea | null;
  isAppended: () => boolean;
} {
  let created: MockTextarea | null = null;
  let appended = false;

  const body = {
    appendChild(el: MockTextarea) {
      appended = true;
      el.parentNode = body;
    },
    removeChild(el: MockTextarea) {
      appended = false;
      el.parentNode = null;
    },
  };

  return {
    body,
    createElement() {
      created = {
        value: '',
        style: {},
        parentNode: null,
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn(),
      };
      return created;
    },
    execCommand() {
      if (execResult instanceof Error) {
        throw execResult;
      }
      return execResult;
    },
    getCreatedTextarea: () => created,
    isAppended: () => appended,
  };
}

describe('copyTextToClipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('navigator.clipboard.writeText が成功した場合は true を返すこと', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const ok = await copyTextToClipboard('テストプロンプト');
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith('テストプロンプト');
  });

  it('writeText が失敗した場合は execCommand フォールバックを試行し、成功時は true を返すこと', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const mockDoc = createMockDocument(true);
    const execSpy = vi.spyOn(mockDoc, 'execCommand');

    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('document', mockDoc);

    const ok = await copyTextToClipboard('フォールバック文字列');
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(execSpy).toHaveBeenCalledWith('copy');
    expect(mockDoc.getCreatedTextarea()?.value).toBe('フォールバック文字列');
    expect(mockDoc.isAppended()).toBe(false);
  });

  it('Clipboard API と execCommand の両方が失敗しても例外を投げず false を返すこと', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Denied'));
    const mockDoc = createMockDocument(new Error('execCommand failed'));

    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('document', mockDoc);

    await expect(copyTextToClipboard('失敗ケース')).resolves.toBe(false);
    expect(mockDoc.isAppended()).toBe(false);
  });

  it('navigator も document も存在しない環境で false を返すこと', async () => {
    vi.stubGlobal('navigator', undefined);
    vi.stubGlobal('document', undefined);

    await expect(copyTextToClipboard('node環境')).resolves.toBe(false);
  });
});

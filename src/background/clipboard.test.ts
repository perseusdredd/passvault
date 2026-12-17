import { afterEach, describe, expect, it, vi } from 'vitest';
import { OFFSCREEN_CLEAR, clearClipboardViaOffscreen } from './clipboard';

const g = globalThis as unknown as Record<string, unknown>;

function stubClipboard(writeText: (t: string) => Promise<void>) {
  vi.stubGlobal('navigator', { clipboard: { writeText } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete g.chrome;
});

describe('clearClipboardViaOffscreen', () => {
  it('Firefox (no offscreen API, DOM background): clears the clipboard directly', async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);
    vi.stubGlobal('document', {});
    const sendMessage = vi.fn();
    g.chrome = { runtime: { sendMessage } };
    await clearClipboardViaOffscreen();
    expect(writeText).toHaveBeenCalledWith('');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('Firefox: falls back to execCommand when the async clipboard is refused', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });
    const ta = { value: '', select: vi.fn(), remove: vi.fn() };
    const execCommand = vi.fn(() => true);
    vi.stubGlobal('document', {
      createElement: () => ta,
      body: { appendChild: vi.fn() },
      execCommand,
    });
    g.chrome = { runtime: { sendMessage: vi.fn() } };
    await clearClipboardViaOffscreen();
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(ta.remove).toHaveBeenCalled();
  });

  it('Chrome (offscreen API): creates the offscreen doc once and messages it', async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);
    let has = false;
    const createDocument = vi.fn(async () => {
      has = true;
    });
    const sendMessage = vi.fn(async () => ({ ok: true }));
    g.chrome = {
      offscreen: { hasDocument: async () => has, createDocument },
      runtime: { sendMessage },
    };
    await clearClipboardViaOffscreen();
    await clearClipboardViaOffscreen();
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({ [OFFSCREEN_CLEAR]: true });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('no extension API and no DOM: does nothing and does not throw', async () => {
    await expect(clearClipboardViaOffscreen()).resolves.toBeUndefined();
  });
});

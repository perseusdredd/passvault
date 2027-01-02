import { describe, expect, it } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { startServer, type StartedServer } from '../../../server/index';
import { SHARE_VIEWER_HTML } from '../../../server/share-viewer';
import { ShareStore } from '../../../server/store';
import { decryptShare, encryptShare } from './crypto';
import { buildShareablePayload } from './index';

const item: VaultItem = {
  id: 'secret-internal-id',
  type: 'login',
  title: 'GitHub',
  vaultId: 'v1',
  tags: [],
  favorite: false,
  archived: false,
  trashed: false,
  createdAt: 1,
  updatedAt: 2,
  uris: [{ href: 'https://github.com', match: 'domain' }],
  notes: 'n',
  totp: 'otpauth://totp/x?secret=ABC',
  sections: [
    {
      id: 's',
      fields: [
        { id: 'u', label: 'User', kind: 'text', value: 'alice' },
        { id: 'p', label: 'Password', kind: 'password', value: 'pw!' },
        { id: 'e', label: 'Empty', kind: 'text', value: '' },
      ],
    },
  ],
  history: [],
};

describe('share crypto', () => {
  it('round-trips', async () => {
    const payload = { title: 'T', fields: [{ label: 'a', value: 'ü€' }] };
    const { envelope, keyB64 } = await encryptShare(payload);
    expect(envelope).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(keyB64).toHaveLength(43);
    expect(await decryptShare(envelope, keyB64)).toEqual(payload);
  });
  it('wrong key fails; envelopes differ', async () => {
    const a = await encryptShare({ x: 1 });
    const b = await encryptShare({ x: 1 });
    expect(a.envelope).not.toBe(b.envelope);
    await expect(decryptShare(a.envelope, b.keyB64)).rejects.toBeTruthy();
  });
});

describe('payload shaping', () => {
  it('keeps only user-facing data', () => {
    const p = buildShareablePayload(item);
    expect(p).toEqual({
      title: 'GitHub',
      type: 'login',
      fields: [
        { label: 'User', value: 'alice', kind: 'text', id: 'u' },
        { label: 'Password', value: 'pw!', kind: 'password', id: 'p' },
      ],
      totp: 'otpauth://totp/x?secret=ABC',
      notes: 'n',
    });
    expect(JSON.stringify(p)).not.toContain('secret-internal-id');
  });
});

describe('ShareStore', () => {
  it('expires', () => {
    let t = 0;
    const s = new ShareStore(undefined, () => t);
    s.put('a', 'E', 1000);
    t = 1001;
    expect(s.take('a')).toBeNull();
  });
});

describe('share viewer page', () => {
  const view = async (hash: string) => {
    const asked: string[] = [];
    const el = { textContent: '', appendChild: () => {} };
    const script = /<script>([\s\S]*)<\/script>/.exec(SHARE_VIEWER_HTML)![1]!;
    new Function('document', 'location', 'fetch', script)({ getElementById: () => el, createElement: () => ({}) }, { pathname: '/share/tok', hash }, async (u: string) => { asked.push(u); return new Response('{}', { status: 404 }); });
    await new Promise((r) => setTimeout(r, 20));
    return { asked, text: el.textContent };
  };
  it('a link that lost its end is not used up', async () => {
    const { keyB64 } = await encryptShare({ title: 'T', fields: [] });
    expect((await view(`#${keyB64}`)).asked).toHaveLength(1);
    const cut = await view(`#${keyB64.slice(0, -1)}`);
    expect(cut.asked).toEqual([]);
    expect(cut.text).toContain('incomplete');
  });
});

describe('share server', () => {
  it('POST then GET burns on second GET; viewer served', async () => {
    const srv: StartedServer = await startServer(0);
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      const { envelope, keyB64 } = await encryptShare({ title: 'T', fields: [] });
      const post = await fetch(`${base}/v1/shares`, { method: 'POST', body: JSON.stringify({ envelope, expiresInSec: 60 }) });
      expect(post.status).toBe(201);
      const { token } = (await post.json()) as { token: string };
      const page = await fetch(`${base}/share/${token}`);
      expect(page.status).toBe(200);
      expect(await page.text()).toBe(SHARE_VIEWER_HTML);
      const g1 = await fetch(`${base}/v1/shares/${token}`);
      expect(g1.status).toBe(200);
      const got = ((await g1.json()) as { envelope: string }).envelope;
      expect(await decryptShare(got, keyB64)).toEqual({ title: 'T', fields: [] });
      expect((await fetch(`${base}/v1/shares/${token}`)).status).toBe(404);
      expect((await fetch(`${base}/v1/shares`, { method: 'POST', body: '{}' })).status).toBe(400);
    } finally {
      await srv.close();
    }
  });
});

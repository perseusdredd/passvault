import { describe, expect, it } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { buildSharePayload, parseSharePayload, payloadToItem } from './account';

const base: VaultItem = {
  id: 'orig',
  type: 'login',
  title: 'Site',
  vaultId: 'v1',
  tags: [],
  favorite: false,
  archived: false,
  trashed: false,
  createdAt: 1,
  updatedAt: 1,
  uris: [{ href: 'https://a.test', match: 'domain' }],
  totp: 'otpauth://totp/x?secret=ABC',
  notes: 'n',
  sections: [
    {
      id: 's',
      fields: [
        { id: 'u', label: 'Username', kind: 'text', value: 'bob' },
        { id: 'p', label: 'Password', kind: 'password', value: 'pw' },
        { id: 'e', label: 'Empty', kind: 'text', value: '' },
      ],
    },
  ],
};

const meta = { from: 'acc-a', to: 'acc-b', shareId: 'sh-1', ts: 1700000000000 };

describe('account share helpers', () => {
  it('buildSharePayload carries only user-facing data plus bound meta', () => {
    const p = buildSharePayload(base, meta);
    expect(p).toEqual({
      v: 1,
      meta,
      data: {
        title: 'Site',
        type: 'login',
        fields: [
          { label: 'Username', value: 'bob', kind: 'text', id: 'u' },
          { label: 'Password', value: 'pw', kind: 'password', id: 'p' },
        ],
        totp: 'otpauth://totp/x?secret=ABC',
        notes: 'n',
      },
    });
    expect(JSON.stringify(p)).not.toContain('orig');
    expect(JSON.stringify(p)).not.toContain('a.test');
  });

  it('build/parse round-trips through JSON', () => {
    const p = buildSharePayload(base, meta);
    const parsed = parseSharePayload(JSON.parse(JSON.stringify(p)));
    expect(parsed).toEqual({ meta, data: p.data });
  });

  it('payloadToItem makes a fresh draft', () => {
    const it1 = payloadToItem(buildSharePayload(base, meta).data, 'v9');
    const it2 = payloadToItem(buildSharePayload(base, meta), 'v9');
    expect(it1.id).not.toBe('orig');
    expect(it1.id).not.toBe(it2.id);
    expect(it1.vaultId).toBe('v9');
    expect(it1.type).toBe('login');
    expect(it1.title).toBe('Site');
    expect(it1.sections[0]?.fields.map((f) => [f.label, f.value, f.kind])).toEqual([
      ['Username', 'bob', 'text'],
      ['Password', 'pw', 'password'],
    ]);
    expect(it1.totp).toBe(base.totp);
    expect(it1.notes).toBe('n');
    expect(it1.history).toBeUndefined();
  });

  it('keeps the 2FA code of a field, what is secret, and the kind of item', () => {
    const f = (id: string, label: string, kind: string, value: string, concealed?: boolean) => ({ id, label, kind, value, ...(concealed ? { concealed } : {}) });
    const src = (type: string, fields: object[]) => ({ id: 'i', type, title: 't', vaultId: '', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0, uris: [], sections: [{ id: 's', fields }] }) as unknown as VaultItem;
    const received = (i: VaultItem) => payloadToItem(parseSharePayload(JSON.parse(JSON.stringify(buildSharePayload(i, meta))))!.data, 'v');
    const login = received(src('login', [f('password', 'Password', 'password', 'a', true), f('otp', 'One-time password', 'otp', 'GEZDGNBVGY3TQOJQ'), f('f-9x', 'Şifre 2', 'password', 'gizli', true)]));
    expect(login.totp).toBe('GEZDGNBVGY3TQOJQ');
    expect(login.sections[0]!.fields).toMatchObject([{ id: 'password', concealed: true }, { id: 'f1', kind: 'password', concealed: true }]);
    const card = received(src('creditCard', [f('number', 'Card number', 'number', '4111111111111111', true), f('cvv', 'CVV', 'password', '123', true)]));
    expect(card).toMatchObject({ type: 'creditCard', sections: [{ fields: [{ id: 'number', kind: 'number', concealed: true }, { id: 'cvv' }] }] });
    // a payload may say anything: unknown kinds, a file item, two fields with one id
    const odd = parseSharePayload({ v: 1, meta: meta, data: { title: 't', type: 'passkey', fields: [{ label: 'Token', value: 'x', kind: 'file', id: 'a' }, { label: 'b', value: 'y', id: 'a' }] } })!;
    expect(payloadToItem(odd.data, 'v')).toMatchObject({ type: 'login', sections: [{ fields: [{ id: 'a', kind: 'password' }, { id: 'f1', kind: 'text' }] }] });
  });

  it('parseSharePayload rejects malformed input', () => {
    const good = buildSharePayload(base, meta);
    expect(parseSharePayload(null)).toBeNull();
    expect(parseSharePayload({ title: 't', fields: [] })).toBeNull(); // legacy un-enveloped
    expect(parseSharePayload({ ...good, data: { title: 1, fields: [] } })).toBeNull();
    expect(parseSharePayload({ ...good, data: { title: 't', fields: [{ label: 'a' }] } })).toBeNull();
    expect(parseSharePayload({ ...good, extra: 1 })).toEqual({ meta, data: good.data });
  });

  it('parseSharePayload rejects wrong or missing meta / version', () => {
    const good = buildSharePayload(base, meta);
    expect(parseSharePayload({ ...good, v: 2 })).toBeNull();
    const { meta: _m, ...noMeta } = good;
    expect(parseSharePayload(noMeta)).toBeNull();
    expect(parseSharePayload({ ...good, meta: { ...meta, to: undefined } })).toBeNull();
    expect(parseSharePayload({ ...good, meta: { ...meta, shareId: 5 } })).toBeNull();
    expect(parseSharePayload({ ...good, meta: { ...meta, ts: 'now' } })).toBeNull();
    expect(parseSharePayload({ ...good, meta: { ...meta, ts: NaN } })).toBeNull();
    expect(parseSharePayload({ ...good, meta: null })).toBeNull();
  });

  it('parseSharePayload enforces an overall size cap', () => {
    const big = 'x'.repeat(90_000);
    const fields = Array.from({ length: 20 }, () => ({ label: 'l', value: big }));
    expect(parseSharePayload({ v: 1, meta, data: { title: 't', fields } })).toBeNull();
  });
});

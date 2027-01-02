// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import type { VaultItem, Field } from '@core/models/item';
import {
  findWeak, findReused, findUnsecured, findMissing2FA, findExpiring, runAudit,
  runAuditWithBreaches, checkPwned, sha1Hex, isWeakPin, findWeakPins, computeScore,
} from './index';

const NOW = Date.UTC(2026, 10, 18);
const STRONG = 'k9#Xv2!qLm8$Zr4@Tw7';

type Over = Partial<VaultItem> & { pw?: string; fields?: Field[] };

function item(id: string, over: Over = {}): VaultItem {
  const { pw, fields, ...rest } = over;
  const pwField: Field[] =
    pw !== undefined ? [{ id: 'p', label: 'password', kind: 'password', value: pw, concealed: true }] : [];
  return {
    id, type: 'login', title: `Item ${id}`, vaultId: 'v', tags: [], favorite: false,
    archived: false, trashed: false, createdAt: 0, updatedAt: 0,
    uris: [{ href: 'https://example.com', match: 'host' }],
    sections: [{ id: 's', fields: [...pwField, ...(fields ?? [])] }],
    ...rest,
  };
}

describe('audit checks', () => {
  it('detects weak passwords', () => {
    const r = findWeak([item('a', { pw: 'password1' }), item('b', { pw: STRONG })]);
    expect(r.map((i) => i.itemId)).toEqual(['a']);
  });

  it('detects reused passwords without plaintext', () => {
    const other = 'other-Pw#91xZq!';
    const items = [item('a', { pw: STRONG }), item('b', { pw: STRONG }), item('c', { pw: other })];
    const r = findReused(items);
    expect(r).toHaveLength(1);
    expect(r[0]!.itemIds.slice().sort()).toEqual(['a', 'b']);
    const full = JSON.stringify(runAudit(items, { now: NOW }));
    expect(full).not.toContain(STRONG);
    expect(full).not.toContain(other);
    expect(full).not.toContain(sha1Hex(STRONG));
  });

  it('detects unsecured http URIs', () => {
    const r = findUnsecured([
      item('a', { pw: STRONG, uris: [{ href: 'http://x.com', match: 'host' }] }),
      item('b', { pw: STRONG }),
    ]);
    expect(r.map((i) => i.itemId)).toEqual(['a']);
  });

  it('detects missing 2FA', () => {
    const r = findMissing2FA([
      item('a', { pw: STRONG }),
      item('b', { pw: STRONG, totp: 'otpauth://totp/x?secret=ABC' }),
      item('c', { pw: STRONG, fields: [{ id: 'o', label: 'otp', kind: 'otp', value: 'SECRET' }] }),
    ]);
    expect(r.map((i) => i.itemId)).toEqual(['a']);
  });

  it('detects expiring and expired items', () => {
    const card = (id: string, v: string) =>
      item(id, { type: 'creditCard', uris: [], fields: [{ id: 'e', label: 'Expiry', kind: 'monthYear', value: v }] });
    const r = findExpiring(
      [
        card('past', '2020-01'),
        card('soon', '2026-11'), // ends 2026-11-30, 12 days out
        card('far', '2030-05'),
        card('slash', '01/20'),
        item('dob', {
          type: 'identity', uris: [],
          fields: [{ id: 'd', label: 'Birth date', kind: 'date', value: '2000-01-01' }],
        }),
      ],
      { now: NOW },
    );
    expect(r.map((i) => i.itemId).sort()).toEqual(['past', 'slash', 'soon']);
    expect(r.find((i) => i.itemId === 'past')!.daysLeft!).toBeLessThan(0);
  });

  it('score drops as issues increase', () => {
    const clean = [
      item('a', { pw: STRONG, totp: 'otpauth://x' }),
      item('b', { pw: 'Zq8!mWe3#Lp0vXy', totp: 'otpauth://y' }),
    ];
    const some = [item('a', { pw: STRONG, totp: 'otpauth://x' }), item('b', { pw: 'Zq8!mWe3#Lp0vXy' })];
    const bad = [
      item('a', { pw: 'password', uris: [{ href: 'http://a.com', match: 'host' }] }),
      item('b', { pw: 'password', uris: [{ href: 'http://b.com', match: 'host' }] }),
    ];
    const s1 = runAudit(clean, { now: NOW }).score;
    const s2 = runAudit(some, { now: NOW }).score;
    const s3 = runAudit(bad, { now: NOW }).score;
    expect(s1).toBe(100);
    expect(s2).toBeLessThan(s1);
    expect(s3).toBeLessThan(s2);
    expect(s3).toBeGreaterThanOrEqual(0);
  });

  it('runAuditWithBreaches uses injected checker', async () => {
    const checker = vi.fn(async (pw: string) => (pw === 'password' ? 42 : 0));
    const r = await runAuditWithBreaches(
      [item('a', { pw: 'password' }), item('b', { pw: STRONG })],
      checker,
      { now: NOW },
    );
    expect(r.breached.map((i) => i.itemId)).toEqual(['a']);
    expect(JSON.stringify(r)).not.toContain('"password"');
  });
});

describe('hibp', () => {
  it('says which passwords could not be looked up, asking once per password', async () => {
    const checker = vi.fn(async (pw: string) => { if (pw === 'down') throw new Error('offline'); return pw === 'leaked' ? 3 : 0; });
    const r = await runAuditWithBreaches([item('a', { pw: 'down' }), item('b', { pw: 'leaked' }), item('c', { pw: 'down' }), item('d', { pw: STRONG })], checker, { now: NOW });
    expect(r.unchecked).toEqual(['a', 'c']);
    expect(r.breached.map((i) => i.itemId)).toEqual(['b']);
    expect(checker).toHaveBeenCalledTimes(3);
  });

  it('waits when the server says it is too fast', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const p = checkPwned('x', async () => ({ ok: ++n > 2, status: n > 2 ? 200 : 429, text: async () => '' }));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await p).toBe(0);
      expect(n).toBe(3);
    } finally { vi.useRealTimers(); }
  });

  it('parses count and only sends the 5-char prefix', async () => {
    const pw = 'P@ssw0rd-test';
    const hash = sha1Hex(pw);
    const body =
      `0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${hash.slice(5)}:777\r\n00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2`;
    const fetchFn = vi.fn(async (_u: string, _i?: { headers?: Record<string, string> }) => ({
      ok: true, status: 200, text: async () => body,
    }));
    expect(await checkPwned(pw, fetchFn)).toBe(777);
    expect(await checkPwned('absent-pw-xyz', async () => ({ ok: true, status: 200, text: async () => body }))).toBe(0);

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(init?.headers?.['Add-Padding']).toBe('true');
    const sent = JSON.stringify(fetchFn.mock.calls);
    expect(sent).not.toContain(pw);
    expect(sent).not.toContain(hash);
    expect(sent).not.toContain(hash.slice(5));
  });
});

describe('weak PINs', () => {
  it('flags the PINs people try first', () => {
    for (const p of ['0000', '1111', '1234', '4321', '0123', '9876', '7890', '1212', '2580', '1987', '2024', '123', '12', '111111', '123456']) {
      expect(isWeakPin(p), p).toBe(true);
    }
    for (const p of ['4826', '7395', '0418', '2167', '839201', 'ab12', '']) {
      expect(isWeakPin(p), p).toBe(false);
    }
  });
  it('finds weak PIN fields on any item, never showing the PIN', () => {
    const pin = (id: string, value: string, label = 'PIN'): Field => ({ id, label, kind: 'password', value, concealed: true });
    const card = item('c', { type: 'creditCard', uris: [], fields: [pin('pin', '1234')] });
    const bank = item('b', { type: 'bankAccount', uris: [], fields: [pin('x', '4826', 'ATM PIN')] });
    const bank2 = item('b2', { type: 'bankAccount', uris: [], fields: [pin('y', '0000', 'Card PIN code')] });
    const trashed = item('t', { type: 'creditCard', trashed: true, uris: [], fields: [pin('pin', '1111')] });
    const login = item('l', { pw: STRONG, fields: [{ id: 'q', label: 'Spinner', kind: 'text', value: '1111' }] }); // 'Spinner' is not a PIN label
    const issues = findWeakPins([card, bank, bank2, trashed, login]);
    expect(issues.map((i) => i.itemId)).toEqual(['c', 'b2']);
    expect(issues[0]).toMatchObject({ kind: 'weakPin', len: 4, hint: 'PIN (4 digits)' });
    expect(JSON.stringify(issues)).not.toContain('1234');
    const r = runAudit([card, bank], { now: NOW });
    expect(r.weakPin.map((i) => i.itemId)).toEqual(['c']);
    expect(r.score).toBeLessThan(100);
    expect(computeScore({ ...r, weakPin: [] }, r.logins ?? 0, r.total ?? 0)).toBe(100);
  });
});

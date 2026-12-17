import { describe, expect, it } from 'vitest';
import { decryptExport, encryptExport, ExportPasswordError, importNative, isEncryptedExport } from './encrypted';
import { exportJson } from './exporters';
import type { VaultItem } from '@core/models/item';

const item = {
  id: 'a', type: 'login', title: 'Site', vaultId: 'v', tags: [], favorite: false, archived: false, trashed: false,
  createdAt: 1, updatedAt: 1, uris: [{ href: 'https://a.com', match: 'host' }],
  sections: [{ id: 's', fields: [{ id: 'f', label: 'password', kind: 'password', value: 'hunter2' }] }],
} as VaultItem;

describe('encrypted export', () => {
  it('round-trips with the right password', async () => {
    const plain = exportJson([item]);
    const file = await encryptExport(plain, 'correct horse', 1000);
    expect(file).not.toContain('hunter2');
    expect(isEncryptedExport(file)).toBe(true);
    expect(JSON.parse(file)).toMatchObject({ format: 'passvault-encrypted-export', v: 1, kdf: { algo: 'pbkdf2-sha256', iterations: 1000 } });
    expect(await decryptExport(file, 'correct horse')).toBe(plain);
    expect(importNative(JSON.parse(plain))).toEqual([item]);
  });

  it('rejects a wrong password', async () => {
    const file = await encryptExport('{}', 'right', 1000);
    await expect(decryptExport(file, 'wrong')).rejects.toBeInstanceOf(ExportPasswordError);
  });

  it('rejects a tampered header (bound as AAD)', async () => {
    const o = JSON.parse(await encryptExport('{}', 'pw', 1000));
    o.kdf.iterations = 1001;
    await expect(decryptExport(JSON.stringify(o), 'pw')).rejects.toBeInstanceOf(ExportPasswordError);
  });

  it('rejects unsupported versions and absurd kdf params', async () => {
    const o = JSON.parse(await encryptExport('{}', 'pw', 1000));
    await expect(decryptExport(JSON.stringify({ ...o, v: 2 }), 'pw')).rejects.toThrow('unsupported');
    await expect(decryptExport(JSON.stringify({ ...o, kdf: { ...o.kdf, iterations: 1e9 } }), 'pw')).rejects.toThrow('bad kdf');
  });

  it('detects only its own format', () => {
    expect(isEncryptedExport(exportJson([item]))).toBe(false);
    expect(isEncryptedExport('not json')).toBe(false);
  });

  it('importNative drops malformed entries', () => {
    expect(importNative({ items: [{ title: 'x' }, null, item] })).toEqual([item]);
    expect(importNative({})).toEqual([]);
  });
});

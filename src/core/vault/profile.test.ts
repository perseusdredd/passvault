import { describe, expect, it } from 'vitest';
import type { VaultItem } from '../models/item';
import { parseExpiry, profileValues } from './profile';

const item = (type: VaultItem['type'], fields: Array<[string, string, string]>): VaultItem => ({
  id: 'i', type, title: 't', vaultId: 'v', tags: [], favorite: false, archived: false, trashed: false,
  createdAt: 0, updatedAt: 0, uris: [],
  sections: [{ id: 's', fields: fields.map(([id, label, value]) => ({ id, label, kind: 'text', value })) }],
});

describe('profileValues', () => {
  it('maps a card (template ids) and splits expiry', () => {
    const v = profileValues(item('creditCard', [
      ['cardholder', 'Cardholder name', 'Ada L'], ['number', 'Card number', '4111111111111111'],
      ['expiry', 'Expiry', '3/2028'], ['cvv', 'Security code', '123'],
    ]));
    expect(v).toMatchObject({ ccName: 'Ada L', ccNumber: '4111111111111111', ccExp: '03/28', ccExpMonth: '03', ccExpYear: '2028', ccCvv: '123' });
  });
  it('maps an imported identity by label (uuid ids) and derives full name', () => {
    const v = profileValues(item('identity', [
      ['u1', 'firstName', 'Ada'], ['u2', 'lastName', 'Lovelace'], ['u3', 'postalCode', '34000'], ['u4', 'phone', '+90 555'],
    ]));
    expect(v).toMatchObject({ firstName: 'Ada', name: 'Ada Lovelace', zip: '34000', phone: '+90 555' });
  });
  it('returns nothing for login items', () => {
    expect(profileValues(item('login', [['username', 'Username', 'a']]))).toEqual({});
  });
  it('parseExpiry rejects garbage', () => {
    expect(parseExpiry('13/30')).toBeNull();
    expect(parseExpiry('0528')).toEqual(['05', '2028']);
  });
});

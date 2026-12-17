/**
 * Vault list keyboard shortcuts: pure key -> action mapping and selection math.
 * The Vault screen owns the listener; this file only decides.
 */
import type { VaultItem } from '@core/models/item';

export type ShortcutAction = 'search' | 'up' | 'down' | 'first' | 'last' | 'copy' | 'copyTotp' | 'copyUser' | 'open' | 'help' | 'lock';

export interface KeyLike { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }

/** Where keyboard focus is: the search box, another text control, a button/link, or nothing. */
export type FocusKind = 'search' | 'field' | 'button' | 'none';

export function focusKind(el: Element | null): FocusKind {
  if (!el || el === document.body) return 'none';
  if (el.classList.contains('search-input')) return 'search';
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable) return 'field';
  if (tag === 'BUTTON' || tag === 'A') return 'button';
  return 'none';
}

export function shortcutFor(e: KeyLike, focus: FocusKind): ShortcutAction | null {
  const mod = Boolean(e.ctrlKey || e.metaKey);
  if (e.altKey) return e.key === 'Enter' && !mod && !e.shiftKey && focus !== 'field' && focus !== 'button' ? 'copyUser' : null;
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') return 'search';
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'l') return 'lock'; // works from the search box too
  if (focus === 'field') return null; // never steal keys from the editor's own inputs
  if (mod) return e.key === 'Enter' ? 'open' : null;
  if (e.key === 'ArrowDown') return 'down';
  if (e.key === 'ArrowUp') return 'up';
  if (e.key === 'Enter') return focus === 'button' ? null : e.shiftKey ? 'copyTotp' : 'copy'; // a focused button keeps its native Enter
  if (focus === 'search') return null; // '/', '?', Home and End belong to the search text
  if (e.key === 'Home') return 'first';
  if (e.key === 'End') return 'last';
  if (e.key === '/') return 'search';
  if (e.key === '?') return 'help';
  return null;
}

/** Next selected index; -1 means nothing selected. Clamps at both ends. */
export function moveSelection(index: number, length: number, delta: 1 | -1): number {
  if (length <= 0) return -1;
  if (index < 0) return delta > 0 ? 0 : length - 1;
  return Math.min(length - 1, Math.max(0, index + delta));
}

export type CopyWhat = 'password' | 'cardNumber' | 'iban' | 'email';

/**
 * Field Enter copies from the list, per type: a card's number (not its CVV, which is the first
 * password-kind field), a bank account's IBAN, an identity's email, otherwise the password.
 */
export function primaryCopyField(item: Pick<VaultItem, 'type' | 'sections'>): { id: string; what: CopyWhat } | null {
  const fields = item.sections.flatMap((s) => s.fields);
  const pick = (what: CopyWhat, test: (f: (typeof fields)[number]) => boolean) => {
    const f = fields.find(test);
    return f ? { id: f.id, what } : null;
  };
  switch (item.type) {
    case 'creditCard': return pick('cardNumber', (f) => f.id === 'number' || /^(card )?number$/i.test(f.label.trim()));
    case 'bankAccount': return pick('iban', (f) => f.id === 'iban' || /^(iban|account number)$/i.test(f.label.trim()));
    case 'identity': return pick('email', (f) => f.kind === 'email');
    default: {
      const id = passwordFieldId(item);
      return id ? { id, what: 'password' } : null;
    }
  }
}

// same rule as the list subtitle (store itemSubtitle): id 'username', a username-like label, else an email field
const USERNAME_LABELS = new Set(['username', 'user name', 'login', 'email', 'e-mail', 'e-posta', 'kullanıcı adı']);

/** Id of a login's username field (never a concealed or password field), or null. */
export function usernameFieldId(item: Pick<VaultItem, 'type' | 'sections'>): string | null {
  if (item.type !== 'login') return null;
  const fields = item.sections.flatMap((s) => s.fields);
  const f = fields.find((x) => x.id === 'username')
    ?? fields.find((x) => USERNAME_LABELS.has(x.label.trim().toLowerCase()))
    ?? fields.find((x) => x.kind === 'email');
  return f && !f.concealed && f.kind !== 'password' && f.value ? f.id : null;
}

/** Id of the first password field of an item, or null when it has none. */
export function passwordFieldId(item: Pick<VaultItem, 'sections'>): string | null {
  for (const s of item.sections) {
    const f = s.fields.find((x) => x.kind === 'password');
    if (f) return f.id;
  }
  return null;
}

/** Where Esc leads from a screen: back to the list, to the item, to where the item was opened from; null = Esc not handled here. */
export function escTarget(view: string): 'list' | 'detail' | 'from' | null {
  if (view === 'detail') return 'from';
  if (view === 'history') return 'detail';
  return ['watchtower', 'generator', 'passkeys', 'trash', 'kit', 'inbox'].includes(view) ? 'list' : null;
}

/** Ctrl/Cmd+E on an item: open the editor. */
export function isEditKey(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }): boolean {
  return Boolean(e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e';
}

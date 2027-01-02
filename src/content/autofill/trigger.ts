/**
 * Pure helpers for the "Fill with PassVault" triggers (context menu + keyboard command).
 * DOM-free so they are unit-tested in node; the controller does the DOM work.
 */

export type FillVia = 'menu' | 'command';

/** Accept only our own background's `{ type: 'pv:fill', via }` message. */
export function parseFillMessage(msg: unknown, senderId: string | undefined, selfId: string | undefined): FillVia | null {
  if (!selfId || senderId !== selfId) return null;
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as { type?: unknown; via?: unknown };
  if (m.type !== 'pv:fill') return null;
  return m.via === 'menu' || m.via === 'command' ? m.via : null;
}

/** Explicit trigger: one candidate fills at once, several open the menu, none does nothing. */
export function planTriggeredFill<T extends { id: string }>(items: T[]):
  | { kind: 'none' } | { kind: 'fill'; id: string } | { kind: 'menu' } {
  if (items.length === 0) return { kind: 'none' };
  const [first] = items;
  if (items.length === 1 && first) return { kind: 'fill', id: first.id };
  return { kind: 'menu' };
}

/** Menu rows for a site's logins: the username under each title tells same-site accounts apart. */
export function loginMenuItems(items: Array<{ id: string; title: string; type: string; trashed?: boolean; subtitle?: string }>): Array<{ id: string; title: string; subtitle?: string }> {
  return items
    .filter((i) => i.type === 'login' && !i.trashed)
    .map((i) => (i.subtitle ? { id: i.id, title: i.title, subtitle: i.subtitle } : { id: i.id, title: i.title }));
}

/** Menu rows for passkeys: whose it is, and that it is a passkey. */
export function passkeyMenuItems(items: Array<{ id: string; title: string; user: string }>, language: string): Array<{ id: string; title: string; subtitle: string }> {
  const kind = language.toLowerCase().startsWith('tr') ? 'Geçiş anahtarı' : 'Passkey';
  return items.map((i) => ({ id: i.id, title: i.user || i.title, subtitle: kind }));
}

/** Menu rows for cards and identities: '•••• 1234' / the email when known, else the kind. */
export function profileMenuItems(items: Array<{ id: string; title: string; type: 'creditCard' | 'identity'; subtitle?: string }>): Array<{ id: string; title: string; subtitle: string }> {
  return items.map((i) => ({ id: i.id, title: i.title, subtitle: i.subtitle || (i.type === 'creditCard' ? 'Card' : 'Identity') }));
}

/** The password a submitted form sets: one typed twice (new + repeat), else the new one, else the only one. */
export function typedPassword(fields: Array<{ role: string; value: string }>): string {
  const typed = fields.filter((f) => f.value && (f.role === 'password' || f.role === 'newPassword'));
  const twice = typed.find((f, i) => typed.some((g, j) => j > i && g.value === f.value));
  return (twice ?? typed.find((f) => f.role === 'newPassword') ?? typed[0])?.value ?? '';
}

interface ActiveLike { activeElement: unknown }
/** document.activeElement stops at a shadow host; follow open shadow roots down to the real field. */
export function deepActiveElement(doc: ActiveLike): unknown {
  let el = doc.activeElement as { shadowRoot?: ActiveLike | null } | null;
  for (let i = 0; i < 32 && el?.shadowRoot?.activeElement; i++) {
    el = el.shadowRoot.activeElement as typeof el;
  }
  return el;
}

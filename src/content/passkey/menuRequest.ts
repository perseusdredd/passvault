/**
 * A page can ask for a passkey "in the autofill menu" (conditional mediation): the request waits until the user
 * picks one under a field. The passkey bridge keeps it here for the autofill script; both run in this
 * extension's isolated world of the page, which page scripts cannot reach.
 */
import type { RequestOptionsJSON } from './messages';

export interface MenuRequest {
  options: RequestOptionsJSON;
  pick(itemId: string): void;
}

const box = globalThis as { __pvMenuRequest?: MenuRequest };
export const menuRequest = (): MenuRequest | undefined => box.__pvMenuRequest;
export function setMenuRequest(r: MenuRequest | undefined): void {
  if (r) box.__pvMenuRequest = r;
  else delete box.__pvMenuRequest;
}

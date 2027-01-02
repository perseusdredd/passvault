/**
 * Passkey consent protocol (SECURITY-REVIEW H2). The background opens a small
 * extension-origin window (chrome.windows.create) for every passkey create/get.
 * The page shows the request, the user approves or denies, and only on an
 * explicit approval does the background sign — and it sets the UV flag only when
 * the user actually re-verified (master password / biometric). A page can never
 * reach this surface, so it cannot forge consent or user verification.
 */

export interface ConsentRequest {
  id: string;
  kind: 'create' | 'get';
  /** relying-party id the assertion/credential is for */
  rpId: string;
  /** the real page origin (derived from the content-script sender, not the page) */
  origin: string;
  /** account/user label to show, when known */
  accountLabel?: string;
  /** several passkeys match: the user picks one (newest first) */
  accounts?: Array<{ id: string; label: string }>;
  /** the request comes from a frame inside this other site ('' = some other site) */
  embeddedIn?: string;
  /** names the page's request, so the page can take it back */
  requestId?: string;
  /** whether the RP asked for user verification ('required'|'preferred'|'discouraged') */
  userVerification?: string;
  /** the vault is locked: the window asks for the master password and unlocks with it */
  locked?: boolean;
}

export interface ConsentResult {
  id: string;
  approved: boolean;
  /** true only when the user re-verified during this consent (sets WebAuthn UV) */
  verified: boolean;
  /** the chosen entry of `accounts` */
  accountId?: string;
  /** master password the user re-typed in the consent window, for the background to
   *  VERIFY (so `verified`/UV reflects a real re-auth, not just a non-empty field).
   *  Travels only over extension-internal runtime messaging, never to any web page;
   *  the background checks it and must not store or log it. */
  password?: string;
}

/** runtime messages between the consent window and the background. */
export type ConsentMessage =
  | { __pvConsent: 'pull'; id: string }                 // page -> bg: give me the pending request
  | { __pvConsent: 'request'; request: ConsentRequest } // bg -> page (response to pull)
  | { __pvConsent: 'result'; result: ConsentResult };   // page -> bg: user decided

export const CONSENT_PATH = 'consent.html';

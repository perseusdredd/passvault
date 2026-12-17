# PassVault — Real-Browser Test Checklist

Everything so far is verified by `tsc` + 325 unit tests + `wxt build`, but **nothing has run in a
real Chrome yet**. The content-script injection, popup/options rendering, real WebAuthn (passkeys +
biometric PRF), clipboard, offscreen document, and the sync/share network flows can only be checked
in the browser. Load the unpacked build and walk these.

## Load
1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → `C:\passvault\.output\chrome-mv3`
2. Pin the PassVault icon. Open the service-worker console (Inspect views: service worker) to watch for errors.
   - Argon2id runs as WASM; if unlock throws a CSP/wasm error, the `wasm-unsafe-eval` CSP is the place to look.

## Core vault
- [ ] First open → **Onboarding**: create a master password; the **Secret Key** is shown once — copy it.
- [ ] Lock, reopen → **Unlock** with the master password; wrong password is rejected; throttle kicks in after repeated failures.
- [ ] Add items of each editable type (login, password, secure note, credit card, identity); edit; delete (trash) + restore; favorite; tag; search.
- [ ] Reveal a concealed field; copy a field → confirm the clipboard is **cleared** after the timeout (offscreen document).
- [ ] TOTP: add an otpauth secret; confirm the live code + countdown.
- [ ] **Item history**: edit an item a few times → History → restore a version.
- [ ] **Attachments**: add a file to an item, download it back, remove it; >5 MB is rejected.
- [ ] **Change master password** (Options → Security): old-password check, then unlock still works; **note:** this invalidates biometric (re-enroll) and will desync other devices (KDF changes).

## Autofill (the big content-script check)
- [ ] Visit a real login page (e.g. a test site) → the inline menu offers matching logins; pick one → fills username+password.
- [ ] Confirm it does **not** offer on `http://` (scheme gate) and not on a look-alike/cross-tenant host (PSL).
- [ ] Inline menu survives hostile page CSS; invisible/covered fields are **not** filled.

## Passkeys (real WebAuthn)
- [ ] On a passkey demo site (e.g. webauthn.io): register a passkey → PassVault **consent window** appears (rpId/origin shown); approve → credential stored as a `passkey` item.
- [ ] Re-type the master password in the consent window → confirm UV is honored; a site requiring user-verification is **declined** without the password.
- [ ] Sign in with the stored passkey → consent → assertion verifies on the site.
- [ ] A random site cannot silently get an assertion (consent is mandatory; `silent`/`conditional` declines).

## Biometric quick-unlock (Windows Hello / platform authenticator, Chrome 116+)
- [ ] Vault unlocked → header key icon → **Enable biometric unlock** → master password → OS biometric prompt (twice). Status flips to enabled.
- [ ] On a non-PRF-capable setup: confirm the localized "not supported" message and that nothing is saved.
- [ ] Lock → reopen → **Unlock with biometrics** button → biometric → vault opens. Cancel → password form still works.
- [ ] Disable → the button disappears.

## Sync (run the server)
- [ ] `cd C:\passvault && npx tsx server/index.ts` (note the PORT).
- [ ] Options → Sync → Enable → enter the server URL → get the **link kit** (accountId + token); Sync now.
- [ ] Second profile/device: Link with the kit + same Secret Key + master password → items appear.

## Sharing
- [ ] **One-time link**: item → Share → get a link → open `${server}/share/<token>#<key>` in a fresh tab → item shown once → second open says expired/viewed.
- [ ] **Account-to-account**: on device A, item → Share with account → enter B's accountId. On B: inbox badge → Accept → item added. (⚠ see Decisions: the recipient key is server-trusted today.)

## Import / export
- [ ] Options → Import: feed a Bitwarden JSON / Chrome CSV / LastPass CSV → preview → confirm → items imported.
- [ ] Export CSV/JSON downloads with the UNENCRYPTED warning.

## Watchtower & i18n
- [ ] Vault → shield icon → score + categories (weak/reused/unsecured/missing-2FA/expiring); "Check breaches online" fills the breached list.
- [ ] Options → Appearance → switch TR/EN → UI updates live; reopen popup → language persisted.

## If something breaks
Note the exact step + the service-worker/console error and bring it back — fixes are quick once we can see the real runtime error.

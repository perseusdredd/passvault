# PassVault — Feature Matrix (parity target: 1Password)

Legend: ⬜ not started · 🟨 partial · ✅ done. Status as of 2026-12-16 (371 tests green, loadable chrome-mv3 + desktop).

## 1. Vault & items
- 🟨 Item types: model supports all 19 (Login, Password, Secure Note, Credit Card, Identity,
  Bank Account, API Credential, SSH Key, …, Passkey). Editor covers the common set
  (login, password, secure note, credit card, identity); exotic types store fine via custom fields.
- ✅ Custom fields (text, password, OTP, URL, date, …) + sections
- 🟨 Multiple vaults (model + crypto support a vault hierarchy; UI uses one default vault)
- ✅ Tags, favorites, archive, trash + restore — Trash screen (dock bin icon, popup + desktop) lists soft-deleted items incl. passkeys (metadata only), Restore, Delete forever after inline confirm; RPCs `trash.list/restore/purge` are extension-pages only and refuse items not in trash; purge writes a sync tombstone
- ✅ Full-text search + type filter
- ✅ Per-URI match mode in the login editor: host / domain / startsWith / exact / regex / never
  (select applies to the item's first URL)
- ✅ Item history (list previous versions + restore, with pre-restore snapshot)
- ✅ File attachments (encrypted inside the sealed item; 5 MB/file, 20 MB/item limits)

## 2. Security engine
- ✅ Argon2id (64 MiB / t3) + PBKDF2 fallback key derivation
- ✅ Secret Key (two-secret unlock, HKDF-bound)
- ✅ AES-256-GCM per-item encryption, wrapped key hierarchy (AAD-bound)
- ✅ Master-password change (re-derive account key, re-wrap all vault keys + tombstones, fresh KDF).
  On a synced device the vault and the server login change in one server call (`POST /v1/accounts/:id/rekey`), then locally;
  when the server does not take it, nothing changes anywhere. Other devices then ask to sign in again.
- ✅ Auto-lock (idle, timeout, browser close, manual) + unlock throttling/lockout
- ✅ Biometric / platform quick-unlock (WebAuthn PRF seals the master password with a device-bound,
  biometric-gated key; invalidated on password change). **Needs real-browser verification.**
- 🟨 Recovery (Secret Key shown at onboarding; no emergency-kit PDF yet)

## 3. Autofill
- ✅ Login form detection (autocomplete tokens + heuristics + shadow DOM)
- ✅ Inline autofill menu (closed shadow root, keyboard nav). Nothing is preselected, so Enter stays with the page; a pick counts
  only on a row that has been on screen for 0.3 s, and for cards/identities only when nothing of the page lies over it
- ✅ Scheme/port-aware, PSL-correct origin matching (no cross-tenant leak, HTTPS-gated)
- ✅ Save/update prompt: background stages the login per tab (2 min), page-side bar asks, password never returns to the page (form-post + SPA submit; Chrome-verify pending)
- 🟨 Credit card & identity autofill: text inputs + `<select>` (expiry month/year, country, state) matched by
  value or visible text (TR/EN month names, 2/4-digit years, country code ↔ name, diacritics-insensitive) with change events.
  Card fields with `type=tel` and masked CVVs are recognised.
  **Needs real checkout-form verification.**
- 🟨 TOTP after login (fills single-digit boxes too)
- ✅ Per-site never-fill list (Settings; an entry covers its subdomains), enforced in the background by `items.forOrigin` + `fill.profiles`
- ✅ Context-menu and shortcut fill
- ✅ "Inline menu" and "submit after autofill" settings

## 4. Passkeys (WebAuthn)
- ✅ Intercept create/get (MAIN-world hook + isolated bridge)
- ✅ ES256 software authenticator, attestation 'none', stored in vault
- ✅ Extension-rendered consent prompt (page-unforgeable); rpId suffix validation
- ✅ Sync across devices (passkey items ride the encrypted blob)
- ✅ Found by rpId on every subdomain; the prompt lists the accounts when there are several; an aborted request closes its prompt
- ✅ Conditional UI: passkeys are offered in the sign-in field's menu, next to the browser's own; the pick is the approval, a site that
  requires verification still gets the master-password prompt. Automatic passkey upgrades (conditional create) go to the browser

## 5. Generators — ✅ random password, passphrase (full EFF list), PIN, strength meter
## 6. TOTP / 2FA — ✅ RFC 6238 (SHA1/256/512, 6–8 digits), otpauth parse, Steam, live countdown
- QR import: the editor's TOTP field takes a 2FA QR (pick or paste). A Google Authenticator export QR (`otpauth-migration://`, protobuf decoded in `src/core/totp/migration.ts`) with one account fills the field; with several, Settings > Import takes the screenshot and creates one login per account (title = issuer, username = account). MD5 entries are skipped.

## 7. Watchtower
- ✅ Weak, reused, unsecured (http), missing-2FA, expiring
- ✅ Breached passwords (HIBP k-anonymity range query)
- ✅ Popup dashboard: health score + categorized issues + online breach check

## 8. Sync & sharing
- ✅ Cross-device E2E sync (encrypted blobs, tamper-evident merge, tombstones). Edits of one item on two devices are merged field by field; of two
  different values for the same field the newer one wins and the other stays in the item's history
- 🟨 Account auth (bearer-token device linking; SRP/2-secret is the production TODO)
- ✅ One-time secure share link (encrypted to a link key, server stores ciphertext,
  self-destructs on first view, standalone viewer page)
- ✅ Account-to-account item sharing (RSA-OAEP hybrid; account keypair directory + encrypted inbox on the server; share → recipient inbox → accept). Shared *vaults* (ongoing membership) still ⬜.
- ⬜ Travel mode
- ✅ (2026-12-17) Email account login per device: sync status line in the list (last sync / failed / Sync now); after a 401 (password changed elsewhere, or signed out) a banner opens "Sign in again", which re-wraps the local vault under the server copy's key (`followRemoteKey`) and merges, so local items are kept. Settings > Account: sign out other devices (`/v1/auth/logout-others`) and sign this device out of sync (session ended on the server, vault kept).

## 9. Email aliases
- ✅ SimpleLogin / addy.io alias generator: provider + API key in Settings (key sealed in the vault under the
  account key, write-only, device-local, not synced); @ button next to username/email in the login editor.
  RPC is refused from content scripts (extension pages + desktop only). **Needs a real-key check.**

## 10. Portability
- ✅ Import: 1Password (1pux JSON), Bitwarden, LastPass, Chrome, KeePass, generic CSV
- ✅ Export: CSV + JSON (with UNENCRYPTED warning)
- ✅ Password-protected export: encrypted JSON (`passvault-encrypted-export` v1, PBKDF2-SHA256 600k + AES-256-GCM,
  header bound as AAD); import detects it, asks for the password, wrong password → clear error

## 11. UX
- ✅ Dark/light theme, responsive popup, onboarding (create + Secret Key)
- ✅ Design system on Settings (section cards with lucide icons, brand header, switch toggles, token inputs)
  and on ItemEditor / Watchtower / Inbox / EmergencyKit / QuickUnlock (lucide icons instead of glyphs, card sections, empty states)
- ✅ TR/EN i18n across popup, options and consent, with a live language switcher
- 🟨 Keyboard shortcuts / full accessibility pass
- ✅ Emergency kit: download (.txt), Print (print-only view, `window.print()`), or show the Secret Key on screen (masked, reveal, copy with clipboard clear) — 2026-12-17. A real PDF file is still ⬜.

## 12. Firefox
`npm run build:firefox` (`wxt build -b firefox`) → `.output/firefox-mv3/`. Firefox is built as **MV3, Firefox 128+**
(`manifestVersion: 3` in `wxt.config.ts`); MV2 was rejected because it has no `chrome.action`, no promise-based
`chrome.*` and no MAIN-world content scripts (passkeys). Add-on id `passvault@passvault.local`.
- ✅ Same code as Chrome for: storage.local/session (FF 115+), alarms, idle, contextMenus (alias of `menus`),
  commands (`fill-form`), tabs.sendMessage with frameId, MAIN-world passkey script (FF 128+), wasm CSP
- 🟨 Clipboard clear: no `chrome.offscreen` / `runtime.getContexts` in Firefox. The background is an event page
  with a DOM, so `clearClipboardViaOffscreen` clears it directly (`clipboardWrite` permission instead of `offscreen`;
  the offscreen page is excluded from the Firefox build). Unit-tested, not yet verified in a real Firefox
- 🟨 Background is an event page, not a service worker: it also unloads when idle, so the in-memory key behaves
  like Chrome's worker (auto-lock on unload). Not verified in a real Firefox
- 🟨 `action.openPopup` (locked vault on menu/shortcut fill) needs a user gesture in Firefox; best effort, may no-op
- 🟨 Firefox MV3 host permissions can be revoked by the user in about:addons; autofill/passkeys then stop silently
- 🟨 Passkeys: the `navigator.credentials` override runs in the MAIN world as on Chrome, but Firefox's own WebAuthn /
  conditional UI interplay is untested
- ⬜ Signed .xpi / AMO listing; not loaded in a real Firefox yet (Firefox is not installed on the build machine)

---
Security remediation status: see [SECURITY-STATUS.md](./SECURITY-STATUS.md) — all 5 High findings fixed.

## 13. Security review (2026-12-16, task 19)
Scope: everything since 2026-12-15 (save prompt, never-fill + match modes, Windows Hello quick-unlock, encrypted export/import, email aliases, watchtower.merge, passkeys.list, fill triggers, desktop backup/clipboard commands, Firefox clipboard).
- **Fixed** — never-fill bypass: `https://example.com.` (FQDN trailing dot) skipped the list while domain match still filled. Hosts are normalised now.
- **Fixed** — regex match mode ReDoS: a pattern like `(a+)+` against a page-chosen origin froze the background (26 chars = 3 s). Patterns with nested repetition, repeated alternation or backreferences now never match (use domain/host mode).
- **Fixed** — never-fill sites now also refuse `secret.reveal`, `totp.now`, `fill.profile` and `credentials.stage` (no save prompt, the typed password is not held).
- **Fixed** — alias requests use `redirect: 'error'`, so the API key header is never forwarded by a redirect.
- **Accepted** — content senders: origin always sender-derived, RPC allowlist covers only fill/save/passkey; alias, quick-unlock, watchtower, passkeys.list, settings are extension-pages only. Save bar: closed shadow root, trusted clicks only. Fill-trigger messages accepted only from our own extension id.
- **Accepted** — a cross-site iframe in the same tab can overwrite the tab's staged credential (prompt disappears; nothing saved or leaked). Clickjacking over the save bar is possible on the site itself (same as other managers).
- **Accepted** — encrypted export: header bound as AAD, iterations capped at 10M (a hostile file costs a few seconds of PBKDF2, import is user-initiated). Low-iteration files decrypt but only ever hold what their author put in.
- **Accepted** — Windows Hello: the master password is sealed (AES-GCM, HKDF key) under SHA-256 of a Hello RSA signature over a random salt; signing needs the Hello gesture. Rust `write_backup` accepts only `PassVault-YYYY-MM-DD.json` names (no paths); the webview loads only bundled content (CSP `default-src 'self'`).

- Server login guessing (2026-12-17, task 33): besides 20/min per IP, `/v1/auth/login` allows 10 attempts per target email per 15 minutes from any IP (test `src/core/sync/login-limit.test.ts`). Trade-off: someone hammering an email blocks new-device sign-in for that email for 15 minutes; existing sessions keep syncing.

## 14. Performance (2026-12-16, task 22)
Measured with `npm run perf` (`scripts/perf-popup.mjs`: built extension in headless Edge, throwaway profile, median of 7 popup opens, 50 items; needs `npx wxt build` first). It also opens every dock screen and fails if one does not render.

| Popup | Before | After |
|---|---|---|
| JS loaded on open | 378 KB | 219 KB (-42%) |
| JS heap, vault list | 1.95 MB | 1.64 MB |
| JS heap, unlock / onboarding | 1.69 / 1.62 MB | 1.39 / 1.33 MB |
| First screen shown | 42-48 ms | 45-54 ms (same within noise; bound by the background RPC) |
| Background worker heap | 1.45 MB | 1.45 MB (unchanged) |

- Lazy (`React.lazy`, `src/popup/lazy.ts`): Onboarding, ItemEditor, ItemHistory, Inbox, Watchtower, Generator, Passkeys, Trash, EmergencyKit, QuickUnlock settings. Unlock, vault list and item detail stay in the main chunk.
- jsQR (133 KB) loads only when a QR image is picked or pasted in the editor.
- Desktop: the Settings view loads and mounts on first open instead of at startup.

## 15. Web app for iPhone (2026-12-17, task 25)
- https://vault.numanbayram.com/app/ serves the desktop UI (popup + settings) as a web build (`web/`, `npx vite build -c web/vite.config.ts` → `dist-web/`); the server serves it from `WEB_DIR` with a strict CSP (`default-src 'self'`, `connect-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, no inline script or style), `X-Frame-Options: DENY`, hashed assets cached immutable, path traversal refused (tests in `src/core/sync/web-static.test.ts`). `server/Dockerfile` builds it in a first stage.
- Add to Home Screen gives a standalone app (manifest + apple-touch-icon from `src/assets/logo.png`); safe-area insets, 16px inputs (no iOS zoom on focus), the 9-button dock fits 375px.
- First screen is "Hesabınla giriş yap" (email + master password + Secret Key); the server field defaults to the page's own origin.
- The encrypted vault lives in the browser's IndexedDB of that origin (moved there from localStorage, which ends at about 5 MB); the "background" runs inside the page, so closing the app locks the vault.
- Offline: a service worker (`web/sw.ts`, rules in `src/lib/swRules.ts`) precaches this build's files; index/icons are network-first (updates arrive on the next launch), hashed assets cache-first, `/v1/` API calls are never cached. Without network the vault opens and unlocks; sync shows its error.
- **No autofill on iOS**: a web app cannot fill passwords into other apps or Safari pages (use the native iOS app, see "Native iOS app" below). Copy from the web app instead.
- Not available on the web build: Windows Hello quick unlock, daily backup file (desktop only), clipboard clearing depends on iOS allowing a write after the timer (may not clear), email-alias providers are blocked by `connect-src 'self'`. The HIBP breach check works through the server's proxy `GET /v1/hibp/range/<5 hex>` (only the prefix is forwarded, 1 h cache, 300/min per IP; `server/hibp.ts`).

## 16. Security review, night 2 (2026-12-17, task 48)
Reviewed: server backups, `/app/` static serving + CSP, service worker, HIBP range proxy, logout / logout-others, relogin (`followRemoteKey`, `remoteAuthKey`), sign out of sync, import de-duplication, list subtitles in the item meta, Emergency Kit print view, install/update bars.
- FIXED: KDF parameters from the server (prelogin, a synced blob) were used as given; a hostile or broken server could make the app allocate gigabytes or spin for hours. `assertKdfBounds` now refuses argon2 memory > 1 GiB, iterations > 20, parallelism > 8, PBKDF2 > 10M iterations, key length outside 16-64 before any derivation (test in `engine.test.ts`). Low values stay allowed: they cannot weaken anything here because every key also needs the Secret Key.
- FIXED: the HIBP proxy cache was capped by count (5000 prefixes x 40-75 KB padded bodies = up to ~350 MB on the VPS); now capped at 16 MB, oldest evicted (test).
- ADDED: a test that every RPC outside the content-script allowlist refuses a content sender, so new privileged RPCs are covered automatically.
- OK as is: static files resolve inside `WEB_DIR` only (encoded `..`, `%5c`, NUL refused); the service worker never touches `/v1/`, other origins or non-GET and caches only `res.ok`; `followRemoteKey` only adopts KDF params whose `unlockCheck` opens with the user's password + Secret Key, so a server cannot downgrade the local vault; logout/logout-others need the caller's own session; import keys, subtitles and the print view never leave the background/page; usernames now in `items.forOrigin` metas go only to content scripts that may already reveal that item's password.
- ACCEPTED: the web app keeps the encrypted vault, the Secret Key and the sync token in the origin's IndexedDB (like `chrome.storage.local` in the extension); the strict CSP (no inline script, `connect-src 'self'`) is what protects them from injected script. `CORS_ORIGIN` stays `*` (bearer tokens, no cookies).

## 17. Also added on night 2 (2026-12-17)
- Server (`server/`): daily copy of the `/data` JSON files to `/data/backups/YYYY-MM-DD/`, 14 days kept (`backup.ts`); `/` redirects to `/app/`; HSTS (`HSTS=1`) and `nosniff` on every response; same-origin HIBP range proxy (`hibp.ts`).
- Web app (`web/`): offline start via service worker, "new version ready" bar that hands over to the waiting worker, one-time "Add to Home Screen" hint in iOS Safari, auto-lock by wall clock after time in the background (also desktop: `desktop/chrome-shim.ts` fires overdue alarms when visible again).
- TOTP: Google Authenticator export QR (`otpauth-migration://`) import (editor for one account, Settings > Import for many).
- Vault list: username / card last four / identity email under each title, searchable; Shift+Enter copies the selected item's 2FA code; the keyboard selection survives a copy.
- Import: items whose content is already in the vault are skipped (`src/core/portability/dedupe.ts`); importing the same export or backup twice adds nothing.
- Trash: Empty trash with confirm (`trash.empty`).
- Generator remembers type, length and options on the device (`pv:gen`, never the generated values).
- Language: Watchtower issue details and well-known field labels ("username", "Cardholder name", importers' "Login" section) shown in the UI language; stored labels unchanged.
- Accessibility: every popup screen has one `<main>` and one `<h1>`; `npm run a11y` reports 0 violations on all 14 screens, light and dark.
- Settings footer shows the build: version, date, commit when known.

## 18. Security review, night 2 second half (2026-12-17, task 76)
Reviewed: Watchtower ignore list, passkey rpId check, desktop clipboard write, IBAN check/grouping, archive, clear history, CSV export notes, autostart Run value, configurable hotkey, weak-PIN report, password-reuse RPC, Enter/Alt+Enter copy targets.
- FIXED (task 60, found while picking the queue): the passkey rpId check used a hand-written public-suffix subset, so a page under e.g. `x.s3.amazonaws.com`, `x.ngrok.io` or `x.com.br` could register or use a passkey for the shared suffix; now the full PSL (tldts, private domains on) decides, and IP hosts allow only themselves (tests).
- FIXED (task 66): Enter on a credit card in the list copied its CVV; it now copies the card number.
- FIXED (task 69): CSV export silently dropped every card/identity/bank/custom field; they now go into the notes column.
- FIXED (task 75, during the headless check): the editor's reuse hint could show the answer for an older password value; late answers are now dropped.
- OK as is: `items.clearHistory` and `items.passwordUses` are outside the content-script allowlist (covered by the generic test), need an unlocked vault and never return secrets (`passwordUses` returns a count only); the weak-PIN report carries the PIN length, never the PIN; the Watchtower ignore list stores item ids only, device-local; the Win32 clipboard write frees its memory when `SetClipboardData` fails and owns the clipboard through the app window; `set_hotkey`, `autostart_*` and `write_clipboard` are callable only by the app's own page; the Run value is HKCU only, a quoted exe path plus `--hidden`.
- ACCEPTED: if Windows refuses the clipboard to Rust, the desktop copy falls back to the WebView write, which Windows may keep in clipboard history (copying keeps working). "Geçmişi temizle" removes old versions from the vault and, through sync, from other devices, but the encrypted daily backups (server `/data/backups`, 14 days; desktop `Documents\PassVault Backups`) still hold earlier blobs until they age out. CSV export does not escape spreadsheet formulas (`=`, `+`, `-`, `@` at the start of a value): escaping would change real passwords; open exported CSVs as text or import them, do not open them in Excel. Archived items are still audited by Watchtower (they can still be used on their sites).

## 19. Added later on night 2 (2026-12-17, tasks 50-75)
- Autofill menu: with several logins for one site each row shows its username; card/identity rows show the last four digits / email (`src/content/trigger.ts`).
- Import: Apple Passwords / iCloud Keychain CSV (TOTP from `OTPAuth`) and Firefox CSV are recognised automatically (`src/core/portability/detect.ts`, `importers.ts`).
- Tags: rename (merging into an existing tag) or delete a tag across all items, trash included, from Settings > Etiketler (`tags.rename`, `tags.delete`).
- Item types: Bank account in the editor (bank name, account holder, IBAN, SWIFT/BIC, hidden PIN); IBAN checked with mod 97 as a non-blocking hint; list subtitle shows the IBAN's last four. Card numbers and IBANs are shown in groups of four in item detail (display only).
- Item detail: Duplicate ("… (kopya)", opens in the editor), Archive / Unarchive; archived items show only under the list's Archive chip and are never suggested for autofill. History screen: "Geçmişi temizle" drops every earlier version of one item (`items.clearHistory`).
- Search ignores accents and Turkish dotted/dotless i (`foldSearch` in `src/core/vault/store.ts`).
- Vault list keys: Enter copies the right value per type (password, card number, IBAN, identity email), Alt+Enter copies a login's username, Shift+Enter the 2FA code (`src/popup/shortcuts.ts`). Extension popup lists the current tab's logins first under "Bu site".
- Editor: the generate button uses the generator's remembered settings (PIN fields always get a PIN); a hint warns when the typed password is already used by other items (`items.passwordUses`, count only).
- Watchtower: "Yoksay" hides one item from one category (device-local `pv:wt-ignore`, undo under "Yoksayılanlar"; the score counts only what is shown); new "Zayıf PIN'ler" category for guessable card/bank PINs (`isWeakPin`).
- Master password inputs warn "Caps Lock açık" (`src/lib/capslock.ts`). Revealed secrets hide again after 20 s or as soon as the window loses focus or is hidden.
- Settings shows only what works where it runs (autofill and lock-on-browser-close in the extension; email aliases not in the web app). CSV export writes the fields it has no column for into the notes as `Label: value` lines.
- Desktop: window size and position remembered (never off-screen); tray menu "Kilitle"; "Windows açılınca başlat" (HKCU Run value, starts hidden in the tray with `--hidden`); configurable show/hide hotkey (`set_hotkey`, stored per device as `pv:hotkey`); copied secrets are written with Windows' clipboard-history and cloud-clipboard exclusion formats (`write_clipboard`, falls back to the WebView write).
- Passkeys: the rpId check uses the full Public Suffix List (see section 18).

## 20. Added at the end of night 2 (2026-12-17, tasks 78-91)
- Navigation: "Geri" on an item opened from Watchtower returns to Watchtower, also after its history or editor.
- Keys: Ctrl+L locks from the list (search box too); in the editor Ctrl+S saves and Esc cancels (with unsaved changes the first Esc only warns).
- Search box filters: `tag:iş`, `type:kart` (hesap/giriş, parola, not, kimlik, banka, passkey; English words too), `is:fav`, `is:arch`, `has:2fa`; the rest is text search (`parseSearch`).
- Vault list: "2FA" mark on items with a one-time password (`otp` flag in the encrypted meta, backfilled in memory for older entries); tag chips collapse to the 6 most used with "+N daha"; a "Parolayı kopyala" button on login rows (hover, focus, selected row, always on touch screens); the empty vault offers "Yeni giriş" and "İçe aktar" (opens Settings at Import/Export, `src/lib/openSettings.ts`).
- Extension popup: Settings (gear) button in the dock (desktop and web keep their own gear).
- Item detail: created date, last change and this device's last use (from before the current open).
- Generator: "Bununla yeni giriş" opens a new login with the generated password filled in.
- Import: preview shows counts per type ("3 giriş · 1 kart · 1 not"); the whole file is written to the vault in one storage write (`VaultStore.saveItems`; a 2000-item import went from ~25 s to ~0.25 s).
- Accessibility re-checked after these changes: `npm run a11y` and axe on the new states (empty list, 2FA mark, tag chips, ignored warnings, dates, editor hints, Caps Lock) report 0 violations in light and dark.
- Desktop window (tasks 93-95): website links open in the default browser (`open_url`, http/https only, re-checked in Rust; WebView2 refuses new windows otherwise); F5 / Ctrl+R no longer reload the app (which locked the vault and dropped unsaved edits); the WebView's own right-click menu shows only on text fields and selected text (`desktop/links.ts`).
- Also (tasks 97-101): Home/End in the list, Esc steps back from sub-screens (to Watchtower when the item came from there), Ctrl+E edits the open item; the Watchtower ignore list forgets deleted items; after unlocking, a red banner says how many wrong master passwords were tried since the last unlock (unlock throttle counter, this browser session).
- Clipboard (task 102): locking the vault clears a copied secret that is still waiting for its timed clear; without a pending copy the clipboard is left alone.
- Copy feedback (tasks 103-104): list copy notices say when the clipboard clears; Settings shows the clear time readably ("45 sn", "Hiçbir zaman").

## Screens and sync (2027-01-02)

- Sync is immediate both ways: a save uploads at once, and the server tells the other open devices over the vault's event stream, and their lists refresh by themselves. Nothing is sent when nothing changed. A change made right before locking is still uploaded.
- Merging works on version ids, so two devices that edited different fields of one item both keep their change; a removed attachment can come back if the other device edited the item meanwhile.
- Editor: an unsaved draft survives the lock screen and a visit to Settings. Fast typing plus Enter in the search waits for the right list.
- Sync switched off on this device is shown in the list; Settings can switch it on again. The inbox shows your account ID, which others need to share with you.
- Import: a 2FA secret that is both a field and the item's own code is stored once; Android app addresses (`androidapp://`) are kept and do not block saving.
- Import keeps the vault under the server's 16 MB limit when this device syncs: files that do not fit are left out and named. Of two identical copies in a file, the one in use counts, not the archived one. The items come first, files get the room that is left; importing the same file again adds no copies and brings the files that were left out once they fit.
- The account's share key is the one that reached the server first; a device publishes its key only after a sync that stored it there.
- The alias API key belongs to the provider it was saved for and is never sent to the other one.
- Watchtower keeps the last online breach result instead of showing "no breaches" when the check could not run.

## Native iOS app (2027-01-01)

- Every screen is SwiftUI (`ios/App`): vault list, item detail and editor, generator, security audit, account and sync, import/export, trash, tags, passkeys, shared items, Emergency Kit. No page of the web UI is in the app.
- Encryption, storage, sync and audit are the same TypeScript core as on the other platforms. It runs in a web view that shows nothing (`ios/App/Engine.swift`) and answers JSON calls (`ios/web/api.ts`). Items are merged in the core on save, so passkeys, attachments and history never pass through the screens' item model.
- Face ID / Touch ID: the master password is sealed with a Keychain secret that needs the biometric on every read and dies when the enrolled face or finger changes.
- Auto-lock by wall clock on return to the app; a cover hides the screen in the app switcher; copied secrets stay on the device, expire after the clipboard setting, and are cleared on lock.
- AutoFill extension (`ios/AutoFill`): passwords, one-time codes, and passkeys (sign in and create), each after Face ID. A new passkey waits in the Keychain and moves into the vault at the next unlock.
- 2FA codes: scan with the camera, read from a photo, or paste.
- Tests: `ios/Tests` (unit) and `ios/UITests` (a walk through the app that keeps screenshots, dark mode with an accessibility audit, Face ID in the simulator); both run in CI.
- Not checked on a real iPhone yet: AutoFill in Safari and apps, passkeys with real sites, the camera scanner.

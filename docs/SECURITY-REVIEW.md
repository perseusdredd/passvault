# PassVault Security Review (adversarial, source-level)

Scope: `src/core/crypto`, `src/core/vault/store.ts`, `src/content/passkey/*`, `src/background/*`, `src/content/autofill/*`, plus `wxt.config.ts`, `chromeStorage.ts`, `popup/api.ts` where they touch the invariants in `docs/ARCHITECTURE.md` ("Security model"). Read-only review of the code as it exists today. Line numbers are 1-indexed per file.

**Overall posture: MODERATE, not yet ready for real secrets.** The primitives are sound: Argon2id, HKDF two-secret derivation, AES-GCM with random IVs, per-item keys. The weaknesses are in the trust boundaries around them. The background accepts any extension-context message at face value. Origin matching is too loose for autofill. Passkey signing needs no user consent. Sync-blob merging does not bind meta to data. Fix H1 to H5 before any beta.

| Severity | Count |
|----------|-------|
| Critical | 0 |
| High     | 5 |
| Medium   | 10 |
| Low      | 8 |
| Info     | 4 |

---

## Findings (most severe first)

### H1. High: Background RPC has no sender validation; origin and ids are caller-asserted
- **Location:** `src/background/router.ts:44-50` (`_sender` is ignored); `src/background/handlers.ts:58,72,97,121,38,32,90`
- **Issue:** `registerRouter` dispatches every well-formed envelope from any extension context (popup, options, any content script in any tab or frame) to any handler. Nothing checks `sender.url`, `sender.tab` or `sender.frameId`. The handlers trust payload fields:
  - `passkey.get/create` take `origin` from the payload.
  - `secret.reveal` and `items.get` return any item by id, with no check that the item matches the requesting page.
  - `vault.unlock`, `vault.create`, `vault.lock` and `settings.set` are reachable from content scripts.
- **Attack/Impact:** A renderer compromise, or any bug in a content script, which runs in every page (`autofill.content.ts:6` matches `<all_urls>`, all frames), gives the attacker the full bus:
  - `items.get` returns every item, including `passkey.privateKey` and `totp` secrets, as plaintext.
  - `passkey.get {origin:'https://bank.com', options}` signs a valid assertion for any site. The page-sourced origin check is bypassed because the background never compares `origin` to `sender.url`.
  - `settings.set {autoLockMinutes:0}` disables auto-lock.
  - On first run, `vault.create` lets the attacker choose the master password.
  - This breaks the documented rule that "content scripts request a specific secret".
- **Fix:**
  1. In `registerRouter`, enforce a per-method policy keyed on sender:
     - Extension pages (`sender.url` starts with `chrome.runtime.getURL('')`, no `sender.tab`) may call everything.
     - Content scripts (`sender.tab` set) may call only `items.forOrigin`, `secret.reveal`, `totp.now`, `passkey.*`.
  2. For content senders, derive the origin from `new URL(sender.url).origin` (and `sender.frameId`). Never accept a payload origin.
  3. In `secret.reveal` and `totp.now`, require that the item matches the sender origin (`uriMatchesOrigin`) and that the field is a login username, password or TOTP field.
  4. Block `items.get`, `items.list`, `settings.set`, `vault.*` and `items.import` for content senders.

### H2. High: Passkeys are signed silently, with no user presence, and UP/UV flags are forged
- **Location:** `src/background/handlers.ts:121-152`; `src/content/passkey/webauthn.ts:101,152`; `src/content/passkey/messages.ts:76-79`; `src/content/passkey/bridge.ts:48`
- **Issue:** When the vault is unlocked and a passkey matches, `passkey.get` returns an assertion with no prompt. `mediation:'silent'` and conditional mediation are ignored, and there is no user-activation check. Authenticator data always sets `FLAG_UP|FLAG_UV` (`webauthn.ts:152`) although no presence or verification happened. `passkey.create` likewise silently mints and stores a credential. The `nonce` handshake is not authentication. It is visible to every script in the page (`mainWorld.ts:58,258`). Any page script can post `{source:'passvault-webauthn-main',dir:'req',...}` straight to the bridge, since `isRequest` only checks a constant string.
- **Attack/Impact:** An XSS payload or a malicious third-party script on a site where the user has a passkey, while the vault is unlocked, can fetch a challenge, obtain a signed assertion with UV=1 and authenticate a fresh session. That bypasses the user-verification and step-up re-auth the RP believes it enforced. A native authenticator would require a gesture and a prompt. A malicious page can also fill the vault with junk passkeys via `create`.
- **Fix:**
  1. Require an explicit confirmation UI for every create and get. Use a popup or browser-action window in the extension context, never page-reachable. The prompt should show the rpId, the account and the origin.
  2. Require `navigator.userActivation.isActive` in the MAIN-world wrapper, and pass a "user confirmed" token from the extension UI.
  3. Set the UV flag only when the user actually re-entered the master password or used a biometric. Otherwise clear the bit and honor `userVerification:'required'` by refusing or prompting.

### H3. High: Origin matching ignores scheme and port, so autofill works on `http://` and any port
- **Location:** `src/core/vault/store.ts:86-92` (`host`), `:90-93` (`domain`); `src/entrypoints/autofill.content.ts:6`
- **Issue:** `host` compares only `hostname`. `domain` compares only `baseDomain`. The scheme is dropped. The content script runs on `<all_urls>`, including plain `http:`. `exact` is the only mode that compares the scheme.
- **Attack/Impact:** A saved `https://bank.com` login is offered on `http://bank.com`, which a network attacker can serve or MITM on public WiFi. After the user picks the entry from the inline menu, the password is typed into a cleartext page and is visible to the attacker or any injected script. The same hole applies to a different port (`https://bank.com:8443`) and to any local service (see M3 for passkeys on localhost).
- **Fix:**
  1. In `uriMatchesOrigin`, require `o.protocol === 'https:'` unless the saved URI itself is `http:` with an explicit match. Allow `http:` only for localhost or a per-item opt-in.
  2. Compare `port` (effective port) in `host` and `domain` modes.
  3. Refuse to fill non-HTTPS origins by default, or show a warning that needs explicit confirmation.

### H4. High: `domain` matching uses a tiny hand-rolled suffix list; default for imports
- **Location:** `src/core/vault/store.ts:65-77`; imports default to `domain` at `src/core/portability/importers.ts:24`
- **Issue:** `SECOND_LEVEL` is 10 labels. There is no Public Suffix List, no private-suffix handling, and no support for suffixes such as `me.uk`, `gen.tr`, `gob.mx`, `ltd.uk`.
  - `alice.github.io`, `evil.github.io`, `x.vercel.app`, `y.vercel.app`, `*.herokuapp.com`, `*.pages.dev`, `*.netlify.app`, `*.blogspot.com` and `*.azurewebsites.net` all collapse to the shared parent.
  - Every item imported from another manager is stored with `match:'domain'`.
- **Attack/Impact:** The user's credentials for `app.vercel.app`, a hosted dev tool or `me.github.io` are offered on any attacker site at `*.vercel.app` or `*.github.io`. The attacker registers a free subdomain, and the user chooses the entry from the inline menu. The attacker reads the filled password. This is cross-tenant credential theft on shared-hosting platforms.
- **Fix:**
  1. Bundle the Public Suffix List (for example `tldts` or `psl`, including the private section) and compute the registrable domain with it.
  2. Make `host` the default for imported items. Treat `domain` as an explicit opt-in.
  3. Add tests for `a.github.io`/`b.github.io`, `a.me.uk`/`b.me.uk` and `x.co.uk`.

### H5. High: `importBlob` does not bind item meta, data and key together; replay and destruction by a hostile sync server
- **Location:** `src/core/vault/store.ts:454-477` (especially `:459`, `:464`, `:472`)
- **Issue:** The merge decision uses the `updatedAt` inside `r.meta`. The stored `data: r.data` (line 472) is never opened or verified. `meta`, `wrappedItemKey` and `data` are three independently sealed objects. Meta and data AADs bind only the id, not a version, and not each other. The wrapped item key is sealed with no AAD (see M10). Because the key never changes across edits, any older `data` for the same id still authenticates.
- **Attack/Impact:** The server is untrusted by the threat model. It can pair a valid new `meta` with:
  - Garbage `data`. The local copy is replaced (local `updatedAt` is older), the item becomes undecryptable, and the user permanently loses the item once the corrupt copy is the one saved and synced.
  - An old but valid `data` (a captured earlier version). This silently rolls the password back to a previous, possibly compromised one, while the UI shows a recent date.
  - `wrappedItemKey` from another version. It can only substitute keys sealed under the same vault key, but no check detects it.
- **Fix:**
  1. Put a monotonic per-item version and a hash of `data.ct` inside the `meta` plaintext. Alternatively seal one envelope `{meta, version, dataHash}` and verify before accepting.
  2. Before accepting an item, run `openItem` on the remote entry (unwrap, decrypt, check the id and version fields) and refuse to replace local data if verification fails.
  3. Include `id`, `vaultId` and `version` in the AAD of `data` and of `wrappedItemKey`.
  4. Keep a per-account high-water mark to detect blob rollback.

---

### M1. Medium: `startsWith` match is a raw string prefix; unanchored `regex`
- **Location:** `src/core/vault/store.ts:94-97`, `:102-110`
- **Issue:** `startsWith` lower-cases both strings and tests `o.href.startsWith(prefix)`, or `origin.startsWith(prefix)`. A saved prefix `https://bank.com` matches `https://bank.com.evil.io/` and `https://bank.community`. `regex` is `new RegExp(uri.href)` with no anchoring, so an entry like `bank\.com` matches `evil.com/bank.com`'s origin only if it appears in the origin. In this code it matches `bank.com.evil.io`.
- **Attack/Impact:** Look-alike domain phishing against anyone using these modes. Regex entries from imports or sync can also contain catastrophic patterns (`(a+)+$` against a 253-char hostname), which would hang the service worker (Low ReDoS).
- **Fix:** Compare parsed URLs. For `startsWith`, require the origin to be equal and the path to be a segment-boundary prefix. Anchor regexes (`^(?:…)$`) and run them only against `origin`. Reject nested quantifiers, or evaluate them in a time-limited manner.

### M2. Medium: rpId is never validated against the origin
- **Location:** `src/content/passkey/webauthn.ts:85` and `:147`; `src/background/handlers.ts:125`
- **Issue:** `createCredential` takes `options.rp.id` unchecked. The WebAuthn rule that rpId must be a registrable-domain suffix of the origin's host is not enforced, and public suffixes such as `com` are not rejected. `getAssertion` only checks `rpId === record.rpId`, which compares the request to the stored value, not to the origin.
- **Attack/Impact:** `evil.com` can register a credential with `rp.id='bank.com'`. The authData then carries `SHA-256('bank.com')`. It is stored as a "bank.com" passkey, which is confusing for the user and wrong for the RP. Today the host match on the passkey's own URI (`handlers.ts:112`) happens to stop evil.com from using real bank.com passkeys. That protection is accidental and breaks if a passkey item ever gets a `domain`, `startsWith` or `regex` URI (via the editor or import). The reverse also fails. A passkey created at `login.example.com` with `rp.id='example.com'` is not usable at `www.example.com`, which a real authenticator allows.
- **Fix:**
  1. In both `createCredential` and `getAssertion`, require `host === rpId || host.endsWith('.' + rpId)` and reject if rpId is a public suffix (PSL).
  2. Look up passkeys by `rpId` plus the suffix rule, not by saved-URI match.
  3. Keep `userHandle` and `credentialId` checks.

### M3. Medium: Passkey signCount handling: collisions, rollback and history pollution
- **Location:** `src/background/handlers.ts:139-147`; `src/content/passkey/webauthn.ts:149`; `src/core/vault/store.ts:334-339`
- **Issue:**
  1. `signCount` is read, incremented and written back non-atomically across two awaits, with no lock around the get-then-save. Two concurrent `passkey.get` calls produce the same counter.
  2. The counter lives inside the synced item. After `importBlob`, last-writer-wins on `updatedAt` can restore a lower count from another device.
  3. Each get calls `saveItem(chosen)`. That snapshots the previous full item, including the private key, into `history`, capped at 50. After 50 logins the genuine password-change history is evicted.
- **Attack/Impact:**
  1. RPs that enforce counters (about 1 in 5 do) flag a cloned authenticator or lock the account when synced devices reuse or decrease a counter.
  2. Accidental or hostile rollback of the counter weakens clone detection.
  3. Real item history is overwritten, and 50 sealed copies of the private key sit in the blob.
- **Fix:** Return `signCount = 0` always, as synced platform passkeys do. If counters are kept, store them in a separate monotonic record and merge by `max()`. Do not route counter updates through `saveItem`'s history snapshot.

### M4. Medium: Secret Key stored next to the blob, readable from content-script contexts
- **Location:** `src/core/vault/chromeStorage.ts:5,30` (`pv:sk` and `pv:blob` in `chrome.storage.local`)
- **Issue:** The second secret is stored in cleartext alongside the ciphertext in the same area. By default `chrome.storage.local` is readable from content scripts (it is not restricted to trusted contexts). The two-secret property then only protects against a server, not against a local or renderer-level attacker.
- **Attack/Impact:** Malware running as the user, a stolen unencrypted profile, a compromised content script or a backup sync reads both files. An offline attack then falls back to Argon2id plus the master password alone. A weak master password is crackable at about 3 hashes per second per GB of memory.
- **Fix:**
  1. Call `chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})` at startup so content scripts cannot read it.
  2. Wrap the Secret Key with an OS-bound key where possible (WebAuthn PRF, or a platform keystore in a native companion).
  3. Document the residual risk honestly: the Secret Key adds no protection against a local attacker.

### M5. Medium: No throttling on `vault.unlock`, and the worker supplies the Secret Key
- **Location:** `src/background/handlers.ts:38-42`; `src/core/vault/store.ts:203-216`
- **Issue:** Any RPC caller can try unlimited master-password guesses. The store reads the Secret Key from storage itself (`:207`), so the caller does not need it. There is no attempt counter, backoff or lockout.
- **Attack/Impact:** A compromised content script (H1) turns the two-secret scheme into single-secret guessing. Speed is bounded only by one Argon2id run (about 0.3 s), so roughly 10 guesses/sec/core.
- **Fix:** Limit `vault.unlock` to extension pages (H1). Add exponential backoff persisted in `chrome.storage.session`, and a hard lockout after N failures that needs the Secret Key to be re-entered.

### M6. Medium: Lock races and zeroization gaps
- **Location:** `src/core/vault/store.ts:250-253` (`lock`), `:203-241` (`unlock`), `:354` (`index.set`), `:368` (`jsonBytes(item)`), `:310-315` (`getItem`); `src/core/crypto/engine.ts:110,126`
- **Issue:**
  1. `lock()` is not serialized. An auto-lock alarm that fires during `unlock()` (Argon2 takes 0.3 s or more) is overwritten when `unlock` later sets `unlocked = true`. The vault ends up unlocked after lock was requested.
  2. `saveItem` re-populates `this.index` (`:354`) after `lock()` cleared it mid-flight, leaving titles and URIs in memory while the state reads "locked" until the next unlock.
  3. Item and vault keys are created and imported with `extractable: true` (`engine.ts:110,126`), so any code in the worker can export them.
  4. The plaintext JSON bytes passed to `seal` (`store.ts:368`) are never zeroed. Decrypted JS strings (passwords, base64 private keys) cannot be zeroed at all.
- **Attack/Impact:** The vault stays reachable after the user or timer locks it. Residual plaintext lingers in the worker heap after lock.
- **Fix:**
  1. Route `lock()` through `exclusive` with a generation counter. Every async step checks that the generation is unchanged before committing.
  2. Use native `wrapKey`/`unwrapKey` with non-extractable AES-GCM keys, so raw key material never enters JS.
  3. Zero the buffers from `jsonBytes` after `seal`.
  4. Terminate the worker on lock if needed.

### M7. Medium: Clipboard clearing runs in the popup and dies with it; background clearer is dead code
- **Location:** `src/popup/api.ts:28` (`window.setTimeout`); `src/background/lifecycle.ts:91-110` (`createClipboardClearer`, never imported); `CLIPBOARD_ALARM` has no `onAlarm` handler
- **Issue:** Copy-to-clipboard is a popup `setTimeout`. The popup is destroyed when it loses focus, normally right after the user pastes, so the clear never runs. The setting `clipboardClearSeconds` (default 45) is ignored by `copyText`, which hard-codes 30 s. `readText()` also needs focus and permission.
- **Attack/Impact:** Passwords stay on the clipboard indefinitely, readable by any app or clipboard-history tool.
- **Fix:** Have the popup send `clipboard.copied` to the background. The background owns the timer and clears via an offscreen document, and handles the alarm backstop. Honor `clipboardClearSeconds`. Add a `CLIPBOARD_ALARM` `onAlarm` listener. Mark copies as sensitive where the platform supports it.

### M8. Medium: `items.import` and `items.save` trust caller-supplied ids and history
- **Location:** `src/background/handlers.ts:154-163` and `:60-63`; `src/core/vault/store.ts:322` and `:334`
- **Issue:** Each imported item keeps its own `id` (`saveItem` uses `item.id || randomUUID()`). If it collides with an existing id, the existing item is silently overwritten (its old content only survives as a history snapshot). `item.history` is accepted from the caller when no prior exists (`:334`) and is sealed back as-is, so arbitrary `Sealed` objects can be injected. There is no shape validation of `VaultItem`. `items.import` also forces `vaultId` to the first vault, ignoring the user's choice.
- **Attack/Impact:** A malicious CSV or JSON import, or a content script via H1, overwrites existing credentials or plants forged history.
- **Fix:** Assign a fresh `crypto.randomUUID()` for every imported item (or detect collisions and ask). Strip `history`, `createdAt` and `updatedAt` from callers. Validate with a schema (for example zod) at the RPC boundary.

### M9. Medium: Hard delete has no tombstone, so deleted items resurrect; LWW trusts remote clocks
- **Location:** `src/core/vault/store.ts:390` (`blob.items.filter`); `:454-477` (`importBlob`)
- **Issue:** `importBlob` only adds or updates items. It never removes. A hard-deleted item is gone locally but the next sync from any device or server copy that still has it brings it back. The reverse also fails: a deletion on one device never propagates. Newer-wins uses the `updatedAt` inside meta. A device with a skewed clock, or a hostile one holding the key, can pin an item with a far-future `updatedAt` so that all other edits lose until `+1` bumps catch up.
- **Attack/Impact:** Deleted secrets, for example a password the user purged after a leak, come back. An attacker with a stale blob copy can re-introduce them.
- **Fix:** Write tombstones `{id, deletedAt, version}` into the blob and honor them in `importBlob`. Use per-item versions or hybrid logical clocks, and cap accepted `updatedAt` at `now + skew`.

### M10. Medium: Wrapped keys carry no AAD, so they are not bound to their id or vault
- **Location:** `src/core/crypto/engine.ts:114-121` (`wrapKey` calls `seal` without AAD); `src/core/vault/store.ts:182,367`
- **Issue:** `wrappedKey` for vaults and `wrappedItemKey` for items are sealed with no associated data. Only item `data`, `meta`, history and `unlockCheck` carry AAD. Entries of the same kind are interchangeable under one wrapping key.
- **Attack/Impact:** An attacker with blob write access (a hostile server or local malware) can swap wrapped keys between vaults (causing silent decrypt failures: `unlock` skips undecryptable items at `store.ts:231`, hiding the damage) or attach a known old wrapped key to a different version of an item. Tampering becomes silent data loss.
- **Fix:** Use `aad = "pv:wrap:vault:"+vaultId` and `"pv:wrap:item:"+vaultId+":"+itemId`. Surface a visible "N items failed to decrypt" integrity warning instead of a silent skip.

---

### L1. Low: KDF parameters read from storage with no floor or ceiling
- **Location:** `src/core/crypto/engine.ts:45-58`; `src/core/vault/store.ts:212`
- **Issue:** `kdf.iterations`, `memoryKiB` and `algo` come straight from the stored blob. `pbkdf2` with `iterations:1` is accepted. Unbounded `memoryKiB` can crash the worker. When sync arrives (P3), a new device will take these from the server.
- **Impact:** A hostile server can downgrade KDF cost for a fresh device (weakens defense in depth against local theft) or cause a memory DoS.
- **Fix:** Enforce minimums (Argon2id at least 64 MiB, t>=3; PBKDF2 at least 600k) and a maximum. Bind `kdf` into the `unlockCheck` AAD so changes are detected.

### L2. Low: Internal error text is returned to pages
- **Location:** `src/background/handlers.ts:117,150`; `src/background/router.ts:35`; `src/content/passkey/mainWorld.ts:157,172`
- **Issue:** `e.message` flows from the worker to the page as the `DOMException` message (for example `SecurityError: rpId mismatch`, `Invalid URL`, `vault is locked`). Errors also reveal the lock state.
- **Impact:** Pages can fingerprint the extension, its lock state and the internal logic.
- **Fix:** Map errors to a fixed set of codes. Send `NotAllowedError` with a generic message to the page. Log details only in the worker.

### L3. Low: Autofill visibility check is weak
- **Location:** `src/content/autofill/detect.ts:184-190`, `:225`
- **Issue:** `isVisible` only tests offset size and `display`/`visibility`. Fields that are `opacity:0`, positioned off-screen, clipped, 1x1 or covered pass. The code comment admits this.
- **Impact:** On a page where an attacker can inject markup (XSS, user content, an ad network), invisible username and password fields get filled and harvested after a single legitimate pick.
- **Fix:** Add an `IntersectionObserver` and `getBoundingClientRect` and `elementFromPoint` checks, minimum size, opacity and clip checks. Fill only fields the user focused or that are in the picked form.

### L4. Low: Inline menu host is styleable and positionable by the page
- **Location:** `src/content/autofill/inlineMenu.ts:36,141`
- **Issue:** The shadow root is closed, which is good. But the `<passvault-menu>` host element sits in the page DOM, and page CSS applies to it (`opacity:0`, `pointer-events`, `transform`, `z-index`). The `mousedown` handler (line 72) does not check `isTrusted`.
- **Impact:** Clickjacking: the page hides the menu and lures the user into clicking where the menu row sits, which fills the form with the saved credentials. This only matters on an origin that matched, so the damage is limited to what that origin could already receive.
- **Fix:** Apply `all: initial !important` on the host and re-assert important inline styles. Add a `ResizeObserver` or `MutationObserver` to detect tampering. Check `e.isTrusted` on row events. Consider rendering the menu in an extension-origin iframe or popover.

### L5. Low: Regex URIs can hang the worker
- **Location:** `src/core/vault/store.ts:102-110`
- **Issue:** The 500-char limit does not prevent catastrophic backtracking, and the pattern is tested against an attacker-chosen hostname.
- **Impact:** Service worker hang (DoS of the whole extension).
- **Fix:** Drop `regex`, or use a linear-time engine (RE2 via WASM) with a timeout.

### L6. Low: Manifest is over-permissioned
- **Location:** `wxt.config.ts:20-30`
- **Issue:** `tabs`, `webNavigation`, `scripting`, `contextMenus` and `activeTab` plus `<all_urls>` host permissions. The code shown does not use `scripting` or `webNavigation`.
- **Impact:** A larger blast radius if any extension context is compromised, and a harder store review.
- **Fix:** Remove unused permissions and use `activeTab` plus optional host permissions. Add an explicit `content_security_policy.extension_pages` of `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` for hash-wasm.

### L7. Low: Passkey create/get edge-case behavior
- **Location:** `src/content/passkey/webauthn.ts:31,86,107`; `src/content/passkey/mainWorld.ts:360-367`
- **Issue:**
  1. `excludeCredentials` is ignored, so duplicate registration is possible.
  2. A request without ES256 throws `NotAllowedError` (line 86) instead of falling back to the native authenticator.
  3. `crossOrigin` is always `false` and `topOrigin` is never set, although the script runs in all frames. No permissions-policy check is applied.
  4. `isUserVerifyingPlatformAuthenticatorAvailable` and `isConditionalMediationAvailable` always return `true`.
- **Impact:** Sites that need RS256 break. Sites are told UV or conditional UI is available when it is not. Cross-origin iframe use is not modeled.
- **Fix:** Honor `excludeCredentials`. Return the `declined` fallback for unsupported algorithms. Set `crossOrigin` and `topOrigin` correctly (require the `publickey-credentials-get` policy in iframes). Report capabilities truthfully.

### L8. Low: Opaque origins and port-insensitive passkey lookup
- **Location:** `src/content/passkey/bridge.ts:19`; `src/background/handlers.ts:112,127`
- **Issue:** Sandboxed frames report `window.location.origin === 'null'`, and `new URL('null')` throws, so the user sees an error instead of a fallback. A passkey saved with `match:'host'` is offered to every port of the same hostname (`http://localhost:3000` versus `http://localhost:9999`).
- **Impact:** Minor functional bug. A malicious local service on another port can obtain assertions for `localhost` passkeys (they carry its own origin in `clientDataJSON`, so only the dev app that trusts it is exposed).
- **Fix:** Return `declined` for an opaque origin. Store and compare the full origin (scheme, host and port) in passkey URIs.

---

### I1. Info: Extension detectable and downgradable from the page
- **Location:** `src/content/passkey/mainWorld.ts:134-137`
- **Detail:** `window.__passvaultWebauthn` is a page-visible fingerprint. A page can pre-set it to `true` before `document_start` scripts run, which silently disables the override (downgrade to the native authenticator). Immediate vs delayed assertion timing also leaks "vault unlocked and has a passkey for this site".
- **Fix:** Use a non-enumerable `Symbol`-keyed or closure-scoped flag. Add a small random delay or a consent UI.

### I2. Info: KDF parameters are adequate but fixed
- **Location:** `src/core/crypto/engine.ts:80-89`
- **Detail:** Argon2id 64 MiB, t=3, p=1, 16-byte random salt, 32-byte output. This is acceptable (above OWASP minimums). There is no per-device calibration and no re-key (master-password change) or KDF-upgrade path, so existing accounts cannot move to stronger parameters later.
- **Fix:** Add a versioned `kdf` field and a re-wrap flow.

### I3. Info: Blob metadata leakage
- **Location:** `src/core/vault/types.ts` (`AccountBlob`)
- **Detail:** Item ids, vault ids, item count, ciphertext sizes and the blob `updatedAt` are plaintext. Titles and URIs are sealed, which is correct.
- **Fix:** Pad ciphertext to size buckets if metadata privacy matters.

### I4. Info: Untrusted `submit` events
- **Location:** `src/content/autofill/index.ts:106-112`
- **Detail:** `onSubmit` has no `isTrusted` check. A page can dispatch synthetic `submit` events to trigger the (currently stubbed) save prompt.
- **Fix:** Check `e.isTrusted` when the real save prompt is implemented.

---

## Done right

1. **AES-GCM IV hygiene.** `seal` draws a fresh 96-bit IV from `crypto.getRandomValues` on every call (`engine.ts:92`) and never accepts a caller IV. The nonce space per key is not at risk at this usage scale.
2. **Key derivation is two-secret and the account key is non-extractable.** Argon2id (64 MiB, t=3) feeds HKDF-SHA256 with the Secret Key as salt and a domain-separated `info`. The result is a non-extractable `CryptoKey` (`engine.ts:39-73`). Password and intermediate buffers are zeroed in `finally`.
3. **AAD binds ciphertexts to ids.** Item data, meta, history and the unlock check carry AAD (`store.ts:32-34,183,368-369`). Cross-item substitution of data and meta fails authentication. (Gap: wrapped keys, see M10.)
4. **Passkey origin comes from the isolated world, not the page.** The bridge reads `window.location.origin` itself (`bridge.ts:19`). Both sides check `ev.source === window` and pass an explicit `targetOrigin`, so cross-frame `postMessage` injection from a parent or child frame fails. Private keys are stored sealed inside the item and never leave the worker. The page gets only the signed assertion.
5. **Careful UI handling in content scripts.** The inline menu uses a closed shadow root and `textContent` only (no `innerHTML`, `inlineMenu.ts:36,50`). Keyboard events require `isTrusted`, and focus-triggered suggestions require a trusted event. Secrets are fetched per fill and not cached, and `dispatch` guards against prototype-method names with `hasOwnProperty` (`router.ts`). The store enforces `requireUnlocked()` on all reads and writes (the gap is the missing sender policy, H1).

---

## Prioritized remediation list

1. **H1: Add sender-aware authorization in the router.** Enforce per-method policy by sender, derive origins from `sender.url`, and bind `secret.reveal` and `totp.now` to a matching item. This closes the largest class of issues (H1, M5, M8, part of H2).
2. **H2: Gate passkey create and get behind explicit, extension-rendered user consent.** Stop forging UV and fix the page-forgeable bridge handshake.
3. **H3 and H4: Fix origin matching.** Compare scheme and port, refuse fills on non-HTTPS, adopt the Public Suffix List, and default imports to `host`. Also fix `startsWith` and `regex` (M1).
4. **H5 and M10: Make sync merge tamper-evident.** Add per-item versions and data hashes in the sealed meta, verify before accepting, add AAD to wrapped keys, and add a rollback high-water mark. Add tombstones for deletion (M9).
5. **M2 and M3: Passkey correctness.** Enforce the rpId suffix rule with the PSL, send `signCount = 0`, and stop writing counters through item history.
6. **M4 and M6: Harden local secret handling.** Restrict `chrome.storage.local` to trusted contexts, serialize `lock()` with a generation check, and use non-extractable wrapped keys.
7. **M7: Move clipboard clearing into the background.** Use the existing `createClipboardClearer`, wire the alarm and honor the setting.
8. **Cleanups (L1 to L8, I1 to I4):** KDF floors, error mapping, stronger field visibility, trimmed manifest permissions, regex removal, passkey edge cases.

**Overall posture: MODERATE.** The cryptographic core is competent. The authorization, origin-matching and sync-integrity layers around it are not yet at the level the zero-knowledge, phishing-resistant claims in `ARCHITECTURE.md` require.

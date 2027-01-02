# PassVault — Security Remediation Status

Tracks the 27 findings from [SECURITY-REVIEW.md](./SECURITY-REVIEW.md). Updated as fixes land.

## Fixed (verified: full compile clean, 168 tests green, extension builds)

| # | Finding | Fix |
|---|---------|-----|
| H1 | Router had no sender validation | `router.ts` classifies MessageSender → trusted `SenderContext`, fail-closed; content scripts limited to a 6-method allowlist; origin derived from `sender.url`; `secret.reveal`/`totp.now` bound to a matching item origin |
| H3 | Origin match ignored scheme/port | `uriMatchesOrigin` compares scheme + effective port; https-only unless loopback or explicit saved http |
| H5 | Sync blob not tamper-evident | per-item `ver` + `dataHash` inside sealed meta; `importBlob` fully verifies remote items before replacing, skips+warns on failure; merge by (ver, updatedAt) |
| M1 | `startsWith`/`regex` matching loose | same-origin + segment-boundary prefix; regex anchored, origin-only, sandboxed |
| M2 | rpId not validated vs origin | registrable-suffix check in create+get; bare public-suffix rpId rejected |
| M3 | signCount collisions/rollback | assertions always report signCount 0; no history-polluting save on get |
| M6 | Lock races + zeroization | generation counter aborts stale commits; plaintext JSON zeroed after seal |
| M8 | import/save trusted caller ids/history | fresh UUID per imported item; caller history/timestamps stripped |
| M9 | Hard delete resurrected via sync | authenticated tombstones honored + propagated; remote `updatedAt` capped at now+5min |
| M10 | Wrapped keys had no AAD | vault/item keys bound via `pv:wrap:vault:`/`pv:wrap:item:` AAD |
| L1 | KDF params unbounded from blob | kdf bound into `unlockCheck` AAD; importBlob requires identical kdf |
| L2 | Internal errors leaked to pages | passkey/content errors mapped to generic `error`/`declined` |
| L7 | Passkey edge cases | excludeCredentials, unsupported-algo fallback, crossOrigin/topOrigin (effective since 2027-01-02: the frame context comes from the page side) |
| L8 | Opaque origin threw | sandboxed/opaque origin → decline, for every page-facing call (`sender.origin`, 2027-01-02) |
| I1 | Page-visible downgrade flag | replaced with closure-scoped guard |

## Fixed — wave 5

| # | Finding | Fix |
|---|---------|-----|
| H2 | Passkeys signed with no user consent | Every create/get now opens an extension-origin consent window (`consent.html`, page-unreachable) showing rpId/origin/account; signs only on explicit approval; UV flag set only when `verified` |
| H4 | `domain` match used a tiny suffix list | real Public Suffix List via `tldts` (`allowPrivateDomains`), so `a.github.io` ≠ `b.github.io`; imports default to `host` |
| M4 | Secret Key readable from content contexts | `chrome.storage.local.setAccessLevel('TRUSTED_CONTEXTS')` at startup |
| M5 | No unlock throttling | exponential backoff + lockout in `storage.session` |
| M7 | Clipboard clear died with popup | background owns the timer via an offscreen document + alarm; popup/options signal `clipboard.copied`; honors the setting; Chrome also needs the `clipboardWrite` permission for it (added 2027-01-02, checked by `npm run pages`) |

## Deferred (tracked; address before public beta)

| # | Finding | Why deferred / plan |
|---|---------|---------------------|
| H2 (residual) | Real master-password re-verification for UV | consent gate is live; the `ConsentResult` protocol still needs to carry a verified-unlock proof so UV reflects a true re-auth, not just "user typed something" |
| M6.2 | Keys extractable | move to non-extractable `wrapKey`/`unwrapKey` (engine refactor — deferred to avoid destabilizing the crypto core) |
| L3–L6, I2–I4 | field-visibility, menu clickjacking, regex DoS, manifest trim, re-key path | polish pass |

## Accepted trade-offs (2027-01-02)

- An unsaved editor draft stays in the memory of the open popup/window while the vault is locked, so a lock does not throw the work away. It is never written to disk and is gone when that window closes.
- Picking a passkey from the menu under a sign-in field counts as the approval (trusted click inside PassVault's closed menu); no second consent window opens. Creating a passkey always asks in the window.

## Wired in wave 5
- Cross-device **sync** is now called from the background: `sync.register/link/now/disable/status` RPC, a periodic `passvault-sync` alarm, post-save/delete debounced sync, and an options UI (enable, link-kit, link device, sync now). Device creds live in `chrome.storage.local` (never synced/logged). Production still needs SRP/2-secret auth + TLS in place of bearer tokens.

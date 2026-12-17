# PassVault — Architecture

An end-to-end encrypted password manager, delivered first as a **Manifest V3 browser
extension** (Chrome/Edge/Firefox), with a Safari/iOS path planned next. The server never
sees plaintext: it stores only encrypted blobs. All crypto happens on the client.

## Security model (the non-negotiables)

1. **Zero-knowledge.** Master password never leaves the device. Server stores ciphertext only.
2. **Two-secret unlock (1Password-style).** Account Unlock Key is derived from
   `master_password` + a locally-stored high-entropy **Secret Key** (never sent to server).
   This defeats server-side brute force even if the password is weak.
3. **KDF:** Argon2id (via `hash-wasm`) for the master-password → key derivation.
   PBKDF2-HMAC-SHA256 as a fallback where wasm is unavailable.
4. **Cipher:** AES-256-GCM (via Web Crypto `SubtleCrypto`) for item encryption.
   `@noble/ciphers` as audited fallback / for XChaCha20-Poly1305 where needed.
5. **Per-item keys.** Each item is encrypted with its own random key; item keys are wrapped
   by the vault key. Vault keys wrapped by the account key. (Enables sharing without
   re-encrypting everything.)
6. **At rest in the extension:** only the encrypted vault blob + wrapped keys live in
   `chrome.storage`. Decrypted material lives in the service worker's memory only, and is
   zeroed on lock. Auto-lock on idle / timeout / browser close.
7. **No secret ever in a URL, log, or analytics call.**

## Process map (MV3)

```
┌──────────────────────────────────────────────────────────────┐
│ Background service worker  (the ONLY place plaintext exists)   │
│  - crypto engine (derive, unwrap, encrypt/decrypt)            │
│  - vault store (in-memory decrypted index, locked by default) │
│  - message router (RPC from popup / content / options)        │
│  - autolock timers, sync client                               │
└──────────────────────────────────────────────────────────────┘
      ▲ RPC (chrome.runtime messaging, typed)         ▲
      │                                               │
┌─────┴───────┐   ┌───────────────┐   ┌───────────────┴─────────┐
│ Popup (React)│  │ Options (React)│  │ Content scripts (per tab)│
│ vault browser│  │ settings, sync │  │ form detect, inline menu │
│ unlock UI    │  │ import/export  │  │ autofill, passkey bridge │
└──────────────┘  └───────────────┘  └──────────────────────────┘
```

**Rule:** content scripts and UI NEVER hold the master key or decrypted secrets longer than
a single fill. They request a specific secret over RPC; the worker returns just that value.

## Module ownership (so agents don't collide)

| Area | Path | Owner module |
|------|------|--------------|
| Crypto engine | `src/core/crypto/` | key derivation, wrap/unwrap, AES-GCM |
| Vault model | `src/core/vault/`, `src/core/models/` | item types, CRUD, index, search |
| Background RPC | `src/background/` | message router, autolock, lifecycle |
| Autofill | `src/content/autofill/` | form detection, fill, inline menu |
| Passkeys | `src/content/passkey/` | WebAuthn interception, conditional UI |
| TOTP | `src/core/totp/` | RFC 6238 generator |
| Generator | `src/core/generator/` | passwords, passphrases, PINs |
| Watchtower | `src/core/watchtower/` | weak/reused/breached (k-anonymity HIBP) |
| Import/Export | `src/core/portability/` | 1P/Bitwarden/LastPass/CSV |
| Sync | `src/core/sync/`, `server/` | E2E sync protocol + backend |
| Popup UI | `src/popup/` | React vault browser |
| Options UI | `src/options/` | React settings |

## RPC contract

All cross-context calls go through one typed message bus (`src/lib/rpc.ts`). Define every
request/response as a discriminated union. No ad-hoc `chrome.runtime.sendMessage` with
`any`. This is the seam every agent integrates against.

## Build & stack

- **WXT** (Vite under the hood) → MV3 output for Chrome + Firefox, Safari target later.
- **TypeScript strict**, React 18 for UI, Zustand for UI state.
- Crypto: Web Crypto + `@noble/*` + `hash-wasm` (Argon2id wasm).
- Tests: Vitest. Crypto and TOTP modules MUST have unit tests with known-answer vectors.

## Phasing

- **P0 Foundation:** scaffold, RPC bus, crypto engine, vault model, unlock/lock, popup list.
- **P1 Core UX:** item CRUD (all types), generator, TOTP, search/tags/favorites, autofill.
- **P2 Passkeys:** WebAuthn create/get interception, conditional UI, passkey item storage.
- **P3 Sync:** backend (encrypted blob store + SRP/2-secret auth), delta sync, conflict merge.
- **P4 Advanced:** Watchtower, secure sharing, import/export, biometric quick-unlock, vaults.

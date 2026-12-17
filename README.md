# PassVault

An end-to-end encrypted password manager: a **Manifest V3 browser extension** (Chrome, Edge, Opera,
Firefox), a **Windows desktop app** (Tauri 2) and an **installable web app** for phones, all syncing one
vault through a small zero-knowledge server. The server only ever stores ciphertext.

## Features
- **Vault crypto:** Argon2id + a 160-bit Secret Key (two-secret unlock, like 1Password), AES-256-GCM with
  per-item keys, non-extractable WebCrypto keys.
- **Accounts and sync:** sign up with email (mailed code), sign in on a new device with email + master
  password + Secret Key. The server sees only a separate HKDF-derived auth key and encrypted blobs.
- **Autofill:** logins, cards and identities (including `<select>` fields), PSL-correct origin
  matching, per-site match rules and a never-fill list. Also a save/update bar, a right-click menu and
  a Ctrl+Shift+L shortcut.
- **Passkeys:** a software WebAuthn authenticator with a consent window. A locked vault unlocks from
  that same window.
- **2FA:** TOTP codes, import from a QR image, and Google Authenticator export import.
- **Watchtower:** weak, reused and breached passwords (HIBP k-anonymity), plus duplicate detection
  and merge.
- **Import/export:** 1Password (.1pux), Bitwarden, LastPass, Chrome and KeePass. Encrypted JSON export.
- **Other vault features:** item history, attachments, trash, sharing (one-time links and account to
  account), Emergency Kit.
- **Desktop app:**
  - tray icon and global hotkey
  - auto-lock on Windows lock, sleep or idle; clipboard auto-clear
  - Windows Hello unlock
  - daily encrypted local backup
  - start with Windows
- **Web app:** installable (PWA), works offline, locks after time in the background.
- **Languages:** Turkish and English.

## Quick start
```bash
npm install
npm test                 # unit tests (Vitest)
npm run build            # extension → .output/chrome-mv3 (load unpacked)
npm run build:firefox    # → .output/firefox-mv3
npm run desktop:dev      # desktop UI in a browser (Vite)
npx tauri build --no-bundle   # Windows desktop app (needs Rust + MSVC)
npx tsx server/index.ts  # sync server on :8787 (codes print to the console without RESEND_API_KEY)
```
The apps default to the hosted server at `https://vault.numanbayram.com`; any other server can be entered
under *Advanced* on the sign-in and account screens. To run your own server, see
[`server/README.md`](server/README.md) and `server/Dockerfile`.

## Layout
| Path | What |
|---|---|
| `src/` | extension: background (only place keys live), popup, options, content scripts, shared core |
| `desktop/`, `src-tauri/` | desktop app: the same UI over a `chrome.*` shim, Rust shell (tray, Hello, backups) |
| `web/` | installable web app build (service worker, manifest) |
| `server/` | dependency-free Node sync/share/account server |
| `core-rs/` | Rust → WASM core (TOTP) |

## Docs
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): security model and process map
- [`docs/FEATURES.md`](docs/FEATURES.md): feature matrix
- [`docs/SECURITY-REVIEW.md`](docs/SECURITY-REVIEW.md), [`docs/SECURITY-REVIEW-2.md`](docs/SECURITY-REVIEW-2.md), [`docs/SECURITY-STATUS.md`](docs/SECURITY-STATUS.md): reviews and remediation

## Security
PassVault has not had an independent audit. Please report vulnerabilities privately through GitHub's
*Report a vulnerability* (Security tab) rather than a public issue.

## License
[GNU AGPL v3.0](LICENSE). If you run a modified server for others, you must publish your changes.

# PassVault sync server

Zero-dependency Node server (node:http, node:crypto, node:fs). Stores **only opaque
ciphertext**: the client's `AccountBlob` serialized as a string. It never parses the blob,
never sees keys or plaintext, and never logs bodies or tokens. Tokens are stored as SHA-256 hashes.

## Run

    npx tsx server/index.ts            # optional env: PORT=8787 DATA_FILE=./data.json
    # or after compiling: node server/index.js

## API (JSON)

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/accounts` | returns `{ accountId, token }` (201) |
| GET | `/v1/accounts/:id/blob` | Bearer. `{ blob, version }`, or 404 when empty |
| PUT | `/v1/accounts/:id/blob` | Bearer, `If-Match: <version>` (0 for first push), body `{ blob: string }`, returns `{ version }`; 409 `{ version }` on mismatch |
| POST | `/v1/accounts/:id/rekey` | Bearer, email accounts. `{ kdf, authKey, blob, version }`: vault under its new key and the matching login in one step, returns `{ version }`; 409 `{ version }` on mismatch; signs other devices out |
| GET | `/v1/accounts/:id/events` | Bearer. SSE; emits `change` with `{ version }` on each PUT |

401 for a missing or wrong token (constant-time hash compare).

## Security notes

- Ciphertext only. A full server compromise exposes encrypted blobs, never keys or plaintext.
- CORS defaults to `*` for dev. In production set `CORS_ORIGIN` to the exact extension/web origin and serve over TLS.
- Rate limits (in-memory, per IP; HTTP 429): `RL_ACCOUNTS_PER_HOUR` (20), `RL_SHARES_PER_MIN` (60), `RL_INBOX_PER_MIN` (60, per IP), `RL_INBOX_PER_TARGET_PER_MIN` (120, per account). Set `TRUST_PROXY=1` only behind a trusted reverse proxy (the client IP is the last X-Forwarded-For entry, the one your proxy adds).
- One-time shares: `GET /v1/shares/:token` checks expiry before burning; expired shares are never served; non-GET returns 405.
- Bearer tokens are a stopgap. Production should use SRP or the 2-secret scheme so the server holds no reusable credential.
- Browser `EventSource` cannot send an Authorization header, so the client reads the SSE stream with `fetch`.

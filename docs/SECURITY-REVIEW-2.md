# PassVault — Security Review #2 (waves 5–8: sync, consent, sharing, attachments, account sharing)

Adversarial read-only review by 3 reviewers (crypto/sharing, background/authz, server/protocol).
Date 2026-11-20. Scope: the NEW code since Review #1. Review #1 findings are in SECURITY-REVIEW.md.

## Done right
- No un-gated sensitive RPC is reachable from a content script: `CONTENT_ALLOWED` is a 6-method
  allowlist; all share.*/attach.*/account.*/shares.*/sync.*/vault.changePassword/items.history/restore
  are rejected for content senders. Built manifest has no stray web_accessible_resources.
- Server authz is sound: every private route checks the Bearer token against the `:id` in the path;
  one account cannot read/overwrite another's blob, inbox, or pubkey.
- Crypto primitives are sound: RSA-OAEP-2048/SHA-256 wrapping a fresh AES-256-GCM key, random 96-bit IV
  per envelope, AAD binding on vault items.

## Findings (consolidated, most severe first)

### HIGH — account-to-account sharing trust model
- **H-A1 (server-trusted recipient key / MITM).** `share.toAccount` fetches the recipient RSA public
  key from the untrusted server with no pinning/fingerprint/out-of-band check (`handlers.ts` ~307/320).
  A malicious server substitutes its own key → reads every share, re-encrypts to the real key, invisibly.
  → **Needs design (safety numbers / TOFU pinning + fingerprint UX). Deferred for product decision.**
- **H-A2 (unbound adopted keypair).** `importBlob` adopts `accountPublicKey` + sealed `accountPrivateKey`
  when local has none; the public key is plaintext and not bound to the private key (`store.ts` ~848).
  Server pairs a replayed sealed privkey with an attacker pubkey → publishes attacker key → intercepts.
  → **FIXING NOW:** seal {pub,priv} together / AAD-bind, and re-derive pub from priv and verify on adopt+unlock+publish.
- **H-A3 (unauthenticated inbox + sender).** Inbox POST is open and `from` is an unverified free string
  (`server/index.ts` ~182; `hybrid.ts` envelope has no sender auth / context binding, `hybrid.ts:28`).
  → Forged "shared" items (phishing), replay, misdelivery.
  → **PARTIAL FIX NOW:** bind `{to, shareId, ts}` inside the sealed payload; verify `to==me` + dedupe `shareId` on accept.
  Full sender authentication (identity-key signing) **deferred for design.**

### MEDIUM
- **M1 pendingShares not cleared on lock** (`handlers.ts:83`): decrypted share payloads + PKCS8 key string
  linger in worker memory after lock. → **FIX NOW:** clear on every lock transition; re-decrypt on demand.
- **M2 attachment mutex race** (`store.ts:437`): `mutateAttachments` does get-then-save outside `exclusive()`
  → concurrent attachment ops lost. → **FIX NOW:** wrap in the mutex.
- **M3 fake consent verification** (`consent/logic.ts:41`): `verified = password.length>0`; the master password
  is never actually checked, so the WebAuthn UV flag can be set without real verification.
  → **Deferred with the sharing-trust work:** needs the consent protocol to carry a verifiable proof + UI; design item.
- **M4 changePassword bypasses unlock throttle** (`handlers.ts:195`): a password-verification oracle not routed
  through the throttle. → **FIX NOW:** route through throttle + serialize.
- **M5 consent popup spam** (`handlers.ts:479`): any https page can trigger a consent popup per passkey.get call.
  → **FIX NOW:** rate-limit consent requests per origin/time.
- **M6 server has no rate limits / quotas** (`server/index.ts:112/182`): unlimited account creation, inbox spam/DoS.
  → **FIX NOW:** basic per-IP/token rate limits + inbox count/size caps (tighten existing).
- **M7 changePassword gives no revocation** (`store.ts:334`): vault/item keys + Secret Key are not rotated, so old
  blob copies stay decryptable by whoever held the old secrets. → **Deferred:** key-rotation is a larger feature.
- **M8 sync breaks after password change** (`store.ts:750`): KDF salt diverges; other devices fail import forever.
  → **Deferred:** needs a key-rotation/epoch sync flow.

### LOW
- L1 one-time share-burn deletes before the expiry check and on any GET (no method guard) (`server/index.ts:139`). FIX NOW.
- L2 CORS `*` on all routes (`server/index.ts:40`). FIX NOW (make origin configurable; keep permissive only in dev).
- L3 clipboard.copied accepts non-number seconds → cancels instead of clearing (`handlers.ts:601`). FIX NOW.
- L4 attachment b64 size computed without validating base64; name/mime unbounded (`handlers.ts:205`). FIX NOW.
- L5 unbounded inbox aggregate size on the client (`share/account.ts`). FIX NOW (cap records/total).
- L6 autofill `isVisible` weak (opacity/clip/cover) (`detect.ts:186`). Deferred (Review #1 L3).
- L7 sync client trusts server blob/version with no rollback high-water mark (`client.ts:72`). Deferred.

## This pass fixes (wave 10): H-A2, H-A3(partial), M1, M2, M4, M5, M6, L1–L5.
## Deferred for your review (design/product decisions): H-A1 (key authentication UX),
   H-A3 full sender signing, M3 (real consent verification), M7/M8 (key rotation + sync epoch).
   These change the sharing/unlock trust model and want a human decision before building.

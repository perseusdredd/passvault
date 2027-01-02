/**
 * Email accounts for the sync server. Zero-knowledge: the client derives an auth key from
 * master password + Secret Key (separate HKDF branch from the encryption key) and the server
 * keeps only sha256(authKey). The Secret Key gives the auth key >=160 bits of entropy, so a
 * plain hash is enough: a leaked database cannot be brute-forced back to the master password.
 */
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeJson } from './file';

export interface Mailer {
  sendCode(email: string, code: string): Promise<void>;
}

/** Resend (https://resend.com) mailer. Needs RESEND_API_KEY and MAIL_FROM. */
export function resendMailer(apiKey: string, from: string, fetchFn: typeof fetch = fetch): Mailer {
  return {
    async sendCode(email, code) {
      const res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: [email],
          subject: `PassVault doğrulama kodu: ${code}`,
          text: `PassVault doğrulama kodun: ${code}\n\nKod 15 dakika geçerli. Bu isteği sen yapmadıysan bu e-postayı yok say.\n\nYour PassVault verification code: ${code}`,
        }),
      });
      if (!res.ok) throw new Error(`mail send failed: ${res.status}`);
    },
  };
}

/** Dev mailer: prints the code to the server console. Never use in production. */
export const consoleMailer: Mailer = {
  async sendCode(email, code) {
    console.log(`[dev mail] code for ${email}: ${code}`);
  },
};

export interface KdfJson {
  algo: 'argon2id' | 'pbkdf2';
  salt: string;
  memoryKiB?: number;
  iterations: number;
  parallelism?: number;
  keyLen: number;
}

export interface LoginRecord {
  authHash: string; // hex sha256(authKey)
  kdf: KdfJson;
}

interface UserRecord extends LoginRecord {
  accountId: string;
  createdAt: number;
}

interface PendingCode {
  codeHash: string;
  expiresAt: number;
  attempts: number;
}

const CODE_TTL_MS = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;

export const normalizeEmail = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};

/** Accepts only the KDF shapes the client can produce, with sane bounds (no DoS-sized params). */
export function validKdf(k: unknown): KdfJson | null {
  if (!k || typeof k !== 'object') return null;
  const o = k as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  if (typeof o.salt !== 'string' || o.salt.length < 16 || o.salt.length > 64) return null;
  if (!int(o.keyLen, 32, 64)) return null;
  if (o.algo === 'argon2id') {
    if (!int(o.iterations, 1, 20) || !int(o.memoryKiB, 16_384, 1_048_576) || !int(o.parallelism, 1, 8)) return null;
    return { algo: 'argon2id', salt: o.salt, memoryKiB: o.memoryKiB as number, iterations: o.iterations as number, parallelism: o.parallelism as number, keyLen: o.keyLen as number };
  }
  if (o.algo === 'pbkdf2') {
    if (!int(o.iterations, 100_000, 10_000_000)) return null;
    return { algo: 'pbkdf2', salt: o.salt, iterations: o.iterations as number, keyLen: o.keyLen as number };
  }
  return null;
}

/** auth keys are 32 random-looking bytes, base64/base64url */
export const validAuthKey = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9+/_=-]{40,64}$/.test(v);

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class AuthStore {
  private users = new Map<string, UserRecord>();
  private codes = new Map<string, PendingCode>();

  constructor(
    private readonly serverSecret: string,
    private readonly filePath?: string,
    private readonly now: () => number = Date.now,
  ) {
    if (filePath && existsSync(filePath)) {
      for (const [e, u] of Object.entries(JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, UserRecord>)) this.users.set(e, u);
    }
  }

  has(email: string): boolean {
    return this.users.has(email);
  }

  /** New 6-digit code for email; replaces any pending one. */
  issueCode(email: string): string {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.codes.set(email, { codeHash: sha(`${email}:${code}`), expiresAt: this.now() + CODE_TTL_MS, attempts: 0 });
    if (this.codes.size > 10_000) for (const [k, v] of this.codes) if (v.expiresAt <= this.now()) this.codes.delete(k);
    return code;
  }

  /** One-shot check: a correct code is consumed; 5 wrong tries burn it. */
  checkCode(email: string, code: unknown): boolean {
    const p = this.codes.get(email);
    if (!p || p.expiresAt <= this.now() || typeof code !== 'string') return false;
    if (sha(`${email}:${code.trim()}`) !== p.codeHash) {
      if (++p.attempts >= MAX_CODE_ATTEMPTS) this.codes.delete(email);
      return false;
    }
    this.codes.delete(email);
    return true;
  }

  create(email: string, accountId: string, authKey: string, kdf: KdfJson): void {
    this.commit(email, { accountId, authHash: sha(authKey), kdf, createdAt: this.now() });
  }

  /** Real KDF params, or deterministic fake ones so unknown emails look the same (no enumeration). */
  kdfFor(email: string): KdfJson {
    const u = this.users.get(email);
    if (u) return u.kdf;
    const salt = createHmac('sha256', this.serverSecret).update(`kdf:${email}`).digest().subarray(0, 16).toString('base64url'); // same alphabet as client salts
    return { algo: 'argon2id', salt, memoryKiB: 65536, iterations: 3, parallelism: 1, keyLen: 32 };
  }

  /** accountId when the auth key matches, else null. Hashes even for unknown emails (uniform timing). */
  verify(email: string, authKey: string): string | null {
    const u = this.users.get(email);
    const h = sha(authKey);
    const ok = timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(u?.authHash ?? sha('none'), 'hex'));
    return u && ok ? u.accountId : null;
  }

  /** Password change: new KDF + auth key for the account. */
  rekey(accountId: string, authKey: string, kdf: KdfJson): void {
    const email = this.emailOf(accountId);
    const before = email === null ? undefined : this.users.get(email);
    if (email !== null && before) this.commit(email, { ...before, ...this.loginRecord(authKey, kdf) });
  }

  loginRecord(authKey: string, kdf: KdfJson): LoginRecord {
    return { authHash: sha(authKey), kdf };
  }

  /** Take over a login that is already stored with its vault. False when users.json could not be written: it applies all the same. */
  follow(accountId: string, login: LoginRecord): boolean {
    const email = this.emailOf(accountId);
    const before = email === null ? undefined : this.users.get(email);
    if (email === null || !before) return true;
    const rec = { ...before, authHash: login.authHash, kdf: login.kdf };
    this.users.set(email, rec);
    try {
      this.commit(email, rec);
      return true;
    } catch (e) {
      console.error('users file not written:', e instanceof Error ? e.message : 'unknown');
      return false;
    }
  }

  emailOf(accountId: string): string | null {
    for (const [e, u] of this.users) if (u.accountId === accountId) return e;
    return null;
  }

  // shortcut: whole-file JSON rewrite per change, fine for hundreds of users; move to SQLite when it grows.
  // File first, memory after: on a full disk the request fails and both still agree.
  private commit(email: string, rec: UserRecord): void {
    if (this.filePath) writeJson(this.filePath, { ...Object.fromEntries(this.users), [email]: rec });
    this.users.set(email, rec);
  }
}

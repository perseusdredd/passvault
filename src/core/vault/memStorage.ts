import type { B64 } from '@core/crypto/types';
import type { AccountBlob, BlobStorage } from './types';

/** In-memory BlobStorage for tests. Clones on read/write to mimic real persistence. */
export class MemStorage implements BlobStorage {
  private blob: AccountBlob | null = null;
  private sk: B64 | null = null;

  constructor(seed?: { blob?: AccountBlob | null; secretKey?: B64 | null }) {
    if (seed?.blob) this.blob = structuredClone(seed.blob);
    if (seed?.secretKey) this.sk = seed.secretKey;
  }

  async loadBlob(): Promise<AccountBlob | null> {
    return this.blob ? structuredClone(this.blob) : null;
  }
  async saveBlob(blob: AccountBlob): Promise<void> {
    this.blob = structuredClone(blob);
  }
  async loadSecretKey(): Promise<B64 | null> {
    return this.sk;
  }
  async saveSecretKey(sk: B64): Promise<void> {
    this.sk = sk;
  }
  async clear(): Promise<void> {
    this.blob = null;
    this.sk = null;
  }
}

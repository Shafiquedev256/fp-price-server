import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Tokens { accessToken: string; refreshToken: string; expiresAt: number | null; seed: string }

export class TokenStore {
  private key: Buffer;
  constructor(private file: string, hexKey: string) { this.key = Buffer.from(hexKey, 'hex'); }

  /** Stored (rotated) tokens win over env, unless env holds a newly issued refresh token. */
  load(accessToken: string, refreshToken: string): Tokens {
    const seed = createHash('sha256').update(refreshToken).digest('hex');
    if (existsSync(this.file)) {
      const raw = readFileSync(this.file);
      const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12), { authTagLength: 16 });
      d.setAuthTag(raw.subarray(12, 28));
      const saved: Tokens = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString());
      if (saved.seed === seed) return saved;
    }
    return { accessToken, refreshToken, expiresAt: null, seed };
  }

  save(tokens: Tokens) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(JSON.stringify(tokens)), c.final()]);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export interface Claims { sub: string; iat: number; exp: number; jti: string }
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export class ClientTokens {
  private revoked = new Map<string, number>();
  constructor(private secret: string, private serviceKey: string, private ttlMs: number) {}
  private sign(body: string) { return createHmac('sha256', this.secret).update(body).digest('base64url'); }
  isService(key: string) { return same(key, this.serviceKey); }

  issue(sub: string) {
    const iat = Date.now();
    const claims: Claims = { sub, iat, exp: iat + this.ttlMs, jti: randomUUID() };
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return { token: `${body}.${this.sign(body)}`, expiresAt: claims.exp };
  }

  verify(token: string): Claims | null {
    const [body, sig, extra] = token.split('.');
    if (!body || !sig || extra !== undefined || !same(sig, this.sign(body))) return null;
    const c: Claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    return c.exp > Date.now() && c.iat > (this.revoked.get(c.sub) ?? 0) ? c : null;
  }

  revoke(sub: string) { this.revoked.set(sub, Date.now()); }
}

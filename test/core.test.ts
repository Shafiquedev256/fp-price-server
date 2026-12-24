import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ClientTokens } from '../src/auth/clientTokens.js';
import { TokenStore } from '../src/ctrader/tokenStore.js';
import { QuoteCache } from '../src/market/cache.js';
import { Subscriptions } from '../src/market/subscriptions.js';

test('cache keeps the other side, goes stale, never mixes sessions', () => {
  const c = new QuoteCache(1000);
  c.update(1, 'X', { bid: 108501, ask: 108512 }, 0);
  expect(c.update(1, 'X', { bid: 108502 }, 10)).toMatchObject({ bid: 1.08502, ask: 1.08512, stale: false });
  expect(c.sweep(2000)).toHaveLength(1);
  c.invalidate();
  expect(c.update(1, 'X', { bid: 108503 }, 3000)).toMatchObject({ ask: null, stale: true });
});

test('subscriptions are reference counted with a grace period', async () => {
  const calls: [boolean, number[]][] = [];
  const s = new Subscriptions(async (on, ids) => { calls.push([on, ids]); }, 100);
  s.retain(1); s.retain(1); await s.sync();
  s.release(1); await s.sync(Date.now() + 200);
  s.release(1); await s.sync(Date.now() + 200);
  expect(calls).toEqual([[true, [1]], [false, [1]]]);
});

test('client tokens reject tampering and revocation', () => {
  const t = new ClientTokens('s'.repeat(32), 'k'.repeat(32), 1000);
  const { token } = t.issue('u');
  expect(t.verify(token)?.sub).toBe('u');
  expect(t.verify(token + 'x')).toBeNull();
  t.revoke('u');
  expect(t.verify(token)).toBeNull();
});

test('token store round-trips and yields to a new env token', () => {
  const file = join(mkdtempSync(join(tmpdir(), 't-')), 't.enc');
  const s = new TokenStore(file, randomBytes(32).toString('hex'));
  s.save({ ...s.load('a', 'r'), accessToken: 'rotated' });
  expect(s.load('a', 'r').accessToken).toBe('rotated');
  expect(s.load('a2', 'r2').accessToken).toBe('a2');
});

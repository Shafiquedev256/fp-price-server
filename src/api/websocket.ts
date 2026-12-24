import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { Claims, ClientTokens } from '../auth/clientTokens.js';
import { config, log } from '../config.js';
import type { Quote } from '../market/cache.js';
import type { Market } from '../market/service.js';

const requestId = z.string().max(64).optional();
const symbols = z.array(z.string().min(1).max(32)).min(1).max(config.maxSymbolsPerClient);
const Message = z.discriminatedUnion('type', [
  z.object({ type: z.literal('authenticate'), requestId, token: z.string().max(1024) }),
  z.object({ type: z.enum(['subscribe', 'unsubscribe', 'get_prices']), requestId, symbols }),
  z.object({ type: z.enum(['get_symbols', 'get_status', 'ping']), requestId }),
]);
type Client = { claims?: Claims; ids: Set<number>; alive: boolean; count: number; since: number };

export function createWebSocket(server: Server, market: Market, tokens: ClientTokens) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false });
  const clients = new Map<WebSocket, Client>();

  const send = (ws: WebSocket, type: string, data: unknown, id?: string) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1_000_000) return ws.terminate(); // slow consumer
    ws.send(JSON.stringify({ type, version: 1, requestId: id, data }));
  };
  const each = (fn: (ws: WebSocket, c: Client) => void) => { for (const [ws, c] of clients) if (c.claims) fn(ws, c); };

  const authenticate = (ws: WebSocket, c: Client, token: string, id?: string) => {
    const claims = tokens.verify(token);
    const others = claims ? [...clients.values()].filter(o => o !== c && o.claims?.sub === claims.sub).length : 0;
    if (!claims || (c.claims && c.claims.sub !== claims.sub) || others >= config.maxClientsPerUser) {
      send(ws, 'auth_failed', {}, id);
      return ws.close(4001, 'unauthorized');
    }
    c.claims = claims;
    send(ws, 'auth_success', { expiresAt: claims.exp }, id);
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const origin = req.headers.origin; // native apps send none
    if (req.url !== '/ws/v1' || (origin && !config.allowedOrigins.includes(origin)) || clients.size >= config.maxClients) return socket.destroy();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    if (token && !tokens.verify(token)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, ws => {
      const c: Client = { ids: new Set(), alive: true, count: 0, since: Date.now() };
      clients.set(ws, c);
      const deadline = setTimeout(() => { if (!c.claims) ws.close(4001, 'auth timeout'); }, 5000);
      send(ws, 'connected', { protocol: 1 });
      if (token) authenticate(ws, c, token);
      ws.on('pong', () => { c.alive = true; });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        clearTimeout(deadline);
        clients.delete(ws);
        c.ids.forEach(id => market.subs.release(id));
      });
      ws.on('message', raw => {
        void handle(ws, c, raw.toString()).catch(err => {
          log.error({ reason: (err as Error).message }, 'ws handler failed');
          send(ws, 'error', { code: 'server_error' });
        });
      });
    });
  });

  async function handle(ws: WebSocket, c: Client, raw: string) {
    const now = Date.now();
    if (now - c.since > 10_000) { c.since = now; c.count = 0; }
    if (++c.count > config.maxMessagesPer10s) return ws.close(4029, 'rate limited');
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return send(ws, 'error', { code: 'invalid_json' }); }
    const parsed = Message.safeParse(json);
    if (!parsed.success) return send(ws, 'error', { code: 'invalid_message' });
    const m = parsed.data;
    if (m.type === 'authenticate') return authenticate(ws, c, m.token, m.requestId);
    if (!c.claims || c.claims.exp <= now) return ws.close(4001, 'unauthorized');
    if (m.type === 'ping') return send(ws, 'pong', { time: now }, m.requestId);
    if (m.type === 'get_status') return send(ws, 'status', market.status(), m.requestId);
    if (m.type === 'get_symbols') return send(ws, 'symbols', { symbols: market.list() }, m.requestId);

    if (!('symbols' in m)) return;
    const names = [...new Set(m.symbols.map(s => s.toUpperCase()))];
    const found = names.flatMap(n => market.find(n) ?? []);
    const unknown = names.filter(n => !market.find(n));
    if (m.type === 'get_prices') return send(ws, 'prices', { prices: found.flatMap(i => market.cache.get(i.symbolId) ?? []), unknown }, m.requestId);
    if (unknown.length) send(ws, 'subscription_failed', { symbols: unknown, reason: 'unknown_symbol' }, m.requestId);
    if (m.type === 'unsubscribe') {
      for (const i of found) if (c.ids.delete(i.symbolId)) market.subs.release(i.symbolId);
      return send(ws, 'unsubscribed', { symbols: found.map(i => i.symbol) }, m.requestId);
    }
    const fresh = found.filter(i => !c.ids.has(i.symbolId));
    if (c.ids.size + fresh.length > config.maxSymbolsPerClient) return send(ws, 'subscription_failed', { symbols: names, reason: 'limit_exceeded' }, m.requestId);
    for (const i of fresh) { c.ids.add(i.symbolId); market.subs.retain(i.symbolId); }
    for (const i of found) { const q = market.cache.get(i.symbolId); if (q) send(ws, 'price', q); }
    await market.subs.sync();
    const ok = found.filter(i => market.subs.active.has(i.symbolId));
    const failed = found.filter(i => !market.subs.active.has(i.symbolId));
    if (ok.length) send(ws, 'subscribed', { symbols: ok.map(i => i.symbol) }, m.requestId);
    // Stays registered and is retried; client need not resubscribe.
    if (failed.length) send(ws, 'subscription_failed', { symbols: failed.map(i => i.symbol), reason: 'upstream_pending' }, m.requestId);
  }

  market.on('price', (q: Quote) => each((ws, c) => { if (c.ids.has(q.symbolId)) send(ws, 'price', q); }));
  market.on('symbols', () => each(ws => send(ws, 'symbols', { symbols: market.list() })));
  market.on('status', () => {
    const s = market.status();
    each(ws => send(ws, s.accountAuthenticated ? 'status' : 'market_data_interrupted', s));
  });

  setInterval(() => {
    for (const [ws, c] of clients) {
      if (!c.alive || (c.claims && c.claims.exp <= Date.now())) { ws.terminate(); continue; }
      c.alive = false;
      ws.ping();
    }
  }, 30_000).unref();

  return {
    count: () => clients.size,
    disconnect: (sub: string) => each((ws, c) => { if (c.claims!.sub === sub) ws.close(4003, 'revoked'); }),
    close: () => { for (const ws of clients.keys()) ws.close(1001, 'shutdown'); },
  };
}

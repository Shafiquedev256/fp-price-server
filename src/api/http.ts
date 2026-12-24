import cors from 'cors';
import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import type { ClientTokens } from '../auth/clientTokens.js';
import { config, log } from '../config.js';
import type { Market } from '../market/service.js';

export function createApp(market: Market, tokens: ClientTokens, clients: { count(): number; disconnect(sub: string): void }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(helmet(), cors({ origin: config.allowedOrigins }), rateLimit({ windowMs: 60_000, limit: 300 }), express.json({ limit: '2kb' }));

  const bearer = (h?: string) => (h?.startsWith('Bearer ') ? h.slice(7) : '');
  const service: RequestHandler = (req, res, next) => tokens.isService(bearer(req.headers.authorization)) ? next() : void res.status(401).json({ error: 'unauthorized' });
  const user: RequestHandler = (req, res, next) => {
    const t = bearer(req.headers.authorization);
    if (tokens.isService(t) || tokens.verify(t)) return next();
    res.status(401).json({ error: 'unauthorized' });
  };
  const subject = z.object({ subject: z.string().min(1).max(128) });

  app.get('/api/v1/health', (_req, res) => void res.json({ status: 'ok' }));
  app.post('/api/v1/auth/token', service, (req, res) => void res.set('Cache-Control', 'no-store').json(tokens.issue(subject.parse(req.body).subject)));
  app.post('/api/v1/auth/revoke', service, (req, res) => {
    const { subject: sub } = subject.parse(req.body);
    tokens.revoke(sub);
    clients.disconnect(sub);
    res.status(204).end();
  });
  app.get('/api/v1/status', user, (_req, res) => void res.json({ server: 'running', clients: clients.count(), ...market.status() }));
  app.get('/api/v1/symbols', user, (_req, res) => void res.json({ symbols: market.list() }));
  app.get('/api/v1/symbols/:symbol', user, (req, res) => {
    const i = market.find(String(req.params.symbol));
    res.status(i ? 200 : 404).json(i ?? { error: 'unknown_symbol' });
  });
  app.get('/api/v1/prices', user, (req, res) => {
    const names = z.string().max(4000).parse(req.query.symbols).split(',').slice(0, 200);
    res.json({ prices: names.flatMap(n => market.quote(n) ?? []) });
  });
  app.get('/api/v1/prices/:symbol', user, (req, res) => {
    const q = market.quote(String(req.params.symbol));
    res.status(q ? 200 : 404).json(q ?? { error: 'no_quote' });
  });
  app.use((_req, res) => void res.status(404).json({ error: 'not_found' }));
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = err instanceof z.ZodError ? 400 : (err.status ?? 500);
    if (status >= 500) log.error({ reason: err.message }, 'request failed');
    res.status(status).json({ error: status >= 500 ? 'server_error' : 'bad_request' });
  };
  app.use(onError);
  return app;
}

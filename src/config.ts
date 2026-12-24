import 'dotenv/config';
import { pino } from 'pino';
import { z } from 'zod';

export const config = {
  environment: 'live' as 'live' | 'demo',
  host: '127.0.0.1', // TLS reverse proxy sits in front
  port: 8080,
  allowedOrigins: [] as string[], // e.g. 'https://yoursite.com'
  alwaysOnSymbols: [] as string[], // server-side alerts, e.g. 'XAUUSD'
  tokenFile: 'data/tokens.enc',
  clientTokenTtlMs: 5 * 60_000,
  staleAfterMs: 60_000,
  unsubscribeGraceMs: 30_000,
  maxClients: 2000,
  maxClientsPerUser: 5,
  maxSymbolsPerClient: 200,
  maxMessagesPer10s: 30,
};

export const log = pino({ redact: ['*.accessToken', '*.refreshToken', '*.clientSecret', '*.token'] });

export function loadEnv() {
  const key = z.string().min(1);
  const result = z.object({
    CTRADER_CLIENT_ID: key, CTRADER_CLIENT_SECRET: key,
    CTRADER_ACCESS_TOKEN: key, CTRADER_REFRESH_TOKEN: key,
    CTRADER_ACCOUNT_ID: z.coerce.number().int().positive(),
    TOKEN_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i),
    CLIENT_TOKEN_SECRET: z.string().min(32),
    SERVICE_API_KEY: z.string().min(32),
  }).safeParse(process.env);
  // Report names only, never values.
  if (!result.success) throw new Error(`Invalid env: ${result.error.issues.map(i => i.path.join('.')).join(', ')}`);
  return result.data;
}
export type Env = ReturnType<typeof loadEnv>;

# FP Markets price server

Read-only market data from cTrader Open API (JSON, port 5036) to WebSocket and REST clients.

## Setup
1. `npm ci`, then `cp .env.example .env && chmod 600 .env`.
2. Fill the keys. Generate `TOKEN_ENCRYPTION_KEY`, `CLIENT_TOKEN_SECRET` and `SERVICE_API_KEY` separately with `openssl rand -hex 32`.
3. Authorize your cTrader app with **view-only (accounts) scope** for the access and refresh tokens. `CTRADER_ACCOUNT_ID` is the ctidTraderAccountId, not the login number.
4. Edit `src/config.ts`: `environment` (live/demo), `allowedOrigins`, `alwaysOnSymbols`.
5. `npm test && npm run build && pm2 start ecosystem.config.cjs`

## Deploy
The server listens on 127.0.0.1:8080. Put TLS in front, e.g. Caddyfile: `prices.example.com { reverse_proxy 127.0.0.1:8080 }`.
Run exactly one instance, as a non-root user. Persist and protect `data/`.

## Client authentication
Your own backend authenticates the user, then calls `POST /api/v1/auth/token` with `Authorization: Bearer SERVICE_API_KEY` and `{"subject":"user-id"}`. It returns `{token, expiresAt}` (5 minutes).
**Never put SERVICE_API_KEY in Flutter or browser code.**
`POST /api/v1/auth/revoke` (same auth and body) disconnects the user. Revocations are in memory; tokens expire within 5 minutes anyway.

## REST
`GET /api/v1/health` is public. These need a Bearer token: `/status`, `/symbols`, `/symbols/:symbol`, `/prices?symbols=A,B`, `/prices/:symbol`. Encode `/` in symbol names as `%2F`. A price exists only once the symbol has been subscribed.

## WebSocket `/ws/v1`
Authenticate with the `Authorization` header (Flutter) or an `authenticate` message within 5 s (browser). Send it again with a new token before expiry. Resubscribe after reconnecting.

Requests (`requestId` optional):

| type | fields |
|---|---|
| authenticate | token |
| subscribe, unsubscribe, get_prices | symbols: string[] |
| get_symbols, get_status, ping | none |

Events are `{type, version: 1, requestId?, data}`:

| type | data |
|---|---|
| connected | protocol |
| auth_success / auth_failed | expiresAt / empty |
| price | symbol, symbolId, bid, ask, sourceTimestamp, receivedAt, stale |
| prices | prices[], unknown[] |
| subscribed / unsubscribed | symbols |
| subscription_failed | symbols, reason: unknown_symbol, limit_exceeded, upstream_pending |
| symbols | symbols[] (symbolId, symbol, displayName, category, assetClass, digits, pipPosition, minPrice, maxPrice, tradingMode) |
| status / market_data_interrupted | connection, authentication, freshness, counts |
| pong | time |
| error | code: invalid_json, invalid_message, server_error |

Close codes: 4001 unauthorized, 4003 revoked, 4029 rate limited, 1001 shutdown.

`stale: true` means do not treat the price as live (and do not fire alerts on it). `bid`/`ask` may be null. A quiet symbol turns stale after 60 s. `minPrice`/`maxPrice` are null because cTrader symbol data does not provide them.

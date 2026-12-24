import { createServer } from 'node:http';
import { createApp } from './api/http.js';
import { createWebSocket } from './api/websocket.js';
import { ClientTokens } from './auth/clientTokens.js';
import { config, loadEnv, log } from './config.js';
import { Feed } from './ctrader/feed.js';
import { Market } from './market/service.js';

const env = loadEnv();
const feed = new Feed(env);
const market = new Market(feed);
const tokens = new ClientTokens(env.CLIENT_TOKEN_SECRET, env.SERVICE_API_KEY, config.clientTokenTtlMs);
const server = createServer();
const sockets = createWebSocket(server, market, tokens);
server.on('request', createApp(market, tokens, sockets));
server.listen(config.port, config.host, () => log.info({ port: config.port }, 'listening'));
void feed.run();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    feed.stop();
    sockets.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

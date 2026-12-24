import { EventEmitter } from 'node:events';
import { config, log, type Env } from '../config.js';
import { Connection, CTraderError, PT } from './connection.js';
import { TokenStore, type Tokens } from './tokenStore.js';

export interface Instrument {
  symbolId: number; symbol: string; displayName: string; category: string | null; assetClass: string | null;
  digits: number; pipPosition: number; minPrice: null; maxPrice: null; tradingMode: string;
}
const chunks = <T>(a: T[], n = 100) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Events: 'ready' (instruments), 'down', 'spot' (raw payload) */
export class Feed extends EventEmitter {
  connected = false;
  authenticated = false;
  private conn?: Connection;
  private tokens: Tokens;
  private store: TokenStore;
  private needsRefresh = false;
  private stopped = false;

  constructor(private env: Env) {
    super();
    this.store = new TokenStore(config.tokenFile, env.TOKEN_ENCRYPTION_KEY);
    this.tokens = this.store.load(env.CTRADER_ACCESS_TOKEN, env.CTRADER_REFRESH_TOKEN);
  }

  async run() {
    let delay = 1000;
    while (!this.stopped) {
      const conn = new Connection(`wss://${config.environment}.ctraderapi.com:5036`, (t, p) => this.onEvent(t, p));
      this.conn = conn;
      try {
        await conn.opened;
        this.connected = true;
        const instruments = await this.setup(conn);
        this.authenticated = true;
        delay = 1000;
        this.emit('ready', instruments);
        // Refresh a day before expiry, then reconnect with the new token.
        const timer = setInterval(() => {
          if (this.tokens.expiresAt && Date.now() > this.tokens.expiresAt - 86_400_000) { this.needsRefresh = true; conn.close(); }
        }, 3_600_000);
        await conn.closed;
        clearInterval(timer);
      } catch (err) {
        if (err instanceof CTraderError && /TOKEN/.test(err.code)) this.needsRefresh = true;
        log.error({ reason: (err as Error).message }, 'cTrader session failed');
        conn.close();
      }
      this.connected = this.authenticated = false;
      this.emit('down');
      await new Promise(r => setTimeout(r, delay + Math.random() * 1000));
      delay = Math.min(delay * 2, 60_000);
    }
  }

  stop() { this.stopped = true; this.conn?.close(); }

  private async setup(conn: Connection): Promise<Instrument[]> {
    const ctidTraderAccountId = this.env.CTRADER_ACCOUNT_ID;
    await conn.request(PT.APP_AUTH, { clientId: this.env.CTRADER_CLIENT_ID, clientSecret: this.env.CTRADER_CLIENT_SECRET });
    if (this.needsRefresh) {
      const r = await conn.request(PT.REFRESH, { refreshToken: this.tokens.refreshToken });
      this.tokens = { ...this.tokens, accessToken: r.accessToken, refreshToken: r.refreshToken, expiresAt: Date.now() + Number(r.expiresIn) * 1000 };
      this.store.save(this.tokens);
      this.needsRefresh = false;
    }
    const { accessToken } = this.tokens;
    const list = await conn.request(PT.ACCOUNTS, { accessToken });
    const account = list.ctidTraderAccount?.find((a: any) => Number(a.ctidTraderAccountId) === ctidTraderAccountId);
    if (!account) throw new Error('CTRADER_ACCOUNT_ID is not authorized by this token');
    if (Boolean(account.isLive) !== (config.environment === 'live')) throw new Error('account live/demo type does not match config.environment');
    if (String(list.permissionScope) === '1' || list.permissionScope === 'SCOPE_TRADE') log.warn('Token has trading scope. Re-authorize with view-only scope.');
    await conn.request(PT.ACCOUNT_AUTH, { ctidTraderAccountId, accessToken });
    log.info({ environment: config.environment, broker: account.brokerTitleShort }, 'account authenticated');

    const light: any[] = (await conn.request(PT.SYMBOLS, { ctidTraderAccountId })).symbol ?? [];
    const classes: any[] = (await conn.request(PT.ASSET_CLASSES, { ctidTraderAccountId })).assetClass ?? [];
    const categories: any[] = (await conn.request(PT.CATEGORIES, { ctidTraderAccountId })).symbolCategory ?? [];
    const full = new Map<number, any>();
    for (const symbolId of chunks(light.map(s => Number(s.symbolId)))) {
      const r = await conn.request(PT.SYMBOL_BY_ID, { ctidTraderAccountId, symbolId });
      for (const s of r.symbol ?? []) full.set(Number(s.symbolId), s);
    }
    return light.flatMap(s => {
      const f = full.get(Number(s.symbolId));
      if (!f || s.enabled === false) return [];
      const category = categories.find(c => Number(c.id) === Number(s.symbolCategoryId));
      return [{
        symbolId: Number(s.symbolId), symbol: s.symbolName, displayName: s.description || s.symbolName,
        category: category?.name ?? null,
        assetClass: classes.find(c => Number(c.id) === Number(category?.assetClassId))?.name ?? null,
        digits: f.digits, pipPosition: f.pipPosition, minPrice: null, maxPrice: null, tradingMode: String(f.tradingMode ?? 0),
      }];
    });
  }

  async setSpots(subscribe: boolean, symbolId: number[]) {
    if (!this.authenticated || !this.conn) throw new Error('feed unavailable');
    const base = { ctidTraderAccountId: this.env.CTRADER_ACCOUNT_ID, symbolId };
    try {
    await this.conn.request(subscribe ? PT.SUBSCRIBE : PT.UNSUBSCRIBE, subscribe ? { ...base, subscribeToSpotTimestamp: true } : base);
    } catch (err) {
      if (!(subscribe && err instanceof CTraderError && err.code === 'ALREADY_SUBSCRIBED')) throw err;
    }
  }

  private onEvent(type: number, payload: any) {
    if (type === PT.SPOT) return void this.emit('spot', payload);
    if (type === PT.TOKEN_INVALIDATED) this.needsRefresh = true;
    if ([PT.TOKEN_INVALIDATED, PT.CLIENT_DISCONNECT, PT.ACCOUNT_DISCONNECT, PT.SYMBOL_CHANGED].some(t => t === type)) this.conn?.close();
    if (type === PT.OA_ERROR || type === PT.ERROR) log.error({ code: payload.errorCode }, 'cTrader error event');
  }
}

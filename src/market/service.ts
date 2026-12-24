import { EventEmitter } from 'node:events';
import { config, log } from '../config.js';
import type { Feed, Instrument } from '../ctrader/feed.js';
import { QuoteCache, type Quote } from './cache.js';
import { Subscriptions } from './subscriptions.js';

/** Events: 'price' (Quote), 'symbols', 'status' */
export class Market extends EventEmitter {
  readonly cache = new QuoteCache(config.staleAfterMs);
  readonly subs: Subscriptions;
  lastTickAt: number | null = null;
  private byName = new Map<string, Instrument>();
  private byId = new Map<number, Instrument>();

  constructor(private feed: Feed) {
    super();
    this.subs = new Subscriptions((on, ids) => feed.setSpots(on, ids), config.unsubscribeGraceMs, id => this.cache.invalidate(id));
    let pinned = false;
    feed.on('ready', (list: Instrument[]) => {
      this.byName = new Map(list.map(i => [i.symbol.toUpperCase(), i]));
      this.byId = new Map(list.map(i => [i.symbolId, i]));
      if (!pinned) {
        for (const name of config.alwaysOnSymbols) {
          const i = this.find(name);
          if (i) this.subs.retain(i.symbolId); else log.warn({ name }, 'unknown always-on symbol');
        }
        pinned = true;
      }
      void this.subs.sync();
      this.emit('symbols');
      this.emit('status');
    });
    feed.on('down', () => {
      this.cache.invalidate();
      this.subs.reset();
      this.flushStale();
      this.emit('status');
    });
    feed.on('spot', (p: any) => {
      const i = this.byId.get(Number(p.symbolId));
      const quote = i && this.cache.update(i.symbolId, i.symbol, p);
      if (!quote) return;
      this.lastTickAt = quote.receivedAt;
      this.emit('price', quote);
    });
    setInterval(() => { this.flushStale(); if (feed.authenticated) void this.subs.sync(); }, 5000).unref();
  }

  private flushStale() { for (const q of this.cache.sweep()) this.emit('price', q); }
  find(name: string) { return this.byName.get(name.toUpperCase()); }
  list() { return [...this.byId.values()]; }
  quote(name: string): Quote | null { const i = this.find(name); return i ? this.cache.get(i.symbolId) : null; }

  status() {
    return {
      ctraderConnected: this.feed.connected,
      accountAuthenticated: this.feed.authenticated,
      environment: config.environment,
      lastTickAt: this.lastTickAt,
      symbols: this.byId.size,
      upstreamSubscriptions: this.subs.active.size,
      marketDataFresh: this.feed.authenticated && this.lastTickAt !== null && Date.now() - this.lastTickAt <= config.staleAfterMs,
    };
  }
}

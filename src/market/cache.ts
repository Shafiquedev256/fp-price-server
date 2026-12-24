export interface Quote {
  symbol: string; symbolId: number; bid: number | null; ask: number | null;
  sourceTimestamp: number | null; receivedAt: number; stale: boolean;
}
type Entry = Omit<Quote, 'stale'> & { bidAt: number; askAt: number; invalid: boolean; reportedStale: boolean };

export class QuoteCache {
  private entries = new Map<number, Entry>();
  constructor(private staleAfterMs: number) {}

  update(symbolId: number, symbol: string, spot: { bid?: unknown; ask?: unknown; timestamp?: unknown }, now = Date.now()): Quote | null {
    const bid = Number(spot.bid) || null; // absent or 0 means "unchanged"
    const ask = Number(spot.ask) || null;
    if (bid === null && ask === null) return null;
    let e = this.entries.get(symbolId);
    // After an interruption never pair a new side with an old one.
    if (!e || e.invalid) e = { symbol, symbolId, bid: null, ask: null, bidAt: 0, askAt: 0, sourceTimestamp: null, receivedAt: now, invalid: false, reportedStale: false };
    // Broker prices are integers in 1/100000 units; no further rounding.
    if (bid !== null) { e.bid = bid / 100_000; e.bidAt = now; }
    if (ask !== null) { e.ask = ask / 100_000; e.askAt = now; }
    e.sourceTimestamp = Number(spot.timestamp) || e.sourceTimestamp;
    e.receivedAt = now;
    e.reportedStale = false;
    this.entries.set(symbolId, e);
    return this.get(symbolId, now);
  }

  get(symbolId: number, now = Date.now()): Quote | null {
    const e = this.entries.get(symbolId);
    if (!e) return null;
    const { bidAt, askAt, invalid, reportedStale, ...q } = e;
    // Freshness follows the latest event; an unchanged side stays valid within the session.
    return { ...q, stale: invalid || e.bid === null || e.ask === null || now - e.receivedAt > this.staleAfterMs };
  }

  invalidate(symbolId?: number) {
    for (const e of this.entries.values()) if (symbolId === undefined || e.symbolId === symbolId) e.invalid = true;
  }

  /** Quotes that became stale since the last sweep. */
  sweep(now = Date.now()): Quote[] {
    return [...this.entries.values()].flatMap(e => {
      const q = this.get(e.symbolId, now)!;
      if (!q.stale || e.reportedStale) return [];
      e.reportedStale = true;
      return [q];
    });
  }
}

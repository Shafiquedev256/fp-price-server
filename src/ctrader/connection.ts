import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

// Read-only allowlist by design: no trading payload types exist here.
export const PT = {
  ERROR: 50, HEARTBEAT: 51, APP_AUTH: 2100, ACCOUNT_AUTH: 2102, SYMBOLS: 2114, SYMBOL_BY_ID: 2116,
  SYMBOL_CHANGED: 2120, SUBSCRIBE: 2127, UNSUBSCRIBE: 2129, SPOT: 2131, OA_ERROR: 2142,
  TOKEN_INVALIDATED: 2147, CLIENT_DISCONNECT: 2148, ACCOUNTS: 2149, ASSET_CLASSES: 2153,
  CATEGORIES: 2160, ACCOUNT_DISCONNECT: 2164, REFRESH: 2173,
} as const;

export class CTraderError extends Error {
  constructor(public code: string) { super(`cTrader error: ${code}`); }
}
type Pending = { resolve: (p: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class Connection {
  private ws: WebSocket;
  private pending = new Map<string, Pending>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastReceived = Date.now();
  private heartbeat?: NodeJS.Timeout;
  readonly opened: Promise<void>;
  readonly closed: Promise<void>;

  constructor(url: string, onEvent: (type: number, payload: any) => void) {
    this.ws = new WebSocket(url, { handshakeTimeout: 10_000 });
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('close', () => reject(new Error('closed before open')));
    });
    this.closed = new Promise(resolve => this.ws.once('close', () => {
      clearInterval(this.heartbeat);
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('connection closed')); }
      this.pending.clear();
      resolve();
    }));
    this.ws.on('error', () => this.close());
    this.ws.on('open', () => {
      this.heartbeat = setInterval(() => {
        if (Date.now() - this.lastReceived > 35_000) return this.close();
        this.write({ payloadType: PT.HEARTBEAT, payload: {} });
      }, 10_000);
    });
    this.ws.on('message', raw => {
      this.lastReceived = Date.now();
      let msg: any;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const p = msg.clientMsgId ? this.pending.get(msg.clientMsgId) : undefined;
      if (!p) return onEvent(msg.payloadType, msg.payload ?? {});
      clearTimeout(p.timer);
      this.pending.delete(msg.clientMsgId);
      if (msg.payloadType === PT.ERROR || msg.payloadType === PT.OA_ERROR) p.reject(new CTraderError(String(msg.payload?.errorCode)));
      else p.resolve(msg.payload ?? {});
    });
  }

  private write(msg: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Sends are spaced to stay under cTrader's request rate limit. */
  request(payloadType: number, payload: object): Promise<any> {
    const slot = this.queue.then(() => new Promise(r => setTimeout(r, 30)));
    this.queue = slot;
    return slot.then(() => new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) return reject(new Error('not connected'));
      const clientMsgId = randomUUID();
      const timer = setTimeout(() => { this.pending.delete(clientMsgId); reject(new Error('request timeout')); }, 10_000);
      this.pending.set(clientMsgId, { resolve, reject, timer });
      this.write({ clientMsgId, payloadType, payload });
    }));
  }

  close() { this.ws.terminate(); }
}

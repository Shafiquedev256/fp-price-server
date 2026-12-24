export class Subscriptions {
  private refs = new Map<number, number>();
  private releasedAt = new Map<number, number>();
  readonly active = new Set<number>();
  private running: Promise<void> = Promise.resolve();

  constructor(private send: (subscribe: boolean, ids: number[]) => Promise<void>, private graceMs: number, private onRemoved: (id: number) => void = () => {}) {}

  retain(id: number) { this.refs.set(id, (this.refs.get(id) ?? 0) + 1); this.releasedAt.delete(id); }

  release(id: number) {
    const n = (this.refs.get(id) ?? 0) - 1;
    if (n > 0) this.refs.set(id, n);
    else if (this.refs.delete(id)) this.releasedAt.set(id, Date.now());
  }

  /** Upstream state was lost; wanted symbols are restored by the next sync. */
  reset() { this.active.clear(); this.releasedAt.clear(); }
  clear() { this.reset(); this.refs.clear(); }

  /** Reconciles upstream with demand. Serialized; safe to call often. */
  sync(now = Date.now()): Promise<void> {
    this.running = this.running.then(async () => {
      const add = [...this.refs.keys()].filter(id => !this.active.has(id));
      const remove = [...this.releasedAt].filter(([, at]) => now - at >= this.graceMs).map(([id]) => id);
      for (let i = 0; i < add.length; i += 100) {
        const ids = add.slice(i, i + 100);
        try { await this.send(true, ids); ids.forEach(id => this.active.add(id)); } catch { /* retried next sync */ }
      }
      const drop = remove.filter(id => this.active.has(id));
      try {
        if (drop.length) await this.send(false, drop);
        for (const id of remove) { this.active.delete(id); this.releasedAt.delete(id); this.onRemoved(id); }
      } catch { /* retried next sync */ }
    });
    return this.running;
  }
}

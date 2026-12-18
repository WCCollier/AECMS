/**
 * Fixed-window request counter per token. In memory, so each server instance
 * counts separately; that is enough to stop a runaway bot.
 */
export class AgentRateLimiter {
  private windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit = 60,
    private readonly windowMs = 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** True if the request may proceed. */
  allow(key: string): boolean {
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      this.windows.set(key, { start: t, count: 1 });
      if (this.windows.size > 1000) this.prune(t);
      return true;
    }
    w.count += 1;
    return w.count <= this.limit;
  }

  private prune(t: number) {
    for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
  }
}

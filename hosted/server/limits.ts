/** In-memory sliding-window limiter keyed by user id. Single-process by design (see docs/hosted-architecture.md). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Record one hit; returns 0 when allowed, otherwise the milliseconds until a slot frees up. */
  take(key: string): number {
    const now = this.now();
    const start = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > start);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return Math.max(1, list[0]! + this.windowMs - now);
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.prune(start);
    return 0;
  }

  private prune(start: number): void {
    for (const [key, list] of this.hits) {
      if (!list.some((t) => t > start)) this.hits.delete(key);
    }
  }
}

export interface UserLimiters {
  mcp: RateLimiter;
  sendMinute: RateLimiter;
  sendDay: RateLimiter;
  pairing: RateLimiter;
}

export function createUserLimiters(
  limits: { mcpPerMinute: number; sendPerMinute: number; sendPerDay: number; pairingPerHour: number },
  now?: () => number,
): UserLimiters {
  return {
    mcp: new RateLimiter(limits.mcpPerMinute, 60_000, now),
    sendMinute: new RateLimiter(limits.sendPerMinute, 60_000, now),
    sendDay: new RateLimiter(limits.sendPerDay, 86_400_000, now),
    pairing: new RateLimiter(limits.pairingPerHour, 3_600_000, now),
  };
}

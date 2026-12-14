/**
 * Sliding-window rate limiter keyed by caller (IP hash). In-memory on purpose:
 * the demo runs as a single process; swap for Redis if it ever scales out.
 */
export interface RateDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a hit when allowed. Denied attempts are not counted. */
  take(key: string): RateDecision {
    const t = this.now();
    const fresh = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (fresh.length >= this.limit) {
      this.hits.set(key, fresh);
      return { allowed: false, remaining: 0, retryAfterSeconds: Math.ceil((fresh[0] + this.windowMs - t) / 1000) };
    }
    fresh.push(t);
    this.hits.set(key, fresh);
    if (this.hits.size > 10_000) this.prune(t);
    return { allowed: true, remaining: this.limit - fresh.length, retryAfterSeconds: 0 };
  }

  private prune(t: number) {
    for (const [k, list] of this.hits) if (list.every((ts) => t - ts >= this.windowMs)) this.hits.delete(k);
  }
}

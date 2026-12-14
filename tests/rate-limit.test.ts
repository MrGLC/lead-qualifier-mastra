import { describe, expect, it } from 'vitest';
import { SlidingWindowRateLimiter } from '../src/mastra/lib/rate-limit';

describe('SlidingWindowRateLimiter', () => {
  it('allows N hits per window per key, then denies with Retry-After', () => {
    let t = 0;
    const rl = new SlidingWindowRateLimiter(5, 10 * 60_000, () => t);
    for (let i = 0; i < 5; i++) expect(rl.take('ip-a').allowed).toBe(true);
    const denied = rl.take('ip-a');
    expect(denied).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 600 });
    // Other callers are unaffected.
    expect(rl.take('ip-b').allowed).toBe(true);
  });

  it('slides: the oldest hit expires first', () => {
    let t = 0;
    const rl = new SlidingWindowRateLimiter(2, 1000, () => t);
    rl.take('k'); // t=0
    t = 600;
    rl.take('k'); // t=600
    expect(rl.take('k').allowed).toBe(false);
    t = 1000; // first hit leaves the window
    expect(rl.take('k')).toMatchObject({ allowed: true, remaining: 0 });
    expect(rl.take('k').allowed).toBe(false);
  });

  it('does not count denied attempts against the caller', () => {
    let t = 0;
    const rl = new SlidingWindowRateLimiter(1, 1000, () => t);
    rl.take('k');
    for (let i = 0; i < 10; i++) rl.take('k');
    t = 1000;
    expect(rl.take('k').allowed).toBe(true);
  });
});

import type { RateLimiter, RateLimitResult } from '../types/index.js';

interface Bucket {
  timestamps: number[];
}

/**
 * In-memory sliding-window rate limiter suitable for single-instance self-hosting.
 * Multi-instance deployments can supply a Redis/KV implementation of RateLimiter.
 */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastCleanup = Date.now();

  async check(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    this.maybeCleanup(now, windowMs);

    const cutoff = now - windowMs;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      this.buckets.set(key, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= limit) {
      const oldest = bucket.timestamps[0] ?? now;
      return {
        allowed: false,
        remaining: 0,
        resetAt: oldest + windowMs,
      };
    }

    bucket.timestamps.push(now);
    const oldest = bucket.timestamps[0] ?? now;
    return {
      allowed: true,
      remaining: Math.max(0, limit - bucket.timestamps.length),
      resetAt: oldest + windowMs,
    };
  }

  private maybeCleanup(now: number, windowMs: number): void {
    if (now - this.lastCleanup < Math.max(windowMs, 60_000)) return;
    this.lastCleanup = now;
    const cutoff = now - windowMs;
    for (const [key, bucket] of this.buckets.entries()) {
      const active = bucket.timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        bucket.timestamps = active;
      }
    }
  }
}

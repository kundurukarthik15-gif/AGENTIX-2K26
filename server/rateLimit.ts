/**
 * Small in-memory fixed-window rate limiter.
 *
 * - Memory-bounded: expired buckets are pruned on a timer and the map is capped, so attacker-chosen
 *   keys (random participant IDs, spoofed IPs) can never grow it without limit.
 * - Supports "count only failures" usage (login throttling) as well as plain request counting.
 *
 * State is per-process. That is correct for the single-process SQLite deployment this app targets;
 * if you ever run several instances, move this to a shared store.
 */
interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxKeys: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(maxKeys = 50_000) {
    this.maxKeys = maxKeys;
    this.timer = setInterval(() => this.prune(), 60_000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  /** Count one request. Returns false when the caller is over the limit. */
  hit(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const entry = this.buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      this.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (entry.count >= max) return false;
    entry.count += 1;
    return true;
  }

  /** True when the key has already reached `max` within its current window (does not count). */
  isLimited(key: string, max: number): boolean {
    const entry = this.buckets.get(key);
    return Boolean(entry && entry.resetAt > Date.now() && entry.count >= max);
  }

  /** Record a failure (e.g. a wrong password) against the key. */
  fail(key: string, windowMs: number): void {
    const now = Date.now();
    const entry = this.buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      this.set(key, { count: 1, resetAt: now + windowMs });
    } else {
      entry.count += 1;
    }
  }

  retryAfterSeconds(key: string): number {
    const entry = this.buckets.get(key);
    if (!entry) return 0;
    return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  size(): number {
    return this.buckets.size;
  }

  prune(): void {
    const now = Date.now();
    for (const [key, entry] of this.buckets) {
      if (entry.resetAt <= now) this.buckets.delete(key);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private set(key: string, bucket: Bucket): void {
    if (this.buckets.size >= this.maxKeys && !this.buckets.has(key)) {
      this.prune();
      if (this.buckets.size >= this.maxKeys) {
        // Still full: evict the oldest ~10% (Map preserves insertion order).
        let toDrop = Math.ceil(this.maxKeys * 0.1);
        for (const k of this.buckets.keys()) {
          this.buckets.delete(k);
          if (--toDrop <= 0) break;
        }
      }
    }
    this.buckets.set(key, bucket);
  }
}

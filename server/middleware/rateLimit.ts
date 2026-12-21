import { NextFunction, Request, Response } from 'express';

interface Bucket {
  hits: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  message?: string;
  keyFn?: (req: Request) => string;
}

/**
 * Lightweight zero-dependency sliding-window in-memory rate limiter.
 * Returns structured 429 JSON with Retry-After header.
 * Automatically bypassed during automated test runs (NODE_ENV=test).
 */
export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, Bucket>();
  const { windowMs, max, keyPrefix } = options;

  // Periodic cleanup to prevent unbounded memory growth
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, bucket] of buckets.entries()) {
      bucket.hits = bucket.hits.filter((ts) => ts > cutoff);
      if (bucket.hits.length === 0) buckets.delete(key);
    }
  }, Math.max(windowMs, 60_000));
  cleanupTimer.unref?.();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (process.env.NODE_ENV === 'test' && req.headers['x-enforce-rate-limit'] !== 'true') {
      next();
      return;
    }

    const identity = options.keyFn
      ? options.keyFn(req)
      : (req.authUser?.userId || req.ip || req.socket.remoteAddress || 'unknown');
    const key = `${keyPrefix}:${identity}`;
    const now = Date.now();
    const cutoff = now - windowMs;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { hits: [] };
      buckets.set(key, bucket);
    }
    bucket.hits = bucket.hits.filter((ts) => ts > cutoff);

    if (bucket.hits.length >= max) {
      const oldest = bucket.hits[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message:
          options.message ||
          `Too many requests. Please wait ${retryAfterSec} second${retryAfterSec === 1 ? '' : 's'} and try again.`,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    bucket.hits.push(now);
    next();
  };
}

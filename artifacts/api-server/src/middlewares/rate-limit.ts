import type { Request, Response, NextFunction } from "express";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

/**
 * Create an isolated in-memory fixed-window rate limiter middleware.
 * Each invocation maintains its own bucket map so general and admin mutation
 * limiters never share counters.
 */
export function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, RateLimitEntry>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip ?? "unknown";
    const now = Date.now();

    if (buckets.size > 1000) {
      for (const [entryKey, entryVal] of buckets.entries()) {
        if (now > entryVal.resetAt) {
          buckets.delete(entryKey);
        }
      }
    }

    const entry = buckets.get(key);
    if (!entry || now > entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    entry.count++;
    if (entry.count > maxRequests) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000).toString());
      res.status(429).json({ error: "Too many requests. Please try again later." });
      return;
    }

    next();
  };
}

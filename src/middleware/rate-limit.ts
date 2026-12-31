// Tiny in-memory fixed-window limiter for public write endpoints.
// One process (Render single instance) — good enough to stop form spam.
import type { NextFunction, Request, Response } from "express";

const hits = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(opts: { windowMs: number; max: number; key: string }) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (process.env.NODE_ENV === "test" || process.env.DISABLE_RATE_LIMIT === "1") return next();
    const k = `${opts.key}:${req.session?.uid ?? req.ip}`;
    const now = Date.now();
    const h = hits.get(k);
    if (!h || h.resetAt < now) {
      hits.set(k, { count: 1, resetAt: now + opts.windowMs });
      return next();
    }
    if (h.count >= opts.max) {
      res.setHeader("Retry-After", Math.ceil((h.resetAt - now) / 1000));
      return res.status(429).json({ error: "too_many_requests" });
    }
    h.count++;
    next();
  };
}

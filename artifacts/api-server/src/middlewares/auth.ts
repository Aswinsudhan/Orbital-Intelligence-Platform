import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger";

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Enforce X-Admin-Key authentication against process.env.ADMIN_SECRET.
 * Rejects with 503 if ADMIN_SECRET is not configured, and 401 on missing/invalid keys.
 * Never logs or echoes secret values.
 */
export function requireAdminKey(req: Request, res: Response, next: NextFunction): void {
  const adminSecret = process.env.ADMIN_SECRET;
  if (!adminSecret || adminSecret.trim() === "") {
    logger.error("ADMIN_SECRET env var not set — admin endpoint blocked");
    res.status(503).json({
      error: "Admin endpoints are disabled: ADMIN_SECRET environment variable is not configured.",
    });
    return;
  }

  const rawHeader = req.headers["x-admin-key"];
  const provided = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!provided || typeof provided !== "string" || !constantTimeSecretMatch(provided, adminSecret)) {
    logger.warn({ ip: req.ip, path: req.path }, "Unauthorized admin access attempt");
    res.status(401).json({ error: "Unauthorized: valid X-Admin-Key header required." });
    return;
  }

  next();
}

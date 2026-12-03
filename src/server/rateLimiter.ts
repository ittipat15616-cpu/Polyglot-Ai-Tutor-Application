import type { Request, Response, NextFunction } from "express";

export interface RateLimitOptions {
  /** Sliding window size in milliseconds */
  windowMs: number;
  /** Maximum requests allowed within windowMs per key */
  max: number;
  /** Namespace prefix to isolate buckets across endpoints */
  keyPrefix: string;
  /** Custom Thai error message returned on HTTP 429 */
  message?: string;
}

interface BucketEntry {
  timestamps: number[];
  lastSeen: number;
}

const MAX_TRACKED_KEYS = 10_000;
const buckets = new Map<string, BucketEntry>();

// Periodic background cleanup so stale IP/user keys never accumulate in RAM
const cleanupInterval = setInterval(() => {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [k, entry] of buckets.entries()) {
    if (entry.lastSeen < cutoff) {
      buckets.delete(k);
    }
  }
}, 5 * 60 * 1000);
if (typeof cleanupInterval.unref === "function") {
  cleanupInterval.unref();
}

function getClientIp(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim().length > 0) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function resolveRateLimitKey(req: Request, keyPrefix: string): string {
  const uid = (req as any).authUser?.uid;
  if (typeof uid === "string" && uid.length > 0) {
    return `${keyPrefix}:uid:${uid}`;
  }
  return `${keyPrefix}:ip:${getClientIp(req)}`;
}

/**
 * Memory-bounded sliding-window rate limiter middleware.
 * Keys by verified Firebase UID when authenticated, or client IP otherwise.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const {
    windowMs,
    max,
    keyPrefix,
    message = "ส่งคำขอถี่เกินกำหนด กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
  } = options;

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    const now = Date.now();
    const windowStart = now - windowMs;
    const key = resolveRateLimitKey(req, keyPrefix);

    let entry = buckets.get(key);
    if (!entry) {
      // Prevent unbounded memory growth under IP-rotation floods
      if (buckets.size >= MAX_TRACKED_KEYS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey) buckets.delete(oldestKey);
      }
      entry = { timestamps: [], lastSeen: now };
      buckets.set(key, entry);
    }

    // Evict expired timestamps outside the sliding window
    while (entry.timestamps.length > 0 && entry.timestamps[0] <= windowStart) {
      entry.timestamps.shift();
    }

    entry.lastSeen = now;

    if (entry.timestamps.length >= max) {
      const oldestInWindow = entry.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.setHeader("X-RateLimit-Limit", String(max));
      res.setHeader("X-RateLimit-Remaining", "0");
      return res.status(429).json({
        rateLimited: true,
        retryAfterSec,
        error: `${message} (ลองใหม่ใน ${retryAfterSec} วินาที)`,
      });
    }

    entry.timestamps.push(now);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - entry.timestamps.length)));
    next();
  };
}

/** Baseline rate limit for all /api/* endpoints (generous for real learners, blocks DoS floods) */
export const apiGeneralLimiter = createRateLimiter({
  keyPrefix: "api-general",
  windowMs: 60 * 1000,
  max: 180,
  message: "มีการเรียกใช้งานระบบถี่เกินไป กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
});

/** Strict limiter for sensitive verification endpoints (Admin PIN, BYOK validation, Slip upload) */
export const authCheckLimiter = createRateLimiter({
  keyPrefix: "auth-check",
  windowMs: 5 * 60 * 1000,
  max: 20,
  message: "ตรวจสอบสิทธิ์หรืออัปโหลดสลิปบ่อยเกินกำหนด กรุณารอสักครู่แล้วลองใหม่",
});

/** TTS synthesis limiter (supports rapid vocab/flashcard clicks while blocking scraping) */
export const ttsRateLimiter = createRateLimiter({
  keyPrefix: "tts",
  windowMs: 60 * 1000,
  max: 90,
  message: "เรียกใช้เสียงอ่านถี่เกินกำหนด กรุณารอสักครู่",
});

/** External proxy routes limiter (Basic Translate, YouTube/LRCLIB Karaoke lookup) */
export const proxyRateLimiter = createRateLimiter({
  keyPrefix: "proxy",
  windowMs: 60 * 1000,
  max: 60,
  message: "ค้นหาหรือแปลข้อความถี่เกินกำหนด กรุณารอสักครู่แล้วลองใหม่",
});

/** Heavy AI generation endpoints limiter */
export const aiHeavyRateLimiter = createRateLimiter({
  keyPrefix: "ai-heavy",
  windowMs: 60 * 1000,
  max: 30,
  message: "เรียกใช้ฟีเจอร์ AI ถี่เกินกำหนด กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
});

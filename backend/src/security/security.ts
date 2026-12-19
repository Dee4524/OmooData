// Security hardening: rate limiting, response headers, body-size cap.
// See docs/SECURITY.md checklist. In-memory limiter mirrors a Redis/
// gateway limiter in production (single instance assumption documented).
import { ApiError } from "../errors.ts";
import type { Now } from "../ledger/ledger.ts";

export const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  // HSTS only meaningful over HTTPS; harmless header, set by proxy in prod too.
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

// Static frontend needs its own CSP: the API policy above
// (default-src 'none') blocks styles.css/api.js/app.js/logo when
// applied to index.html, leaving an unstyled page stuck on
// "Connecting…". Allow same-origin assets + API calls only;
// 'unsafe-inline' is for style="" attributes in app.js templates
// (no inline scripts — print button is wired in app.js).
// img-src blob: allows canvas receipt preview via object URL;
// data: covers embedded logo SVGs / data-URL preview fallback.
export const STATIC_SECURITY_HEADERS: Record<string, string> = {
  ...SECURITY_HEADERS,
  "cache-control": "no-cache",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

export interface RateLimitConfig {
  windowMs: number;
  maxPerWindow: number;       // general API
  authMaxPerWindow: number;   // signup/login/recovery (brute-force surface)
  maxBodyBytes: number;
}
export const DEFAULT_RATE_LIMIT: RateLimitConfig = {
  windowMs: 60_000, maxPerWindow: 300, authMaxPerWindow: 30, maxBodyBytes: 64 * 1024,
};

export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private config: RateLimitConfig;
  private now: Now;
  constructor(config: Partial<RateLimitConfig> = {}, now: Now = () => new Date()) {
    this.config = { ...DEFAULT_RATE_LIMIT, ...config };
    this.now = now;
  }
  get maxBodyBytes(): number { return this.config.maxBodyBytes; }
  get bucketCount(): number { return this.hits.size; }
  /** Evict expired buckets; hard-cap size (oldest first) so a flood of
   *  distinct keys cannot grow the map without bound. */
  private evict(t: number): void {
    if (this.hits.size <= 1024) return;
    for (const [k, b] of this.hits) if (t >= b.resetAt) this.hits.delete(k);
    while (this.hits.size > 10_000) {
      const oldest = this.hits.keys().next().value as string;
      this.hits.delete(oldest);
    }
  }
  /** Throws 429 RATE_LIMITED with retry_after_seconds in message detail. */
  check(key: string, isAuthRoute: boolean): { remaining: number; retry_after_seconds: number } {
    const limit = isAuthRoute ? this.config.authMaxPerWindow : this.config.maxPerWindow;
    const t = this.now().getTime();
    this.evict(t);
    const bucketKey = `${isAuthRoute ? "auth" : "api"}:${key}`;
    let bucket = this.hits.get(bucketKey);
    if (!bucket || t >= bucket.resetAt) {
      bucket = { count: 0, resetAt: t + this.config.windowMs };
      this.hits.set(bucketKey, bucket);
    }
    bucket.count += 1;
    const retry = Math.max(1, Math.ceil((bucket.resetAt - t) / 1000));
    if (bucket.count > limit) {
      const err = new ApiError(429, "RATE_LIMITED", "error.rate_limited");
      err.retry_after_seconds = retry;
      throw err;
    }
    return { remaining: limit - bucket.count, retry_after_seconds: retry };
  }
}

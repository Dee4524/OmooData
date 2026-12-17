import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Minimal HS256 JWT for access tokens (15 min). No external dependency.
function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}
export interface AccessClaims {
  sub: string;
  role: string;
  iat: number;
  exp: number;
}
export function signAccessToken(secret: string, userId: string, role: string, ttlSeconds: number, now = Date.now()): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const iat = Math.floor(now / 1000);
  const payload = b64url(JSON.stringify({ sub: userId, role, iat, exp: iat + ttlSeconds }));
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}
export function verifyAccessToken(secret: string, token: string, now = Date.now()): AccessClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AccessClaims;
    if (!claims.sub || claims.exp * 1000 <= now) return null;
    return claims;
  } catch {
    return null;
  }
}
export function newRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}
export function newOtp(): string {
  // 6-digit, crypto-random
  const n = randomBytes(4).readUInt32BE(0) % 1_000_000;
  return String(n).padStart(6, "0");
}

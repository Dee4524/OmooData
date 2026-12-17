import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (
  password: string, salt: Buffer, keylen: number, options: object,
) => Promise<Buffer>;

// NOTE: Argon2id is the target (Claude design). It needs a native dependency
// (argon2 / @node-rs/argon2). Skeleton uses Node built-in scrypt with strong
// params and a versioned hash format so hashes can migrate to Argon2id later
// without a password reset: format is `scrypt$N$r$p$saltB64$hashB64`.
const N = 32768, R = 8, P = 1, KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: 128 * N * R * 2 });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scryptAsync(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  // For refresh tokens / OTPs at rest. SHA-256 via WebCrypto is async;
  // use node:crypto createHash synchronously.
  return createHashHex(token);
}
import { createHash } from "node:crypto";
function createHashHex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

import type { Config } from "../config.ts";
import { ApiError, badRequest, unauthorized } from "../errors.ts";
import { normalizeEmail, normalizePhone } from "../phone.ts";
import { hashPassword, hashToken, verifyPassword } from "./password.ts";
import { newOtp, newRefreshToken, signAccessToken, verifyAccessToken } from "./tokens.ts";
import type { AuditLog } from "../audit.ts";
import { createHmac, timingSafeEqual } from "node:crypto";

export const MAX_NAME_LENGTH = 80;
export const MAX_PASSWORD_LENGTH = 128;
export const OTP_COOLDOWN_MS = 60_000;

export interface User {
  id: string;
  name: string;
  phone: string | null; // +234...
  email: string | null;
  password_hash: string;
  role: "customer" | "support" | "admin" | "owner";
  status: "active" | "suspended";
  phone_verified_at: string | null; // verify before wallet funding / large orders / family admin (later)
  failed_logins: number;
  locked_until: number | null;
  created_at: string;
}
interface RefreshRecord { user_id: string; expires_at: number; revoked: boolean }
interface OtpRecord { user_id: string; otp_hash: string; expires_at: number; attempts: number; used: boolean; requested_at?: number }

export interface AuthTokens { access_token: string; refresh_token: string; token_type: "Bearer"; expires_in: number }
export type OtpDelivery = (user: User, otp: string) => void;

/**
 * Auth service, pieces 2. In-memory store for skeleton/tests;
 * Postgres tables in migrations/002_auth.sql mirror these records.
 * Login wall: every route except signup/login/refresh/recovery/health
 * requires a valid access token (enforced in http/app.ts).
 * No OTP at signup (accepted risk R1); OTP only for password recovery.
 */
export class AuthService {
  users = new Map<string, User>();
  private refresh = new Map<string, RefreshRecord>(); // key: hashToken(refresh)
  private otps = new Map<string, OtpRecord>(); // key: user_id
  private config: Config;
  private audit: AuditLog;
  private deliverOtp: OtpDelivery;
  // Serializes signup/login/recovery/reset so duplicate-signup and
  // lockout-counter races cannot interleave across the scrypt await.
  private queue: Promise<unknown> = Promise.resolve();
  private serialized<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
  /** OTP at rest: HMAC keyed by the server secret + user id, so a leaked
   *  6-digit hash cannot be brute-forced offline without the secret. */
  private otpHash(userId: string, otp: string): string {
    return createHmac("sha256", this.config.authTokenSecret).update(`${userId}:${otp}`).digest("hex");
  }
  private otpMatches(userId: string, otp: string, stored: string): boolean {
    const a = Buffer.from(this.otpHash(userId, otp), "utf8");
    const b = Buffer.from(stored, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }
  /** ADMIN_EMAILS/ADMIN_PHONES bootstrap: promote on signup/login. */
  private applyStaffBootstrap(user: User): void {
    const isAdmin = (user.email !== null && (this.config.adminEmails ?? []).includes(user.email))
      || (user.phone !== null && (this.config.adminPhones ?? []).includes(user.phone));
    if (isAdmin && user.role === "customer") {
      user.role = "admin";
      this.audit.log(user.id, "auth.admin_bootstrap", {});
    }
  }
  private checkPasswordShape(password?: string): void {
    if (!password || password.length < 8) throw badRequest("PASSWORD_TOO_SHORT");
    if (password.length > MAX_PASSWORD_LENGTH) throw badRequest("PASSWORD_TOO_LONG");
  }
  constructor(config: Config, audit: AuditLog, deliverOtp: OtpDelivery = () => {}) {
    this.config = config;
    this.audit = audit;
    this.deliverOtp = deliverOtp;
  }

  private findByIdentifier(identifier: string): User | null {
    const phone = normalizePhone(identifier);
    const email = normalizeEmail(identifier);
    for (const u of this.users.values()) {
      if (phone && u.phone === phone) return u;
      if (email && u.email === email) return u;
    }
    return null;
  }
  private issueTokens(user: User): AuthTokens {
    const refresh = newRefreshToken();
    this.refresh.set(hashToken(refresh), {
      user_id: user.id,
      expires_at: Date.now() + this.config.refreshTokenTtlSeconds * 1000,
      revoked: false,
    });
    return {
      access_token: signAccessToken(this.config.authTokenSecret, user.id, user.role, this.config.accessTokenTtlSeconds),
      refresh_token: refresh,
      token_type: "Bearer",
      expires_in: this.config.accessTokenTtlSeconds,
    };
  }
  publicUser(u: User): object {
    return { id: u.id, name: u.name, phone: u.phone, email: u.email, role: u.role, created_at: u.created_at };
  }

  async signup(input: { name?: string; phone?: string; email?: string; password?: string }): Promise<{ user: object; tokens: AuthTokens }> {
    return this.serialized(() => this.signupLocked(input));
  }
  private async signupLocked(input: { name?: string; phone?: string; email?: string; password?: string }): Promise<{ user: object; tokens: AuthTokens }> {
    const name = (input.name ?? "").trim();
    if (name.length < 2) throw badRequest("NAME_REQUIRED");
    if (name.length > MAX_NAME_LENGTH) throw badRequest("NAME_TOO_LONG");
    this.checkPasswordShape(input.password);
    const phone = input.phone ? normalizePhone(input.phone) : null;
    const email = input.email ? normalizeEmail(input.email) : null;
    if (input.phone && !phone) throw badRequest("PHONE_INVALID");
    if (input.email && !email) throw badRequest("EMAIL_INVALID");
    if (!phone && !email) throw badRequest("IDENTIFIER_REQUIRED");
    for (const u of this.users.values()) {
      if ((phone && u.phone === phone) || (email && u.email === email)) {
        throw new ApiError(409, "ACCOUNT_EXISTS", "error.account_exists");
      }
    }
    const user: User = {
      id: crypto.randomUUID(), name, phone, email,
      password_hash: await hashPassword(input.password as string),
      role: "customer", status: "active", phone_verified_at: null,
      failed_logins: 0, locked_until: null, created_at: new Date().toISOString(),
    };
    this.applyStaffBootstrap(user);
    this.users.set(user.id, user);
    this.audit.log(user.id, "auth.signup", { phone: Boolean(phone), email: Boolean(email) });
    return { user: this.publicUser(user), tokens: this.issueTokens(user) };
  }

  async login(input: { identifier?: string; password?: string }): Promise<{ user: object; tokens: AuthTokens }> {
    return this.serialized(() => this.loginLocked(input));
  }
  private async loginLocked(input: { identifier?: string; password?: string }): Promise<{ user: object; tokens: AuthTokens }> {
    const user = input.identifier && input.identifier.length <= 254
      ? this.findByIdentifier(input.identifier) : null;
    // Generic error: never reveal whether account exists.
    if (!user || !input.password || input.password.length > MAX_PASSWORD_LENGTH) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "error.invalid_credentials");
    }
    if (user.locked_until && user.locked_until > Date.now()) {
      throw new ApiError(423, "ACCOUNT_LOCKED", "error.locked");
    }
    if (user.status !== "active" || !(await verifyPassword(input.password, user.password_hash))) {
      user.failed_logins += 1;
      if (user.failed_logins >= this.config.loginMaxFailures) {
        user.locked_until = Date.now() + this.config.loginLockSeconds * 1000;
        user.failed_logins = 0;
        this.audit.log(user.id, "auth.locked", {});
      }
      throw new ApiError(401, "INVALID_CREDENTIALS", "error.invalid_credentials");
    }
    user.failed_logins = 0;
    user.locked_until = null;
    this.applyStaffBootstrap(user);
    this.audit.log(user.id, "auth.login", {});
    return { user: this.publicUser(user), tokens: this.issueTokens(user) };
  }

  refreshTokens(refreshToken: string): AuthTokens {
    const key = hashToken(refreshToken ?? "");
    const record = this.refresh.get(key);
    if (!record || record.revoked || record.expires_at <= Date.now()) throw unauthorized();
    const user = this.users.get(record.user_id);
    if (!user || user.status !== "active") throw unauthorized();
    record.revoked = true; // rotation: old refresh token dies
    return this.issueTokens(user);
  }

  logout(refreshToken: string): void {
    const record = this.refresh.get(hashToken(refreshToken ?? ""));
    if (record) record.revoked = true;
  }

  /** Always succeeds outwardly (no account enumeration). OTP via delivery callback. */
  requestPasswordRecovery(identifier: string): { ok: true } {
    const user = identifier && identifier.length <= 254 ? this.findByIdentifier(identifier) : null;
    if (user && user.status === "active") {
      const existing = this.otps.get(user.id);
      // Cooldown: a repeat request inside the window keeps the first
      // OTP valid and sends nothing new (anti spam / enumeration-safe).
      if (existing && !existing.used && existing.requested_at
        && Date.now() - existing.requested_at < OTP_COOLDOWN_MS) {
        return { ok: true };
      }
      const otp = newOtp();
      this.otps.set(user.id, {
        user_id: user.id, otp_hash: this.otpHash(user.id, otp),
        expires_at: Date.now() + this.config.otpTtlSeconds * 1000, attempts: 0, used: false,
        requested_at: Date.now(),
      });
      this.deliverOtp(user, otp); // email/SMS wiring is a later piece; tests capture here
      this.audit.log(user.id, "auth.recovery_requested", {});
    }
    return { ok: true };
  }

  async resetPassword(input: { identifier?: string; otp?: string; new_password?: string }): Promise<{ ok: true }> {
    return this.serialized(() => this.resetPasswordLocked(input));
  }
  private async resetPasswordLocked(input: { identifier?: string; otp?: string; new_password?: string }): Promise<{ ok: true }> {
    this.checkPasswordShape(input.new_password);
    const user = input.identifier ? this.findByIdentifier(input.identifier) : null;
    const record = user ? this.otps.get(user.id) : undefined;
    if (!user || !record || record.used || record.expires_at <= Date.now() || !input.otp) {
      throw new ApiError(400, "OTP_INVALID", "error.otp_invalid");
    }
    record.attempts += 1;
    if (record.attempts > this.config.otpMaxAttempts || !this.otpMatches(user.id, input.otp, record.otp_hash)) {
      throw new ApiError(400, "OTP_INVALID", "error.otp_invalid");
    }
    record.used = true;
    user.password_hash = await hashPassword(input.new_password as string);
    user.failed_logins = 0;
    user.locked_until = null;
    // Invalidate all sessions after reset.
    for (const r of this.refresh.values()) if (r.user_id === user.id) r.revoked = true;
    this.audit.log(user.id, "auth.password_reset", {});
    return { ok: true };
  }

  authenticate(accessToken: string | null): User {
    if (!accessToken) throw unauthorized();
    const claims = verifyAccessToken(this.config.authTokenSecret, accessToken);
    if (!claims) throw unauthorized();
    const user = this.users.get(claims.sub);
    if (!user || user.status !== "active") throw unauthorized();
    return user;
  }
}

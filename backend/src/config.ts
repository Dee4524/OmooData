export interface Config {
  port: number;
  host: string;
  nodeEnv: string;
  authTokenSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  otpTtlSeconds: number;
  otpMaxAttempts: number;
  loginMaxFailures: number;
  loginLockSeconds: number;
  // Pieces 6-7: TEST MODE ONLY. There is no live gateway/provider wiring
  // and no real keys in this codebase; loadConfig refuses live modes.
  paymentsMode: "test";
  providerMode: "mock";
  paymentWebhookSecret: string; // test secret for HMAC webhook signing
  refundInitiateAfterMinutes: number;
  providerMaxAttempts: number;
  // Piece 10: Telegram alerts are a STUB (queue/log only). No bot token,
  // no chat id, no real send anywhere in this codebase.
  telegramAlertsMode: "stub";
  databaseUrl: string | null; // Stage 5: Railway Postgres; null = in-memory
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const nodeEnv = env.NODE_ENV ?? "development";
  const secret = env.AUTH_TOKEN_SECRET ?? (nodeEnv === "production" ? "" : "dev-only-secret-change-me");
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_TOKEN_SECRET must be set (>=16 chars) in production");
  }
  const paymentsMode = env.PAYMENTS_MODE ?? "test";
  if (paymentsMode !== "test") {
    throw new Error("PAYMENTS_MODE must be 'test': no live gateway keys/wiring yet (review gate)");
  }
  const providerMode = env.PROVIDER_MODE ?? "mock";
  if (providerMode !== "mock") {
    throw new Error("PROVIDER_MODE must be 'mock': Phase 0 provider test comes before real wiring");
  }
  const webhookSecret = env.PAYMENT_WEBHOOK_SECRET_TEST
    ?? (nodeEnv === "production" ? "" : "test-webhook-secret-dev-only");
  if (!webhookSecret || webhookSecret.length < 8) {
    throw new Error("PAYMENT_WEBHOOK_SECRET_TEST must be set (>=8 chars) in production");
  }
  const telegramMode = env.TELEGRAM_ALERTS_MODE ?? "stub";
  if (telegramMode !== "stub") {
    throw new Error("TELEGRAM_ALERTS_MODE must be 'stub': no real Telegram send/token yet (review gate)");
  }
  const refundMinutes = Number(env.REFUND_INITIATE_AFTER_MINUTES ?? 15);
  if (!Number.isFinite(refundMinutes) || refundMinutes <= 0) throw new Error("REFUND_INITIATE_AFTER_MINUTES invalid");
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT invalid");
  return {
    port,
    // Railway injects PORT and routes to it: must listen on 0.0.0.0 there.
    host: env.HOST ?? (env.RAILWAY_ENVIRONMENT || env.PORT ? "0.0.0.0" : "127.0.0.1"),
    nodeEnv,
    authTokenSecret: secret,
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60,
    otpTtlSeconds: 10 * 60,
    otpMaxAttempts: 5,
    loginMaxFailures: 5,
    loginLockSeconds: 15 * 60,
    paymentsMode: "test",
    providerMode: "mock",
    paymentWebhookSecret: webhookSecret,
    refundInitiateAfterMinutes: refundMinutes,
    providerMaxAttempts: 3,
    telegramAlertsMode: "stub",
    databaseUrl: env.DATABASE_URL?.trim() ? env.DATABASE_URL.trim() : null,
  };
}

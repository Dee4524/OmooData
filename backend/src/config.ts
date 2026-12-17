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
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const nodeEnv = env.NODE_ENV ?? "development";
  const secret = env.AUTH_TOKEN_SECRET ?? (nodeEnv === "production" ? "" : "dev-only-secret-change-me");
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_TOKEN_SECRET must be set (>=16 chars) in production");
  }
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT invalid");
  return {
    port,
    host: env.HOST ?? "127.0.0.1",
    nodeEnv,
    authTokenSecret: secret,
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60,
    otpTtlSeconds: 10 * 60,
    otpMaxAttempts: 5,
    loginMaxFailures: 5,
    loginLockSeconds: 15 * 60,
  };
}

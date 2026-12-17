# OmooData Security Checklist

Status key: [x] done in code · [ ] needs Ahmed/human/hosting (beta gate).

## Done in code
- [x] Full login wall; only health, auth entry, signed webhook public
- [x] Passwords scrypt (versioned hash; Argon2id migration path, no reset)
- [x] Access token 15 min HS256; refresh 30d rotating + hashed at rest
- [x] Login lockout 5 failures / 15 min; generic login errors (no enumeration)
- [x] OTP recovery only: 6-digit, hashed, 10 min, 5 attempts, single-use,
      sessions invalidated on reset, no enumeration on request
- [x] Server-side pricing only; client amounts/roles/ownership never trusted
- [x] Webhook HMAC signature over raw body + amount/currency/reference
      verification; paid exactly once; duplicate webhook harmless
- [x] Idempotency keys on orders/payments/refunds/rewards/family gifts
- [x] Ledger double-entry append-only, protected balances never negative,
      serialized posting (concurrent spends cannot overspend)
- [x] Provider: never retry ambiguous buy; status check before any retry
- [x] Refund intent-first, exactly one per order, destination = source
- [x] Fraud velocity/review/holds/chargeback freeze; audit log on decisions
- [x] Rate limiting: general + stricter auth routes, 429 + retry_after
- [x] Security headers: nosniff, frame DENY, CSP default-src 'none',
      no-referrer, no-store, HSTS
- [x] Request body cap 64 KB (413); JSON shape validation; error shape
      without internals; x-request-id on every response
- [x] Config refuses live modes: PAYMENTS_MODE=test, PROVIDER_MODE=mock,
      TELEGRAM_ALERTS_MODE=stub; production requires real secrets
- [x] No secrets/keys/tokens in repo; .env.example placeholders only

## Before live keys / deployment (human + Ahmed)
- [ ] Human review: webhooks, ledger/wallet, provider retry, refunds,
      reconciliation (see BETA-READINESS.md #7)
- [ ] External security check / pen test of deployed staging
- [ ] Secrets in hosting secret manager, rotation plan; never in chat/git
- [ ] HTTPS everywhere (proxy), HSTS verified, secure cookie flags if cookies added
- [ ] Postgres: least-privilege DB user, TLS, encrypted backups + restore test,
      append-only triggers verified (ledger/audit/plan_prices)
- [ ] Admin 2FA + transaction PIN decision; admin IP allowlist if feasible
- [ ] Phone verification before wallet funding / large orders / family admin
      (accepted signup risk R1 until then)
- [ ] Log masking (phones, tokens, OTPs), log retention, alerting on 5xx/429 spikes
- [ ] Dependency audit when first dependencies are added (pg driver, Argon2id)
- [ ] NDPA privacy policy, terms, refund policy published; data retention rules
- [ ] Gateway/provider key scoping: test vs live keys separated, webhook
      secret rotation, IP allowlist if gateway supports it
- [ ] Rate limiter moved to Redis/gateway if more than one instance runs
- [ ] Scheduler hardening: sweep + family due-runner + coin expiry as
      authenticated jobs, not public endpoints

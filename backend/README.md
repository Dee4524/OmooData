# OmooData Backend — Skeleton Pieces 1–3

Nigerian data subscription (VTU) platform backend. **Data sharp-sharp, refund sharp-sharp.**
This is pieces 1–3 only: skeleton/config/settings/audit, auth (login wall),
catalogue with versioned prices. **No real money, no provider/gateway keys,
no deployment.** Phase 0 provider test still comes before provider integration.

## Run

Requires Node >= 22.6 (developed on Node 24). No `npm install` needed —
zero runtime dependencies.

```bash
npm test          # 16 tests, node:test
npm start         # http://127.0.0.1:3000
curl localhost:3000/v1/health
```

Signup then catalogue (login wall — catalogue needs a token):

```bash
curl -X POST localhost:3000/v1/auth/signup -H 'content-type: application/json' \
  -d '{"name":"Ahmed Test","phone":"08031234567","password":"password123"}'
# use tokens.access_token from the response:
curl localhost:3000/v1/catalogue/plans?network=GLO -H 'authorization: Bearer <token>'
```

Env: see `.env.example`. `AUTH_TOKEN_SECRET` (>=16 chars) is required in production.

## Stack choice — justification

TypeScript modular monolith, but **plain Node `http` instead of Fastify/NestJS
for the skeleton**: zero dependencies means `npm test`/`npm start` work anywhere
with no install, no native builds, nothing to audit yet. Node 24 runs the
TypeScript directly (type-stripping; code uses erasable syntax only — no enums
or parameter properties). Services (`src/auth`, `src/catalogue`) are
framework-agnostic; swapping in Fastify later only touches `src/http/app.ts`.
Revisit when we need schema validation plugins, rate limiting, or OpenAPI
generation at scale — likely piece 4–6.

Postgres is the production database; `migrations/*.sql` are the schema.
No live DB is wired yet — services use in-memory stores mirroring the tables,
so logic is testable now and the repository swap is mechanical later.

Password hashing: **scrypt** (Node built-in, N=32768) for now. Argon2id is the
target but needs a native dependency; hash format is versioned
(`scrypt$...`) so migration to `argon2id$...` needs no password reset.

## Settled decisions implemented

- Full login wall: only health + signup/login/refresh/recovery are public.
  Name + phone **or** email + password; OTP only for password recovery.
  No OTP at signup (accepted risk; verify phone before wallet funding /
  large orders / family admin in later pieces).
- Networks MTN / Airtel / T2 / **Glo at launch, no cashback on Glo**.
  Cashback 0.5% card/transfer, 1% wallet (credited after delivery, later piece).
- Money is integer **kobo** everywhere (`*_kobo`), never float.
- API: `/v1`, JSON, snake_case, `x-request-id`, error shape
  `{error:{code,message_key,message,request_id}}`, English strings in
  `src/strings.ts` for later Pidgin/Hausa/Yoruba/Igbo.
- Margin guard: warn net < ₦10, block net < ₦0 unless admin/owner override
  with reason. Gateway fee estimate = Paystack NG (card 1.5%+₦100 waived
  under ₦2,500 cap ₦2,000; transfer 1% cap ₦300; wallet 0).
- Ported numbers: detection warns, never blocks.
- Settings defaults: refund checks 2/5/10 min, initiate 15 min
  (30 closed beta), support 07:00–22:00 WAT, rewards cap 1% revenue,
  check-in unlock ₦10,000 cumulative, 10 coins = ₦0.50, redeem min 1,000.
- Access token 15 min (HS256), refresh 30 days rotating + hashed at rest,
  login lockout 5 failures / 15 min, OTP 6-digit / 10 min / 5 attempts / single use.

## Layout

```
src/config.ts            env config + validation
src/money.ts             kobo, cashback, gateway fees, margin guard
src/phone.ts             NG phone normalize + network prefix detection
src/strings.ts           message keys (i18n-ready)
src/errors.ts            ApiError + error shape
src/settings.ts          runtime settings defaults
src/audit.ts             audit log sink
src/auth/service.ts      signup/login/refresh/logout/OTP recovery
src/auth/password.ts     scrypt hashing (Argon2id later)
src/auth/tokens.ts       HS256 access tokens, refresh/OTP generation
src/catalogue/catalogue.ts  networks/plans/versioned prices/quote
src/http/app.ts          routes + login wall (only framework-coupled file)
src/server.ts            entry point
migrations/001..003      Postgres schema + seed (settings/audit, auth, catalogue)
tests/                   money, auth, catalogue, http integration
docs/openapi.json        API contract sketch for pieces 1-3
```

## Placeholders / not yet

- Seed plan prices/costs are **placeholders** pending Phase 0 Gsubz test
  (real prices/speed/failure/refund). Retail anchors from Dec 2026 research.
- No orders, payments, provider adapter, ledger, refunds, wallet, rewards
  engine, admin, reconciliation (pieces 4+; review gates before live keys).
- OTP delivery (email/SMS) is a callback stub — tests capture it; wiring later.
- No deployment, no GitHub push from this skeleton step.

## Next pieces

4 ledger core (review gate) → 5 orders/state machine → 6 payments test mode
(review gate) → 7 provider adapter after Phase 0 (review gate) →
8 refund engine + wallet (review gate) → 9 rewards → 10 admin/reconciliation.

# OmooData Backend — Pieces 1–8

Nigerian data subscription (VTU) platform backend. **Data sharp-sharp, refund sharp-sharp.**
Pieces 1–8: skeleton/config/settings/audit, auth (login wall), catalogue with
versioned prices, **ledger core, orders/state machine/tracker, payments
(test-mode mock), provider adapter (mock), refund engine + wallet**.
**No real money, no provider/gateway keys, no deployment, no GitHub push.**
Phase 0 provider test still comes before any real provider integration, and
live gateway keys are a review gate. `loadConfig` refuses
`PAYMENTS_MODE != test` and `PROVIDER_MODE != mock`.

## Run

Requires Node >= 22.6 (developed on Node 24). No `npm install` needed —
zero runtime dependencies.

```bash
npm test          # 52 tests, node:test
npm start         # http://127.0.0.1:3000
curl localhost:3000/v1/health
```

End-to-end in test mode (signup → top up wallet → buy data → tracker):

```bash
TOKEN=$(curl -s -X POST localhost:3000/v1/auth/signup -H 'content-type: application/json' \
  -d '{"name":"Ahmed Test","phone":"08031234567","password":"password123"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["tokens"]["access_token"])')
# Wallet top-up via mock gateway, then simulate paying at the gateway:
curl -X POST localhost:3000/v1/wallet/topup -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"amount_kobo":500000,"payment_method":"transfer","idempotency_key":"topup-0001"}'
curl -X POST localhost:3000/v1/payments/<reference>/mock/simulate-success \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}'
# Buy from wallet (server prices it; mock provider delivers; cashback posts):
curl -X POST localhost:3000/v1/orders -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"plan_id":"mtn-1gb-30d","recipient_phone":"08031234567","payment_method":"wallet","idempotency_key":"order-0001"}'
curl localhost:3000/v1/wallet -H "authorization: Bearer $TOKEN"
```

Env: see `.env.example`. `AUTH_TOKEN_SECRET` (>=16 chars) and
`PAYMENT_WEBHOOK_SECRET_TEST` (>=8 chars, test secret only) are required in
production. `REFUND_INITIATE_AFTER_MINUTES` defaults to 15.

## Stack choice — justification

TypeScript modular monolith, but **plain Node `http` instead of Fastify/NestJS**:
zero dependencies means `npm test`/`npm start` work anywhere with no install,
no native builds, nothing to audit yet. Node 24 runs the TypeScript directly
(type-stripping; erasable syntax only — no enums or parameter properties).
Services are framework-agnostic; swapping in Fastify later only touches
`src/http/app.ts`.

Postgres is the production database; `migrations/*.sql` are the schema.
No live DB is wired yet — services use in-memory stores mirroring the tables,
so logic is testable now and the repository swap is mechanical later.

Password hashing: **scrypt** (Node built-in, N=32768) for now. Argon2id is the
target but needs a native dependency; hash format is versioned
(`scrypt$...`) so migration to `argon2id$...` needs no password reset.

## Settled decisions implemented

- Full login wall: only health + signup/login/refresh/recovery are public,
  plus the payment webhook (gateway has no account; HMAC signature verified).
  Name + phone **or** email + password; OTP only for password recovery.
  No OTP at signup (accepted risk; verify phone before wallet funding /
  large orders / family admin in later pieces).
- Networks MTN / Airtel / T2 / **Glo at launch, no cashback on Glo**.
  Cashback 0.5% card/transfer, 1% wallet, **posted only after delivery**,
  reversed on refund.
- Money is integer **kobo** everywhere (`*_kobo`), never float. Coins are a
  separate ledger currency/unit.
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
- Refund destination is always the **source** (wallet → wallet,
  card/transfer → back through the gateway), full price; the gateway fee on
  the original charge is our cost, paid out of platform float.

## Pieces 4–8 design

**4 Ledger** (`src/ledger/ledger.ts`, migration 004). Double-entry,
append-only (frozen entries; corrections are reversal transactions).
Accounts: user wallet, user coins, user receivable, platform float ("big
pocket"), gateway clearing, cashback expense, gateway fees, provider cost,
platform revenue, refunds payable, owner funding. Balances are **derived**
from entries, never stored. Posting is serialized through one queue, so the
protected-balance check (wallet/coins/refunds payable/gateway clearing can
never go negative) and the append are atomic — concurrent spends cannot
overspend. In Postgres this is one transaction with `SELECT ... FOR UPDATE`
on account rows + a deferred balanced-transaction constraint trigger.
Idempotency keys: same key + same payload replays, different payload 409s.

**5 Orders** (`src/orders/orders.ts`, migration 005). States
`created → awaiting_payment → paid → processing → delivered`, plus
`failed / refund_initiated / refunded / needs_review`; anything outside the
transition map is a 409 and changes nothing. Every transition (and status
check note) appends an `order_event` — that is the tracker timeline.
Idempotency key unique per user. Price/cost/fee/cashback are snapshotted
from the catalogue server-side; client amounts are ignored.

**6 Payments, test-mode mock** (`src/payments/payments.ts`, migration 006).
Initialise (idempotent per order) → mock checkout → signed webhook
(HMAC-SHA512 over the raw body, `x-paystack-signature` style, test secret)
and/or polling verify fallback. Reference, amount and currency are verified
against our payment record before marking paid; paid happens exactly once,
duplicate webhooks are harmless, forged signatures 401, wrong amount 422.
`POST /v1/payments/:reference/mock/simulate-success` exists only because
everything is test mode. **No real gateway is called.**

**7 Provider adapter, mock** (`src/provider/provider.ts`, migration 007).
Interface `buy/status/balance`; mock scenarios: success, clear failure,
timeout-ambiguous, late success, timeout-then-failed, insufficient float.
Fulfilment rules: retry **only** a clear failure and **only** after a status
check confirms failure; **never** retry an ambiguous buy (double-delivery
risk); poll status instead. Unconfirmable past the window (default 15 min,
configurable, clock injectable) → `needs_review` + auto-refund flag →
refund to source. `POST /v1/admin/orders/sweep` is the scheduler entry
point (status checks + window + refund resume).

**8 Refunds + wallet** (`src/refunds/refunds.ts`, `src/wallet/wallet.ts`,
migration 008). Exactly one refund per order (unique `order_id`), destination
source. **Intent-first**: the refund record with deterministic ledger
idempotency keys is written before any money moves; every step is idempotent,
so a crash at any point resumes (`resumePending`, also run by the sweep)
without ever paying twice. Wallet top-up/spend are ledger posts; cashback
posts only on delivery and reverses on refund — if it was already spent, the
shortfall becomes a user receivable instead of blocking the refund or
overdrawing the wallet. Coins account exists; earning/redeeming is piece 9.

`src/checkout/service.ts` orchestrates: create → pay → confirm → fulfil →
deliver+cashback / fail+refund, with all mutating flows serialized so
webhook vs poll vs sweep vs manual refund cannot interleave on one order.

### Endpoints (all behind login wall except webhook)

```
POST /v1/orders                         create (wallet: pay+fulfil now; card/transfer: mock checkout)
GET  /v1/orders                         my orders
GET  /v1/orders/:id                     tracker (order + events + payment + refund)
POST /v1/orders/:id/payment/initialise  resume payment (same reference)
POST /v1/orders/:id/refund              refund to source (customer: failed/stuck only; staff: any paid)
GET  /v1/wallet  ·  GET /v1/wallet/transactions
POST /v1/wallet/topup                   initialise top-up (test mode)
POST /v1/payments/webhook               public, signature-verified
POST /v1/payments/:reference/poll       polling fallback
POST /v1/payments/:reference/mock/simulate-success   test mode only
GET  /v1/admin/provider/balance         admin/owner
POST /v1/admin/orders/sweep             admin/owner
```

## Layout

```
src/config.ts            env config + validation (refuses live payment/provider modes)
src/money.ts             kobo, cashback, gateway fees, margin guard
src/phone.ts             NG phone normalize + network prefix detection
src/strings.ts           message keys (i18n-ready)
src/errors.ts            ApiError + error shape
src/settings.ts          runtime settings defaults
src/audit.ts             audit log sink
src/auth/                signup/login/refresh/logout/OTP recovery, scrypt, tokens
src/catalogue/           networks/plans/versioned prices/quote
src/ledger/ledger.ts     piece 4: double-entry append-only ledger
src/orders/orders.ts     piece 5: orders, state machine, tracker
src/payments/payments.ts piece 6: test-mode mock gateway, webhook, polling
src/provider/provider.ts piece 7: provider interface + mock scenarios
src/wallet/wallet.ts     piece 8: wallet top-up/spend/cashback via ledger
src/refunds/refunds.ts   piece 8: intent-first refund engine
src/checkout/service.ts  orchestration: pay -> fulfil -> cashback/refund, sweep
src/http/app.ts          routes + login wall (only framework-coupled file)
src/server.ts            entry point
migrations/001..008      Postgres schema (settings/audit, auth, catalogue,
                         ledger, orders, payments, provider, refunds/wallet)
tests/                   money, auth, catalogue, ledger, orders, payments,
                         provider, refunds-wallet, http integration
docs/openapi.json        API contract for pieces 1-8
```

## Placeholders / not yet / caveats

- Seed plan prices/costs are **placeholders** pending Phase 0 Gsubz test
  (real prices/speed/failure/refund). Retail anchors from Dec 2026 research.
- Payments and provider are **mocks**: no real gateway/provider calls, no
  live keys, `mock-gateway.test` checkout URLs are fake. Real integration
  is a review gate after Phase 0.
- In-memory stores mirror the Postgres schema; no live DB wired, so state
  resets on restart. Crash-resume is proven against the in-memory intent
  record + idempotent steps; the same design carries to Postgres, but
  durability itself arrives with the DB swap.
- Wallet top-up bounds (₦100–₦500,000) are placeholder product limits.
- Platform float can go negative in the ledger (owner-funded "big pocket";
  a negative float is a reconciliation alarm, not a reason to block a
  customer refund). Float funding/reconciliation is piece 10.
- Sweep is an endpoint, not a running scheduler yet; refund status-check
  cadence (2/5/10 min) will drive it in production.
- OTP delivery (email/SMS) is a callback stub — tests capture it.
- No rewards engine (9), admin/reconciliation (10), deployment, or GitHub
  push from this step.

## Next pieces

9 rewards (coins/check-in/family gifting) → 10 admin/reconciliation →
Phase 0 provider test → real provider/gateway integration behind review
gates → Postgres repository swap → deployment.

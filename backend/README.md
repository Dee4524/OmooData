# OmooData Backend — Pieces 1–15

Nigerian data subscription (VTU) platform backend. **Data sharp-sharp, refund sharp-sharp.**
Pieces 1–8: skeleton/config/settings/audit, auth (login wall), catalogue with
versioned prices, **ledger core, orders/state machine/tracker, payments
(test-mode mock), provider adapter (mock), refund engine + wallet**.
Pieces 9–11: **rewards (coins/check-in), admin board/float/daily
reconciliation/Telegram alert stub, fraud velocity/review queue/chargeback
holds**.
Pieces 12–15: **family percentage gifting, saved beneficiaries/recent,
support tickets, notifications outbox stub, airtime catalogue/orders,
DB repository layer + migration runner, security hardening
(rate limits/headers/body cap), beta readiness report**
(`docs/BETA-READINESS.md`, `docs/SECURITY.md`).
**No real money, no provider/gateway keys, no deployment, no GitHub push.**
Phase 0 provider test still comes before any real provider integration, and
live gateway keys are a review gate. `loadConfig` refuses
`PAYMENTS_MODE != test`, `PROVIDER_MODE != mock`, and
`TELEGRAM_ALERTS_MODE != stub` (alerts queue/log only, never sent; no bot
token exists in this codebase).

## Run

Requires Node >= 22.6 (developed on Node 24). No `npm install` needed —
zero runtime dependencies.

```bash
npm test          # 87 tests, node:test
npm run migrate:dry   # list migrations + checksums (applies nothing)
npm run migrate:apply # apply 001-014 to DATABASE_URL (Railway pre-deploy)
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

Rewards/admin/fraud quick look (after the flow above, admin role needed
for `/v1/admin/*`): `GET /v1/rewards`, `POST /v1/rewards/check-in`,
`POST /v1/rewards/redeem`, `GET /v1/admin/orders/board`,
`GET /v1/admin/float`, `POST /v1/admin/reconciliation/run`,
`GET /v1/admin/alerts`, `GET /v1/admin/fraud/reviews`.

## Stack choice — justification

TypeScript modular monolith, but **plain Node `http` instead of Fastify/NestJS**:
zero dependencies means `npm test`/`npm start` work anywhere with no install,
no native builds, nothing to audit yet. Node 24 runs the TypeScript directly
(type-stripping; erasable syntax only — no enums or parameter properties).
Services are framework-agnostic; swapping in Fastify later only touches
`src/http/app.ts`.

Postgres is the production database; `migrations/*.sql` are the schema.
Stage 5: `pg` driver (`src/db/pg.ts`), repositories for all aggregates
(`src/db/repositories.ts`), `Dockerfile`, DB-aware `/v1/health`, checklist
in `docs/RAILWAY-SETUP.md`. Repository swap done (option A, free, before
Railway signup): with `DATABASE_URL` set, service state persists in
Postgres `app_state` (migration 015) via a versioned state repository —
write-through snapshot after every mutating request, hydrate on boot;
without it, in-memory mode (local/tests, resets on restart). Proven by
fake-executor + restart E2E tests (97/97); **not yet proven against a
live Postgres** — first proof is Railway staging. Single-instance only
until a per-entity async refactor (review gate before live money).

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
  check-in unlock ₦10,000 cumulative, 10 coins = ₦0.50, redeem min 1,000,
  10 coins/day +30/+100 streak bonuses, 90-day coin expiry.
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

## Pieces 9–11 design

**9 Rewards** (`src/rewards/rewards.ts`, migration 009). Check-in unlocks
after **₦10,000 cumulative delivered** purchases (refunded orders excluded;
Glo spend counts toward the unlock even though Glo earns no cashback).
**10 coins/day, +30 at every 7-day streak milestone, +100 at every 30-day
milestone** (prototype values), one check-in per user per **WAT
(Africa/Lagos)** day — same idempotency key replays, a second attempt 409s.
**10 coins = ₦0.50** (1 coin = 5 kobo); **redeem minimum 1,000 coins =
₦50** wallet credit via the ledger (COINS burn + NGN `rewards_expense`
credit, intent-first redemption record, deterministic keys, FIFO lot
consumption). Lots **expire 90 days** after earning (lazy sweep on rewards
reads + `POST /v1/admin/rewards/expire`); expiry burns via the ledger.
**Cap guard:** coin-issuance cost over a trailing 30-day window is capped
at **~1% of delivered revenue** in that window (configurable percent +
window); near the cap the award is reduced to the remaining allowance,
then paused at zero — the check-in and streak still record. Cashback
(0.5%/1%, none on Glo) is separate and margin-priced, so it is reported
alongside coin cost but **not** counted against the cap by default
(`capIncludeCashback` flips that; 1% wallet cashback alone would
otherwise pause coins permanently).

**10 Admin/reconciliation/alerts** (`src/admin/`, migration 010).
Order board: counts by state, stuck `processing`/`needs_review` older
than 5 min (configurable), today's totals, fraud counters. Float panel:
provider balance (spendable float), ledger float/clearing/refunds
payable, today + trailing-24h provider spend, **hours-of-cover estimate**
(provider balance ÷ trailing-24h hourly spend; `null` when no recent
spend — never a fake infinity), rewards-cap status. **Daily 3-way
reconciliation** (orders vs payments vs provider/refunds/ledger) for one
WAT day produces typed mismatch items (`paid_order_without_paid_payment`,
`delivered_without_provider_cost_ledger`, `paid_topup_without_wallet_credit`,
`ledger_unbalanced`, …) plus totals; a clean day is `mismatches: []`.
**Telegram alerts are a stub**: stuck orders, low float, reconciliation
mismatches and pending fraud reviews queue/log alerts (deduped) that are
never sent (`delivery: "stub_no_send"`, `sent_at: null`). Admin endpoints
are role-gated: admin/owner for money views and actions, support may read
the board and fraud queue.

**11 Fraud** (`src/fraud/fraud.ts`, migration 011). Velocity checked in
the **checkout hook before order creation**, so review/block moves no
money and leaves nothing to unwind; idempotent replays skip the check.
Scopes (all configurable, defaults are starting points): account
orders/hour + orders/day + spend/day + single-order max, **new accounts
(<72h) on lower limits**, recipient orders/day per-account and
all-accounts, device orders/day + distinct accounts/day (`device_id` in
the order body or `x-device-id` header; absent = device checks skipped).
Soft breach → **429 review** (queued case); hard breach (≥2× soft) →
**403 block**. Review queue: **approve** = one-time bypass for that
user+recipient up to the case amount (customer retries, same idempotency
key works); **reject** = 24h user+recipient cooldown; **hold** = freeze.
**Chargebacks** (admin-recorded for now; gateway webhooks come with live
keys) freeze wallet spend, wallet top-up, check-in, coin redemption and
new orders until manual release — coins/balance are frozen, not
confiscated, and refunds **to** the wallet still land. Every case
decision, hold and chargeback is audited.


## Pieces 12–15 design

**12 Family percentage gifting** (`src/family/family.ts`, migration 012).
Circle members each have a percent (must total 100) and a network
(ported override allowed). Quote by **total_mb** (share = percent of
total, closest official plan combination per member, repeats allowed)
or **budget_kobo** (share = percent of budget, most MB within share).
Glo members included; their share earns **no cashback** — quote
cashback is the non-Glo wallet-rate portion only. Execute reserves the
full budget wallet → `family_prepaid` ledger liability, releases each
item back to wallet and gifts it through normal wallet checkout
(fraud/cashback/refunds reuse), then **credits the leftover back to
the wallet**; idempotent per key, partial status if an item fails.
Recurring schedules (weekly/monthly) are records + `runDueSchedules()`
(admin endpoint); no scheduler process runs yet.
**Beneficiaries** (`src/beneficiaries/`): saved label/phone/network
with ported override remembered, ownership-checked CRUD, recent
recipients derived from own orders.

**13 Support + notifications** (`src/support/`, `src/notifications/`,
migration 013). Tickets with category/order link, message thread,
status flow (customers resolve/close own; staff reply → pending_user).
Notifications are an **outbox stub**: queued/logged, deduped,
`delivery: "stub_no_send"`, `sent_at: null` — no SMS/email/WhatsApp/
Telegram sender exists. Order-delivered, family-gift and support-reply
events enqueue.

**14 Airtime + DB layer** (migration 014). Airtime denominations
₦100/200/500/1000 on all four networks reuse plans/prices/orders/
checkout/provider/refunds (`kind: "airtime"`, `?kind=airtime`);
placeholder cost 98% of face value, cashback rules unchanged (none on
Glo; small card airtime can margin-block). DB layer
(`src/db/repositories.ts`): repository interfaces + Postgres
implementations (users/orders/ledger/wallet + whitelisted table repos
for catalogue/payments/refunds/rewards/family/beneficiaries/support/
fraud/admin), migration listing/checksums/drift plan, `scripts/migrate.ts`
dry-run/apply CLI. State persistence: `src/db/state-store.ts` +
`src/db/persistence.ts` (see Stage 5 above).

**15 Security + beta readiness** (`src/security/security.ts`,
`docs/SECURITY.md`, `docs/BETA-READINESS.md`). Fixed-window rate
limiting (general 300/min/IP, auth routes 30/min/IP, 429 +
retry_after), security headers on every response, 64 KB body cap
(413). Beta report lists exactly what remains needing Ahmed/human/
Phase 0: provider ₦10k test, gateway account, hosting/Postgres,
domain/handles, CAC/tax, human review gates, OTP/notification
delivery, Telegram bot, float, support staffing, front-end wiring,
closed beta.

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
GET  /v1/rewards                        coins, unlock progress, streak, expiry
POST /v1/rewards/check-in               daily check-in (one per WAT day)
POST /v1/rewards/redeem                 min 1,000 coins = ₦50 wallet credit
GET  /v1/admin/orders/board             staff: counts, stuck >5min, today
GET  /v1/admin/float                    admin/owner: float, spend, hours cover
POST /v1/admin/reconciliation/run       admin/owner: daily 3-way recon
GET  /v1/admin/reconciliation/latest    admin/owner (or /:id)
GET  /v1/admin/alerts                   admin/owner: Telegram STUB queue
POST /v1/admin/alerts/evaluate|test     admin/owner
POST /v1/admin/rewards/expire           admin/owner: 90-day lot expiry sweep
GET  /v1/admin/fraud/reviews            staff: review queue (?status=)
POST /v1/admin/fraud/reviews/:id/approve|reject|hold   admin/owner
POST /v1/admin/fraud/check              staff: dry-run velocity check
GET|POST /v1/admin/fraud/holds          staff read / admin place hold
POST /v1/admin/fraud/holds/:id/release  admin/owner
GET|POST /v1/admin/fraud/chargebacks    staff read / admin record (freezes)
GET|POST /v1/beneficiaries              saved beneficiaries (+ /recent)
PATCH|DELETE /v1/beneficiaries/:id
GET|POST /v1/family/circles             family circles (percents total 100)
POST /v1/family/circles/:id/quote       total_mb OR budget_kobo quote
POST /v1/family/circles/:id/gift        execute from wallet, leftover credited
POST /v1/family/circles/:id/schedules   recurring weekly/monthly record
GET  /v1/family/schedules · POST /v1/family/schedules/:id/pause|resume|cancel
POST /v1/admin/family/schedules/run-due admin/owner
GET|POST /v1/support/tickets            my tickets (+ /:id, /:id/reply, /:id/status)
GET  /v1/admin/support/tickets          staff queue
GET  /v1/notifications                  outbox STUB (never sent)
GET  /v1/catalogue/plans?kind=airtime   airtime denominations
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
src/checkout/service.ts  orchestration: fraud check -> pay -> fulfil -> cashback/refund, sweep
src/rewards/rewards.ts   piece 9: check-in coins, lots/expiry, redeem, 1% cap
src/admin/admin.ts       piece 10: board, float panel, 3-way reconciliation
src/admin/alerts.ts      piece 10: Telegram alert STUB queue (never sends)
src/fraud/fraud.ts       piece 11: velocity, review queue, holds, chargebacks
src/family/family.ts     piece 12: percentage gifting, leftover credit, schedules
src/beneficiaries/       piece 12: saved beneficiaries + recent recipients
src/support/support.ts   piece 13: support tickets/messages/status
src/notifications/       piece 13: notifications outbox STUB (never sends)
src/db/repositories.ts   piece 14: repository interfaces, Postgres stubs, migrations
src/security/security.ts piece 15: rate limiting, headers, body cap
scripts/migrate.ts       migration runner CLI (dry-run; apply needs live Postgres)
src/http/app.ts          routes + login wall (only framework-coupled file)
src/server.ts            entry point
migrations/001..014      Postgres schema (settings/audit, auth, catalogue,
                         ledger, orders, payments, provider, refunds/wallet,
                         rewards, admin/reconciliation, fraud, family/
                         beneficiaries, support/notifications, airtime/db)
tests/                   money, auth, catalogue, ledger, orders, payments,
                         provider, refunds-wallet, rewards, admin, fraud,
                         http integration (incl. pieces 9-11)
docs/openapi.json        API contract for pieces 1-15
docs/BETA-READINESS.md   finished vs blocked (Ahmed/human/Phase 0 list)
docs/SECURITY.md         security checklist (done vs beta gates)
```

## Placeholders / not yet / caveats

- Seed plan prices/costs are **placeholders** pending Phase 0 Gsubz test
  (real prices/speed/failure/refund). Retail anchors from Dec 2026 research.
- Payments and provider are **mocks**: no real gateway/provider calls, no
  live keys, `mock-gateway.test` checkout URLs are fake. Real integration
  is a review gate after Phase 0.
- With `DATABASE_URL`, state persists in Postgres `app_state` and
  survives restart (fake-executor + restart E2E tested; live Postgres
  proof pending Railway staging). Without it, in-memory mode resets on
  restart. Snapshot is whole-app JSONB, single instance: fine for
  staging/closed beta, not multi-instance scale — per-entity async
  repositories are the pre-live-money refactor. Crash-resume is proven
  against the intent record + idempotent steps.
- Wallet top-up bounds (₦100–₦500,000) are placeholder product limits.
- Platform float can go negative in the ledger (owner-funded "big pocket";
  a negative float is a reconciliation alarm, not a reason to block a
  customer refund). Float funding/reconciliation is piece 10.
- Sweep is an endpoint, not a running scheduler yet; refund status-check
  cadence (2/5/10 min) will drive it in production.
- OTP delivery (email/SMS) is a callback stub — tests capture it.
- Rewards values (10/day, +30/+100, 90-day expiry, 1% cap/30-day window)
  and fraud velocity defaults are prototype/starting values, all
  configurable in service config + settings; Ahmed tunes them with real
  usage data. Airtime cost (98% of face) is a placeholder like data prices.
- Telegram alerts never send (stub queue); chargebacks are admin-recorded
  only. Real bot/gateway chargeback webhooks are review gates with keys.
- Cap revenue is delivered-order gross in the window (not net margin);
  if platform revenue stalls, coin awards pause by design.
- No deployment from this step. Notifications/Telegram/OTP delivery are
  stubs; family schedules need a scheduler process; normalized-table
  repositories exist but services persist via the state repository
  until the per-entity refactor.

## Next pieces

See `docs/BETA-READINESS.md`: Phase 0 provider test (₦10k float) →
gateway test mode → hosting/Postgres (live proof of persistence) → human review
gates → OTP/notifications/Telegram → domain/CAC → float → closed beta
→ gradual launch. Nothing with live keys before the review gates.

## Stage 4 — frontend connected
Server also serves the responsive frontend (static, `FRONTEND_DIR` env or
sibling `../omoodata-frontend` / repo `../frontend`) and sends CORS headers
(`CORS_ORIGIN`, default `*` for dev). One origin locally: `npm start` →
http://127.0.0.1:3000 (UI) + `/v1/*` (API).

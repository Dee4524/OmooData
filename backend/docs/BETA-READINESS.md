# OmooData Beta Readiness — what is finished vs blocked

Backend pieces 1–15 are built and tested with **mocks/stubs only**:
no real money, no provider/gateway keys, no deployment, no live DB yet
(persistence code done + fake-executor tested; live proof = staging).
Nothing below can be finished by code alone; each item needs Ahmed,
a human reviewer, an external account, or money. **Do not put live
keys in until the review gates are done.**

## Finished in code (tested, mock/test mode)

- Auth/login wall, catalogue (data + airtime, MTN/Airtel/T2/Glo,
  versioned prices, margin guard), ledger, orders/tracker, payments
  mock (webhook verify, paid-once), provider mock (safe-retry,
  never retry ambiguous, 15-min auto-refund), refunds/wallet/cashback
  (0.5%/1%, none on Glo), rewards coins/check-in/cap, admin board/
  float/reconciliation, fraud velocity/review/holds/chargebacks,
  family percentage gifting (total/budget, closest plans, leftover
  wallet credit, recurring schedule records + due runner),
  beneficiaries/recent, support tickets, notifications outbox stub,
  rate limiting/security headers/body cap, DB repositories for all
  aggregates + migration runner, migrations 001–015, repository-backed
  state persistence (Postgres `app_state` write-through + boot hydrate
  when `DATABASE_URL` set; in-memory otherwise), restart E2E tested
  against a fake Postgres executor — 97/97 tests.

## Blocked — needs Ahmed / external accounts / money

| # | Item | Exactly what is needed | Blocks |
|---|------|------------------------|--------|
| 1 | **Phase 0 provider test** | Ahmed opens Gsubz account, funds **₦10,000 test float**, requests API upgrade (WhatsApp 0802 719 7702), runs ~30–50 real purchases across MTN/Airtel/T2/Glo (data + airtime): record real prices/costs, delivery time, failure modes, refund behaviour. Never paste the API key in chat. | Real prices (seed prices are placeholders), provider adapter wiring, margin confirmation |
| 2 | **Payment gateway** | Ahmed opens Paystack/Flutterwave/Monnify account (Starter tier: BVN + ID), confirms refund-to-source mechanics, caps, settlement timing, DVA/transfer + card fees. Test keys first, live keys only after review gate #7. | Real card/transfer checkout, wallet top-up, refunds to source |
| 3 | **Hosting + Postgres** | Ahmed creates/pays Railway (recommended; EU region, separate staging), managed Postgres, backups + restore test, run `scripts/migrate.ts --apply`, verify persistence against live Postgres (restart test on staging). Repository swap already done in code. | Live durability proof, deployment |
| 4 | **Domain + handles** | Buy omoodata.com (was available 2026-12-14: $6.48 first year Namecheap / $11.81 Porkbun), claim @omoodata Instagram/TikTok (appeared free), check X. | Public launch, email/OTP sender identity, WhatsApp verification |
| 5 | **CAC + tax** | Register business (CAC), get Tax ID, confirm wallet licensing position (spend-only wallet, licensed gateway), NDPA/privacy docs, terms/refund policy pages. Starter gateway tier first; CAC before public money scale. | Scaling past gateway Starter caps, trust, legal |
| 6 | **OTP + notification delivery** | Choose SMS/email sender (e.g. Termii/Resend), sender ID/domain verification, pay per-message. Wire outbox drain + OTP callback. WhatsApp Business number + Meta verification + templates for premium top-up. | Password recovery for real users, order/refund notifications |
| 7 | **Human review gates (before live keys)** | Independent human reviews: payment webhook handling, ledger/wallet/coins, provider retry logic, refund engine, reconciliation matching; external security check (auth, secrets, rate limits, headers — see SECURITY.md). Nigerian quotes not yet obtained. | Live gateway/provider keys — hard gate |
| 8 | **Telegram alerts bot** | Ahmed creates bot via BotFather, provides token + chat ID through secure setup (never chat), flip `TELEGRAM_ALERTS_MODE` from stub after review. | Real stuck-order/low-float/fraud alerts |
| 9 | **Float / big pocket** | Ahmed decides launch float size after Phase 0 numbers (budget undecided; scenarios ₦30k–₦500k), funds provider wallet, sets low-float alert threshold. | Selling at any volume |
| 10 | **Support staffing** | Ahmed 07:00–22:00 WAT at launch; decide cover/scale, support email/WhatsApp number, ticket SLA. | Public launch promise |
| 11 | **Front end connection** | Prototype Space is simulated; connect real front end to this API (framework-agnostic REST/JSON), full translations (Pidgin/Hausa/Yoruba/Igbo), ultra-light pages. | Customers can actually buy |
| 12 | **Closed beta** | Tiny cohort, 30-min auto-refund window, watch success ≥99.5%, median delivery <15s, refund initiated <5min on real orders, reconciliation clean daily; then gradual launch. | Public launch |

## Order of operations

Phase 0 (#1) → gateway test mode (#2) → hosting/Postgres (#3) →
human review (#7) → OTP/notifications (#6) + Telegram (#8) →
domain/CAC (#4/#5, can run in parallel) → float (#9) →
closed beta (#12) → gradual public launch.

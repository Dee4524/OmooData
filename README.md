![OmooData](banner.png)

# OmooData

**Data sharp-sharp, refund sharp-sharp.**

OmooData is a Nigerian data subscription platform built for everyone — students, workers, families, and businesses — that wins on reliability and trust, not just price.

> **Core promise: Data in seconds. If anything fails, your refund is initiated within minutes, back to where you paid from. Wallet optional, never forced.**

## Why OmooData

Most VTU sites share the same failures: debited accounts with no data delivered, long invisible "pending" delays, refunds you have to chase support for, forced wallet funding, and confusing plan types. OmooData is built to fix those:

- **Secure account first** — create an account with your name, phone or email, and password before access. One-time codes are used only for password recovery. No guest checkout.
- **Auto-refund to source** — if delivery fails or cannot be confirmed, the refund is initiated within minutes back to your bank/card/wallet. You never have to ask.
- **Live order tracker** — paid → processing → delivered / failed → refund initiated, with timestamps and a receipt for every order.
- **Plain-language plans** — size, validity, and plan type explained in minimal writing, with explanations behind info buttons.
- **Wrong-number protection** — big confirmation of number + network before payment, saved beneficiaries, and a warning (never a block) for ported numbers, with manual override remembered.
- **Family percentage gifting** — pick a total amount or budget, assign percentages per family member, and each person gets their own subscription on their own network in one action. Leftover change returns to the admin's wallet.
- **Rewards** — daily check-in coins unlocked after ₦10,000 cumulative purchases, plus cashback: 0.5% on card/transfer and 1% on wallet purchases. **No cashback on Glo.**
- **Optional wallet** — open balance with show/hide, pay per order if you prefer, never forced pre-funding.
- **Support in the corner** — a small floating chat bubble that never blocks buying, with human escalation.
- **Themes and languages** — Bright / Dark / Sunset themes and English, Hausa, Fulfulde, Yoruba, Igbo, and Nigerian Pidgin in Settings, keeping the main page swift and simple.

## Launch scope

- **Networks at launch:** MTN, Airtel, T2, and Glo. Glo purchases earn no cashback; all other networks follow the rates above.
- **Data and airtime** at launch, with later phases sequenced after the core is proven.
- **One provider only** — chosen by provider testing. Two providers risk duplicate delivery when a timed-out order delivers late after a failover retry; safe retry rules and auto-refund on unconfirmed delivery protect the customer instead.
- **Fraud controls** — server-side payment verification before delivery, velocity limits, a manual review queue for flagged orders, and dispute holds.
- **No ads.** Revenue comes from transactions.

## Build status

| Stage | What we build | Status |
|---|---|---|
| 1 | Complete website design | ✅ Done |
| 2 | Review and finish backend | ✅ Backend pieces 1–15 built |
| 3 | Build responsive frontend | ✅ Done, mobile-first |
| 4 | Connect frontend to backend | ✅ Done, live API mode with labelled mock fallback |
| 5 | Connect real database | 🔄 Railway prep done: Dockerfile, Postgres driver, core repositories, migration runner, setup checklist. Live staging database next |
| 6 | Integrate payment gateway and data provider | ⏳ Next after database staging and provider testing |
| 7 | Test everything | ⏳ End-to-end, failure/refund, and security testing before launch |
| 8 | Launch | ⏳ Soft launch after testing and review gates |

### Backend (`backend/`)

TypeScript modular monolith, pieces 1–15: skeleton/settings/audit, auth with full login wall, catalogue with versioned prices, double-entry ledger, orders and tracker, test-mode payments, provider adapter with safe-retry rules, refunds and wallet, rewards, admin/reconciliation/alerts, fraud controls, family gifting, beneficiaries, support tickets, notifications outbox, airtime, database layer, and security hardening. Postgres migrations `001`–`014` and an OpenAPI description are included.

**Tests: 93 passing.**

Payments and provider integrations are currently test-mode mocks. No real money, live keys, or deployment yet; human review gates come before any live keys.

### Frontend (`frontend/`)

Responsive, mobile-first, ultra-light HTML/CSS/JS: login wall, buy data/airtime on MTN/Airtel/T2/Glo, wallet, recent transactions, orders/tracker/receipt, family percentage gifting, rewards/check-in, settings themes/languages, and support bubble. Connected to the backend `/v1` API in live mode, with a clearly labelled mock fallback for preview.

## Run locally

One server serves both the frontend and the API:

```bash
cd backend
npm install
npm test
npm start
```

Then open <http://127.0.0.1:3000>. Create an account with a name, phone or email, and a password of at least 8 characters.

Frontend-only preview (mock data): open `frontend/index.html` with a static server such as VS Code Live Server, or add `?mock=1` to the URL.

Database staging: follow `backend/docs/RAILWAY-SETUP.md`. Migrations can be dry-run locally and applied against a real Postgres with `npm run migrate:apply` once `DATABASE_URL` is set.

## Repository layout

- `backend/` — API, ledger, orders, payments/provider adapters, migrations, tests, docs
- `frontend/` — responsive website
- `banner.png` — brand banner (uploaded separately)

Full project definition and roadmap are maintained privately during development.

# Stage 5 — Railway + Postgres setup (Ahmed's checklist)

**Status: prep only. Nothing is signed up, deployed, or paid for yet.**
Code is ready: `Dockerfile`, `pg` driver (`src/db/pg.ts`), repositories
for all aggregates (`src/db/repositories.ts`), migration runner
(`npm run migrate:apply`, migrations 001–015), DB-aware `/v1/health`,
and repository-backed state persistence: with `DATABASE_URL` set the app
hydrates from Postgres `app_state` on boot and write-through saves after
every mutating request.

> Honest limit: persistence is proven by fake-executor + restart E2E
> tests, not yet against a live Postgres — staging is that proof.
> Whole-app snapshot = single instance only; per-entity async refactor
> + human review gate before real money/multi-instance.

## Why Railway (recap)

Postgres + backend in one project, deploy from GitHub, usage-based pricing,
private networking between services, EU region available. Render was the
alternative; Railway is faster to set up and cheaper at our size.

## Costs (estimate, Dec 2026 — verify on railway.com/pricing before paying)

| Item | Estimate |
|---|---|
| Hobby plan | $5/mo, includes $5 usage (card required) |
| Usage rates | RAM $10/GB-mo, CPU $20/vCPU-mo, volume $0.15/GB-mo, egress $0.05/GB |
| Staging (backend + Postgres, small, always on) | ~$9–19/mo total |
| Early production | ~$20–40/mo until traffic grows |
| Free/trial | $0–1 credit; fine to look around, not to run staging |

Set a **usage limit / spending alert** in workspace settings on day one
(75/90/100% emails; a hard limit takes services offline, so alert first,
hard-cap only if you accept downtime). Check Estimated Usage after week 1.

## Exact steps Ahmed clicks (when you say go)

1. **railway.com → Login with GitHub** (account Dee4524). Approve access.
2. **New Project → Deploy from GitHub repo → Dee4524/OmooData.**
   - Service name: `omoodata-backend`
   - **Settings → Root Directory: `backend`** (repo root also holds `frontend/`)
   - Builder: **Dockerfile** (auto-detected from `backend/Dockerfile`)
   - Region: **EU West** (closest good option for Nigeria latency)
3. **+ New → Database → PostgreSQL.** Name it `Postgres` (exact name matters
   for the variable reference below). Same region as the backend.
4. **Backend service → Variables** — add:
   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (reference, private network) |
   | `NODE_ENV` | `production` |
   | `AUTH_TOKEN_SECRET` | long random string you generate (≥16 chars; never paste in chat) |
   | `PAYMENT_WEBHOOK_SECRET_TEST` | random test secret (≥8 chars) |
   | `PAYMENTS_MODE` | `test` (code refuses anything else until review gate) |
   | `PROVIDER_MODE` | `mock` (until Phase 0 provider test passes) |
   | `TELEGRAM_ALERTS_MODE` | `stub` |
   Do **not** set `PORT` — Railway injects it; the app binds `0.0.0.0`.
5. **Backend service → Settings → Deploy:**
   - **Pre-deploy command:** `npm run migrate:apply`
     (applies migrations 001–014 to Postgres before traffic switches;
     re-runs are safe — applied migrations are skipped, drift aborts)
   - **Healthcheck path:** `/v1/health` (returns 503 if DB is down)
   - **Start command:** leave default (Dockerfile `CMD`)
6. **Settings → Networking → Generate Domain** (staging URL like
   `omoodata-backend-staging.up.railway.app`). Custom domain later (Stage 8).
7. **Deploy.** Watch logs: migration lines, then
   `database: postgres (health-checked)`.
8. **Verify:** open `https://<staging-domain>/v1/health` →
   `{"ok":true,...,"database":"ok","db_latency_ms":...}`.
   Send me the staging URL (not secrets) and I verify end-to-end.
9. **Workspace → Usage:** set spending alert (e.g. $20) before forgetting.

## Staging vs production

- **Staging first** (this checklist): one Railway project/environment,
  test-mode payments, mock provider, seed prices. Break things here.
- **Production later:** separate Railway environment (or project) with its
  own Postgres, own secrets, custom domain `omoodata.com`, backups/PITR on,
  only after Phase 0 + gateway test + human review gate (Stage 6–7).
- Never point staging at the production database; never copy prod secrets
  into staging. Migrations run staging first, always.

## Backups

- Enable **Postgres backups / point-in-time recovery** on the database
  service before production (dashboard toggle; adds volume cost).
- Test a restore into staging once before launch — an untested backup is
  a hope, not a backup.
- Ledger is append-only by design; still back up: users, orders, refunds
  and reconciliation history are the business record.

## Serving the frontend

Frontend is bundled into the backend image at `backend/public/` (a copy
of `frontend/`; keep the two in sync when editing UI files), the
Dockerfile copies it and sets `FRONTEND_DIR=/app/public`. So `/` serves
the login-wall `index.html` and `/v1/*` stays behind API auth. Logo is
`assets/logo.svg` (the chosen emblem embedded as a data URI, so it
ships as text; the PNG original stays in `frontend/assets/`).

## Local test (no Railway needed)

```bash
npm test              # includes Stage 5 fake-executor tests
npm run migrate:dry   # lists 001-015 + checksums, applies nothing
# With a local Postgres:
DATABASE_URL=postgresql://user:pass@localhost:5432/omoodata npm run migrate:apply
DATABASE_URL=... npm start   # /v1/health reports database:"ok"
```

## What remains after staging is up

1. Verify persistence on live staging Postgres (signup -> restart service -> login/balance/order still there); backups + restore test.
2. Phase 0 Gsubz test (₦10k float) → real prices/provider (Stage 6).
3. Gateway Starter account + test webhooks (Stage 6).
4. Human review gate before any live keys; OTP sender; Telegram bot.
5. Domain/handles, CAC/Tax, launch float, closed beta (Stage 7–8).

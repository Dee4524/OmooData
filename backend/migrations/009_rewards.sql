-- Piece 9: rewards — daily check-in coins.
-- Settled/prototype values: unlock after ₦10,000 cumulative DELIVERED
-- purchases (refunded excluded, computed from orders), 10 coins/day,
-- +30 at every 7-day streak milestone, +100 at every 30-day milestone,
-- 10 coins = ₦0.50 (1 coin = 5 kobo), redeem min 1,000 coins = ₦50
-- wallet credit, lots expire 90 days after earning (FIFO consumption),
-- coin-issuance cost capped at ~1% of trailing-30d delivered revenue
-- (award reduced, then paused; check-in/streak still record).
-- Coins themselves live in the ledger (user_coins, COINS currency);
-- these tables are the lot/check-in/redemption records mirroring
-- src/rewards/rewards.ts. Cashback (0.5%/1%, none on Glo) is separate
-- and margin-priced; it does not count against the coin cap by default
-- (settings rewards.cap_include_cashback can flip that).

-- New ledger account kinds: rewards_expense (NGN, debit-normal, carries
-- redemption wallet-credit cost) and coins_issuance (COINS,
-- debit-normal contra-liability for issued-unredeemed coins).
-- 004's CHECKs were inline/unnamed, so drop all CHECKs on the table
-- and re-add them named + expanded.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'ledger_accounts'::regclass AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE ledger_accounts DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE ledger_accounts
  ADD CONSTRAINT ledger_accounts_kind_check CHECK (kind IN (
    'user_wallet','user_coins','user_receivable','platform_float',
    'gateway_clearing','cashback_expense','gateway_fees','provider_cost',
    'platform_revenue','refunds_payable','owner_funding',
    'rewards_expense','coins_issuance')),
  ADD CONSTRAINT ledger_accounts_currency_check CHECK (currency IN ('NGN','COINS')),
  ADD CONSTRAINT ledger_accounts_user_kind_check
    CHECK ((kind IN ('user_wallet','user_coins','user_receivable')) = (user_id IS NOT NULL)),
  ADD CONSTRAINT ledger_accounts_coins_currency_check
    CHECK ((kind IN ('user_coins','coins_issuance')) = (currency = 'COINS'));
INSERT INTO ledger_accounts (id, kind, user_id, currency, allow_negative) VALUES
  ('platform:rewards_expense', 'rewards_expense', NULL, 'NGN',   TRUE),
  ('platform:coins_issuance',  'coins_issuance',  NULL, 'COINS', FALSE)
ON CONFLICT (id) DO NOTHING;
-- ledger_balances view (004) needs no change: both new kinds are
-- debit-normal, which is the view's default branch.

CREATE TABLE coin_lots (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  source          TEXT NOT NULL CHECK (source IN ('checkin','streak_bonus','manual')),
  coins_original  BIGINT NOT NULL CHECK (coins_original > 0),
  coins_remaining BIGINT NOT NULL CHECK (coins_remaining >= 0),
  earned_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,  -- earned_at + 90 days
  checkin_id      UUID,  -- FK added below (checkins created after lots in code order)
  CHECK (coins_remaining <= coins_original),
  CHECK (expires_at > earned_at)
);
-- FIFO redemption + expiry sweep scans.
CREATE INDEX coin_lots_fifo_idx ON coin_lots (user_id, expires_at)
  WHERE coins_remaining > 0;
CREATE INDEX coin_lots_expiry_idx ON coin_lots (expires_at)
  WHERE coins_remaining > 0;

CREATE TABLE checkins (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  checkin_date    DATE NOT NULL,  -- Africa/Lagos (WAT) calendar day
  streak_day      INT NOT NULL CHECK (streak_day >= 1),
  base_coins      INT NOT NULL CHECK (base_coins >= 0),
  bonus_coins     INT NOT NULL CHECK (bonus_coins >= 0),
  coins_awarded   INT NOT NULL CHECK (coins_awarded >= 0),  -- after cap reduce/pause
  cap_status      TEXT NOT NULL CHECK (cap_status IN ('full','reduced','paused')),
  idempotency_key TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Anti-abuse: one check-in per user per WAT day, enforced by the DB.
  UNIQUE (user_id, checkin_date)
);
ALTER TABLE coin_lots
  ADD CONSTRAINT coin_lots_checkin_fk
  FOREIGN KEY (checkin_id) REFERENCES checkins(id);

CREATE TABLE coin_redemptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  coins           BIGINT NOT NULL CHECK (coins >= 1000),  -- redeem minimum
  amount_kobo     BIGINT NOT NULL CHECK (amount_kobo = coins * 5),  -- 1 coin = 5 kobo
  status          TEXT NOT NULL DEFAULT 'intent'
                  CHECK (status IN ('intent','completed')),
  idempotency_key TEXT NOT NULL,
  lot_allocations JSONB NOT NULL DEFAULT '[]',  -- [{lot_id, coins}] FIFO, fixed at intent
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at    TIMESTAMPTZ,
  UNIQUE (user_id, idempotency_key)
);
-- Ledger keys per redemption: coins:redeem:<id>:burn (COINS) and
-- coins:redeem:<id>:wallet_credit (NGN). Intent row first, so a crash
-- between the two posts resumes without double-crediting the wallet.
-- Check-in issuance key: coins:checkin:<checkin_id>.
-- Expiry burn key: coins:lot:<lot_id>:expiry.

INSERT INTO settings (key, value) VALUES
  ('rewards.daily_coins', '10'),
  ('rewards.streak_7_bonus_coins', '30'),
  ('rewards.streak_30_bonus_coins', '100'),
  ('rewards.expiry_days', '90'),
  ('rewards.cap_window_days', '30'),
  ('rewards.cap_include_cashback', 'false'),
  ('checkin.timezone', '"Africa/Lagos"')
ON CONFLICT (key) DO NOTHING;
-- Already seeded in 001: rewards.cap_percent_revenue=1,
-- checkin.unlock_cumulative_kobo=1000000, coins.per_naira=20,
-- coins.redeem_min=1000.

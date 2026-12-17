-- Piece 11: fraud — velocity limits, new-account limits, chargeback
-- holds, review queue. Velocity counts come from the orders table
-- (plus orders.device_id below); these tables persist review cases,
-- holds, chargebacks, one-time bypass allowances and reject
-- cooldowns, mirroring src/fraud/fraud.ts. Every decision is also
-- written to audit_log (001).
--
-- A review/block decision happens BEFORE order creation (checkout
-- hook): no order, no payment, no wallet debit. Approve = one-time
-- bypass allowance; reject = user+recipient cooldown; hold/chargeback
-- = wallet + rewards + new orders frozen until manual release
-- (refunds TO the wallet still land).

ALTER TABLE orders ADD COLUMN IF NOT EXISTS device_id TEXT;
CREATE INDEX IF NOT EXISTS orders_device_idx ON orders (device_id, created_at DESC)
  WHERE device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_recipient_idx ON orders (recipient_phone, created_at DESC);

CREATE TABLE fraud_review_cases (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  recipient_phone TEXT NOT NULL,
  amount_kobo     BIGINT NOT NULL CHECK (amount_kobo > 0),
  plan_id         TEXT,
  payment_method  TEXT,
  device_id       TEXT,
  decision        TEXT NOT NULL CHECK (decision IN ('review','block')),
  reasons         JSONB NOT NULL DEFAULT '[]',  -- [{code,scope,limit,observed,window,hard}]
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected','held')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at      TIMESTAMPTZ,
  decided_by      UUID REFERENCES users(id),
  decision_reason TEXT,
  history         JSONB NOT NULL DEFAULT '[]'  -- append-only [{at,actor,action,detail}]
);
CREATE INDEX fraud_cases_pending_idx ON fraud_review_cases (created_at)
  WHERE status = 'pending';
CREATE INDEX fraud_cases_user_idx ON fraud_review_cases (user_id, created_at DESC);
-- Dedupe: one open case per user+recipient+amount (enforced in service;
-- partial unique index as DB backstop).
CREATE UNIQUE INDEX fraud_cases_open_dedupe_idx
  ON fraud_review_cases (user_id, recipient_phone, amount_kobo)
  WHERE status = 'pending';

CREATE TABLE chargebacks (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id),
  order_id          UUID REFERENCES orders(id),
  payment_reference TEXT,
  amount_kobo       BIGINT NOT NULL CHECK (amount_kobo > 0),
  reason            TEXT NOT NULL DEFAULT 'chargeback',
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  hold_id           UUID,  -- FK added below (holds reference chargebacks too)
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  recorded_by       UUID REFERENCES users(id)
);
CREATE INDEX chargebacks_user_idx ON chargebacks (user_id, created_at DESC);

CREATE TABLE account_holds (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id),
  kind           TEXT NOT NULL CHECK (kind IN ('chargeback','manual','review')),
  reason         TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released')),
  chargeback_id  UUID REFERENCES chargebacks(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by     UUID REFERENCES users(id),
  released_at    TIMESTAMPTZ,
  released_by    UUID REFERENCES users(id),
  release_reason TEXT
);
-- One active freeze per account.
CREATE UNIQUE INDEX account_holds_one_active_idx ON account_holds (user_id)
  WHERE status = 'active';
ALTER TABLE chargebacks
  ADD CONSTRAINT chargebacks_hold_fk
  FOREIGN KEY (hold_id) REFERENCES account_holds(id);

CREATE TABLE fraud_bypass_allowances (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id),
  recipient_phone  TEXT NOT NULL,
  max_amount_kobo  BIGINT NOT NULL CHECK (max_amount_kobo > 0),
  case_id          UUID NOT NULL REFERENCES fraud_review_cases(id),
  expires_at       TIMESTAMPTZ NOT NULL,
  used_at          TIMESTAMPTZ,  -- single use; consumed once the order exists
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX fraud_bypass_lookup_idx
  ON fraud_bypass_allowances (user_id, recipient_phone, expires_at)
  WHERE used_at IS NULL;

CREATE TABLE fraud_reject_cooldowns (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  recipient_phone TEXT NOT NULL,
  case_id         UUID NOT NULL REFERENCES fraud_review_cases(id),
  until_at        TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX fraud_cooldown_lookup_idx
  ON fraud_reject_cooldowns (user_id, recipient_phone, until_at);

INSERT INTO settings (key, value) VALUES
  ('fraud.new_account_hours', '72'),
  ('fraud.account_orders_per_hour', '20'),
  ('fraud.account_orders_per_day', '50'),
  ('fraud.new_account_orders_per_hour', '5'),
  ('fraud.new_account_orders_per_day', '10'),
  ('fraud.recipient_orders_per_day_per_account', '5'),
  ('fraud.recipient_orders_per_day_all_accounts', '10'),
  ('fraud.device_orders_per_day', '30'),
  ('fraud.device_accounts_per_day', '5')
ON CONFLICT (key) DO NOTHING;
-- Full limit set (spend/day, single-order max, hard multiplier, bypass
-- TTL, reject cooldown) lives in DEFAULT_FRAUD_CONFIG in
-- src/fraud/fraud.ts; defaults are starting points for Ahmed to tune.

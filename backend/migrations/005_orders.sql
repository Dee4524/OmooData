-- Piece 5: orders + state machine + tracker events.
-- Price/cost/fee/cashback are server-side snapshots from the catalogue at
-- creation; the client never sends an amount. Idempotency key is unique
-- per user. Legal transitions are enforced in the service
-- (src/orders/orders.ts TRANSITIONS); status CHECK is the DB backstop.

CREATE TABLE orders (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID NOT NULL REFERENCES users(id),
  plan_id               TEXT NOT NULL REFERENCES plans(id),
  network               TEXT NOT NULL REFERENCES networks(code),
  recipient_phone       TEXT NOT NULL CHECK (recipient_phone ~ '^\+234[789][0-9]{9}$'),
  detected_network      TEXT REFERENCES networks(code),
  warning_key           TEXT,  -- ported-number warning; never blocks
  payment_method        TEXT NOT NULL CHECK (payment_method IN ('card','transfer','wallet')),
  price_kobo            BIGINT NOT NULL CHECK (price_kobo > 0),
  provider_cost_kobo    BIGINT NOT NULL CHECK (provider_cost_kobo >= 0),
  gateway_fee_kobo      BIGINT NOT NULL CHECK (gateway_fee_kobo >= 0),
  cashback_kobo         BIGINT NOT NULL CHECK (cashback_kobo >= 0),  -- 0 on Glo
  cashback_rate_percent NUMERIC NOT NULL CHECK (cashback_rate_percent IN (0, 0.5, 1)),
  currency              TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  status                TEXT NOT NULL DEFAULT 'created' CHECK (status IN (
                          'created','awaiting_payment','paid','processing','delivered',
                          'failed','refund_initiated','refunded','needs_review')),
  idempotency_key       TEXT NOT NULL,
  payment_reference     TEXT,
  provider_reference    TEXT,
  provider_attempts     INT NOT NULL DEFAULT 0 CHECK (provider_attempts >= 0),
  failure_reason        TEXT,
  needs_review_reason   TEXT,
  auto_refund_flag      BOOLEAN NOT NULL DEFAULT FALSE,
  ambiguous_since       TIMESTAMPTZ,  -- provider outcome unknown since
  paid_at               TIMESTAMPTZ,
  delivered_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  CHECK (network <> 'GLO' OR cashback_kobo = 0)
);
CREATE INDEX orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX orders_status_idx ON orders (status, created_at);
-- Sweep: ambiguous orders waiting on provider confirmation.
CREATE INDEX orders_ambiguous_idx ON orders (ambiguous_since)
  WHERE ambiguous_since IS NOT NULL AND status IN ('processing','needs_review');

-- Tracker timeline: append-only, one row per transition (and notes).
CREATE TABLE order_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    UUID NOT NULL REFERENCES orders(id),
  from_status TEXT,
  to_status   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  detail      JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events (order_id, created_at);
CREATE TRIGGER order_events_no_update
  BEFORE UPDATE OR DELETE ON order_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

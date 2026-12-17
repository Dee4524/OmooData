-- Piece 6: payments. TEST MODE MOCK only in code; this schema is the
-- production shape for the later gateway integration (review gate before
-- live keys). Reference is ours and unique; amount/currency are verified
-- against this row on webhook/poll before anything is marked paid.

CREATE TABLE payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose          TEXT NOT NULL CHECK (purpose IN ('order','wallet_topup')),
  order_id         UUID REFERENCES orders(id),
  user_id          UUID NOT NULL REFERENCES users(id),
  reference        TEXT NOT NULL UNIQUE,
  amount_kobo      BIGINT NOT NULL CHECK (amount_kobo > 0),
  currency         TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  method           TEXT NOT NULL CHECK (method IN ('card','transfer')),
  gateway_fee_kobo BIGINT NOT NULL CHECK (gateway_fee_kobo >= 0),
  status           TEXT NOT NULL DEFAULT 'initialized'
                   CHECK (status IN ('initialized','paid','failed','rejected')),
  idempotency_key  TEXT NOT NULL UNIQUE,
  effects_applied  BOOLEAN NOT NULL DEFAULT FALSE,  -- ledger/order effects applied once
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at          TIMESTAMPTZ,
  CHECK ((purpose = 'order') = (order_id IS NOT NULL))
);
-- One live payment per order (failed/rejected may be replaced).
CREATE UNIQUE INDEX payments_one_live_per_order
  ON payments (order_id)
  WHERE order_id IS NOT NULL AND status IN ('initialized','paid');
CREATE INDEX payments_user_idx ON payments (user_id, created_at DESC);

-- Every webhook delivery we accept for processing, for audit/replay
-- debugging. Signature is verified before insert; duplicates are
-- recorded but apply no effects.
CREATE TABLE payment_webhook_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id    UUID REFERENCES payments(id),
  reference     TEXT NOT NULL,
  event         TEXT NOT NULL,
  amount_kobo   BIGINT,
  currency      TEXT,
  duplicate     BOOLEAN NOT NULL DEFAULT FALSE,
  raw_body      TEXT NOT NULL,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payment_webhook_events_reference_idx
  ON payment_webhook_events (reference, received_at);

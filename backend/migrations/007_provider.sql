-- Piece 7: provider adapter attempts. MOCK provider in code; Phase 0
-- provider test comes before real wiring (review gate). One row per buy
-- attempt. Rules encoded in the service: retry ONLY a clear failure and
-- only after a status check confirms failure; NEVER retry an ambiguous
-- (timeout) buy; unconfirmable past the refund window (default 15 min)
-- -> needs_review + auto-refund.

CREATE TABLE provider_attempts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           UUID NOT NULL REFERENCES orders(id),
  attempt_number     INT NOT NULL CHECK (attempt_number >= 1),
  client_reference   TEXT NOT NULL UNIQUE,  -- '<order_id>:attempt:<n>', provider idempotency
  provider_reference TEXT,
  outcome            TEXT NOT NULL CHECK (outcome IN ('success','clear_failure','ambiguous')),
  reason             TEXT,
  status_checks      INT NOT NULL DEFAULT 0,
  last_status        TEXT CHECK (last_status IN ('delivered','failed','pending','unknown')),
  last_checked_at    TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_id, attempt_number)
);
CREATE INDEX provider_attempts_order_idx ON provider_attempts (order_id, attempt_number);

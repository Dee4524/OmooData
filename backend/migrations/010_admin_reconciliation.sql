-- Piece 10: admin board / float panel / daily 3-way reconciliation /
-- Telegram alert STUB. Board + float are read models over orders +
-- ledger + provider balance (no tables of their own); the tables here
-- persist reconciliation runs and the alert queue, mirroring
-- src/admin/admin.ts + src/admin/alerts.ts.
--
-- Telegram is a STUB: alerts are queued/logged, never sent. There is
-- no bot token or chat id anywhere; config refuses
-- TELEGRAM_ALERTS_MODE != 'stub'. Real sending is a later review gate.

CREATE TABLE reconciliation_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  date_wat     DATE NOT NULL,  -- Africa/Lagos day reconciled
  status       TEXT NOT NULL CHECK (status IN ('clean','mismatches_found')),
  totals       JSONB NOT NULL,  -- orders/payments/provider/refunds/ledger totals (kobo)
  mismatches   JSONB NOT NULL DEFAULT '[]',  -- typed items, see MismatchType in admin.ts
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   UUID REFERENCES users(id)
);
CREATE INDEX reconciliation_runs_date_idx ON reconciliation_runs (date_wat, created_at DESC);

-- Mismatch item shape (JSONB array elements):
-- {type, severity, order_id, payment_reference, refund_id,
--  expected_kobo, actual_kobo, detail}
-- type IN ('paid_order_without_paid_payment','payment_amount_mismatch',
--   'paid_payment_without_order_effect','paid_topup_without_wallet_credit',
--   'duplicate_paid_payments_for_order',
--   'delivered_without_provider_cost_ledger',
--   'provider_cost_ledger_without_delivery',
--   'delivered_without_cashback_ledger','cashback_ledger_without_delivery',
--   'refunded_order_without_completed_refund',
--   'completed_refund_without_ledger_payout','refund_amount_mismatch',
--   'ledger_unbalanced')

CREATE TABLE alert_queue (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel     TEXT NOT NULL DEFAULT 'telegram' CHECK (channel = 'telegram'),
  kind        TEXT NOT NULL,  -- stuck_orders/low_float/reconciliation_mismatch/fraud_review_pending/fraud_hold/manual_test
  severity    TEXT NOT NULL DEFAULT 'warning'
              CHECK (severity IN ('info','warning','critical')),
  message     TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  delivery    TEXT NOT NULL DEFAULT 'stub_no_send'
              CHECK (delivery IN ('stub_no_send','telegram')),
  dedupe_key  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ,  -- always NULL while delivery = 'stub_no_send'
  CHECK (delivery <> 'stub_no_send' OR sent_at IS NULL)
);
-- One still-queued alert per dedupe key (no spam on repeated evaluation).
CREATE UNIQUE INDEX alert_queue_dedupe_idx ON alert_queue (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status = 'queued';
CREATE INDEX alert_queue_created_idx ON alert_queue (created_at DESC);

INSERT INTO settings (key, value) VALUES
  ('admin.stuck_after_minutes', '5'),
  ('admin.float_low_hours_cover', '24'),
  ('alerts.telegram_mode', '"stub"')
ON CONFLICT (key) DO NOTHING;

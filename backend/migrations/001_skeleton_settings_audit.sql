-- Piece 1: skeleton, settings, audit log.
-- Money rule everywhere: BIGINT kobo (100 kobo = ₦1), never float/decimal.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID
);

INSERT INTO settings (key, value) VALUES
  ('refund.check_minutes', '[2,5,10]'),
  ('refund.initiate_after_minutes', '15'),
  ('refund.initiate_after_minutes_closed_beta', '30'),
  ('support.hours_wat', '"07:00-22:00"'),
  ('rewards.cap_percent_revenue', '1'),
  ('checkin.unlock_cumulative_kobo', '1000000'),
  ('coins.per_naira', '20'),
  ('coins.redeem_min', '1000'),
  ('margin.warn_below_kobo', '1000'),
  ('margin.block_below_kobo', '0')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE audit_log (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID,
  action        TEXT NOT NULL,
  detail        JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_user_id, created_at DESC);
CREATE INDEX audit_log_action_idx ON audit_log (action, created_at DESC);

-- Audit rows are append-only.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'append-only table: %', TG_TABLE_NAME; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

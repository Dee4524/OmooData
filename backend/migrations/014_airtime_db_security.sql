-- Piece 14: airtime catalogue/orders reuse + schema_migrations.
-- Airtime plans reuse plans/plan_prices/orders; kind distinguishes them.
ALTER TABLE plans ADD COLUMN kind TEXT NOT NULL DEFAULT 'data'
  CHECK (kind IN ('data','airtime'));
ALTER TABLE plans ADD COLUMN face_value_kobo BIGINT;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_size_mb_check;
ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_validity_days_check;
ALTER TABLE plans ADD CONSTRAINT plans_shape_check CHECK (
  (kind = 'data' AND size_mb > 0 AND validity_days > 0 AND face_value_kobo IS NULL)
  OR (kind = 'airtime' AND size_mb = 0 AND face_value_kobo > 0)
);
ALTER TABLE orders ADD COLUMN plan_kind TEXT NOT NULL DEFAULT 'data'
  CHECK (plan_kind IN ('data','airtime'));

-- Placeholder airtime: price = face value, provider cost 98% (Phase 0).
INSERT INTO plans (id, network, name, size_mb, validity_days, plan_type, provider_product_code, kind, face_value_kobo) VALUES
  ('mtn-airtime-100','MTN','₦100 airtime',0,0,'DIRECT','PLACEHOLDER-MTN-AIRTIME-100','airtime',10000),
  ('mtn-airtime-200','MTN','₦200 airtime',0,0,'DIRECT','PLACEHOLDER-MTN-AIRTIME-200','airtime',20000),
  ('mtn-airtime-500','MTN','₦500 airtime',0,0,'DIRECT','PLACEHOLDER-MTN-AIRTIME-500','airtime',50000),
  ('mtn-airtime-1000','MTN','₦1000 airtime',0,0,'DIRECT','PLACEHOLDER-MTN-AIRTIME-1000','airtime',100000),
  ('airtel-airtime-100','AIRTEL','₦100 airtime',0,0,'DIRECT','PLACEHOLDER-AIRTEL-AIRTIME-100','airtime',10000),
  ('airtel-airtime-200','AIRTEL','₦200 airtime',0,0,'DIRECT','PLACEHOLDER-AIRTEL-AIRTIME-200','airtime',20000),
  ('airtel-airtime-500','AIRTEL','₦500 airtime',0,0,'DIRECT','PLACEHOLDER-AIRTEL-AIRTIME-500','airtime',50000),
  ('airtel-airtime-1000','AIRTEL','₦1000 airtime',0,0,'DIRECT','PLACEHOLDER-AIRTEL-AIRTIME-1000','airtime',100000),
  ('t2-airtime-100','T2','₦100 airtime',0,0,'DIRECT','PLACEHOLDER-T2-AIRTIME-100','airtime',10000),
  ('t2-airtime-200','T2','₦200 airtime',0,0,'DIRECT','PLACEHOLDER-T2-AIRTIME-200','airtime',20000),
  ('t2-airtime-500','T2','₦500 airtime',0,0,'DIRECT','PLACEHOLDER-T2-AIRTIME-500','airtime',50000),
  ('t2-airtime-1000','T2','₦1000 airtime',0,0,'DIRECT','PLACEHOLDER-T2-AIRTIME-1000','airtime',100000),
  ('glo-airtime-100','GLO','₦100 airtime',0,0,'DIRECT','PLACEHOLDER-GLO-AIRTIME-100','airtime',10000),
  ('glo-airtime-200','GLO','₦200 airtime',0,0,'DIRECT','PLACEHOLDER-GLO-AIRTIME-200','airtime',20000),
  ('glo-airtime-500','GLO','₦500 airtime',0,0,'DIRECT','PLACEHOLDER-GLO-AIRTIME-500','airtime',50000),
  ('glo-airtime-1000','GLO','₦1000 airtime',0,0,'DIRECT','PLACEHOLDER-GLO-AIRTIME-1000','airtime',100000);
INSERT INTO plan_prices (plan_id, price_kobo, provider_cost_kobo, effective_from)
  SELECT id, face_value_kobo, ROUND(face_value_kobo * 0.98), '2026-12-17T00:00:00Z'
  FROM plans WHERE kind = 'airtime';

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY, checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

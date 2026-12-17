-- Piece 3: catalogue, MTN/Airtel/T2/Glo, versioned insert-only prices.
-- Seed prices/costs are PLACEHOLDERS pending Phase 0 provider test.
CREATE TABLE networks (
  code         TEXT PRIMARY KEY CHECK (code IN ('MTN','AIRTEL','T2','GLO')),
  name         TEXT NOT NULL,
  balance_code TEXT NOT NULL
);
INSERT INTO networks VALUES
  ('MTN','MTN','*323*4#'), ('AIRTEL','Airtel','*323#'),
  ('T2','T2','*228#'), ('GLO','Glo','*323#');

CREATE TABLE number_prefixes (
  prefix  TEXT PRIMARY KEY,  -- 0703 etc; detection warns only (ported numbers)
  network TEXT NOT NULL REFERENCES networks(code)
);
INSERT INTO number_prefixes VALUES
  ('0703','MTN'),('0706','MTN'),('0803','MTN'),('0806','MTN'),('0810','MTN'),
  ('0813','MTN'),('0814','MTN'),('0816','MTN'),('0903','MTN'),('0906','MTN'),
  ('0913','MTN'),('0916','MTN'),
  ('0701','AIRTEL'),('0708','AIRTEL'),('0802','AIRTEL'),('0808','AIRTEL'),
  ('0812','AIRTEL'),('0901','AIRTEL'),('0902','AIRTEL'),('0904','AIRTEL'),
  ('0907','AIRTEL'),('0912','AIRTEL'),
  ('0705','GLO'),('0805','GLO'),('0807','GLO'),('0811','GLO'),('0815','GLO'),
  ('0905','GLO'),('0915','GLO'),
  ('0809','T2'),('0817','T2'),('0818','T2'),('0908','T2'),('0909','T2');

CREATE TABLE plans (
  id                    TEXT PRIMARY KEY,
  network               TEXT NOT NULL REFERENCES networks(code),
  name                  TEXT NOT NULL,
  size_mb               INT NOT NULL CHECK (size_mb > 0),
  validity_days         INT NOT NULL CHECK (validity_days > 0),
  plan_type             TEXT NOT NULL CHECK (plan_type IN ('SME','CG','DIRECT')),
  provider_product_code TEXT NOT NULL,
  active                BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Insert-only price versions: current price = latest effective_from <= now().
CREATE TABLE plan_prices (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id            TEXT NOT NULL REFERENCES plans(id),
  price_kobo         BIGINT NOT NULL CHECK (price_kobo >= 0),
  provider_cost_kobo BIGINT NOT NULL CHECK (provider_cost_kobo >= 0),
  effective_from     TIMESTAMPTZ NOT NULL,
  created_by         UUID,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (plan_id, effective_from)
);
CREATE INDEX plan_prices_current_idx ON plan_prices (plan_id, effective_from DESC);
CREATE TRIGGER plan_prices_no_update BEFORE UPDATE OR DELETE ON plan_prices
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

INSERT INTO plans (id, network, name, size_mb, validity_days, plan_type, provider_product_code) VALUES
  ('mtn-1gb-30d','MTN','1GB · 30 days',1024,30,'SME','PLACEHOLDER-MTN-1GB'),
  ('mtn-5gb-30d','MTN','5GB · 30 days',5120,30,'SME','PLACEHOLDER-MTN-5GB'),
  ('airtel-1gb-30d','AIRTEL','1GB · 30 days',1024,30,'CG','PLACEHOLDER-AIRTEL-1GB'),
  ('airtel-10gb-30d','AIRTEL','10GB · 30 days',10240,30,'CG','PLACEHOLDER-AIRTEL-10GB'),
  ('t2-2gb-30d','T2','2GB · 30 days',2048,30,'DIRECT','PLACEHOLDER-T2-2GB'),
  ('glo-1gb-30d','GLO','1GB · 30 days',1024,30,'CG','PLACEHOLDER-GLO-1GB'),
  ('glo-5gb-30d','GLO','5GB · 30 days',5120,30,'CG','PLACEHOLDER-GLO-5GB');

INSERT INTO plan_prices (plan_id, price_kobo, provider_cost_kobo, effective_from) VALUES
  ('mtn-1gb-30d',41500,38000,'2026-12-17T00:00:00Z'),
  ('mtn-5gb-30d',179900,169000,'2026-12-17T00:00:00Z'),
  ('airtel-1gb-30d',39900,36500,'2026-12-17T00:00:00Z'),
  ('airtel-10gb-30d',399000,375000,'2026-12-17T00:00:00Z'),
  ('t2-2gb-30d',100000,92000,'2026-12-17T00:00:00Z'),
  ('glo-1gb-30d',39900,38500,'2026-12-17T00:00:00Z'),
  ('glo-5gb-30d',199500,193000,'2026-12-17T00:00:00Z');

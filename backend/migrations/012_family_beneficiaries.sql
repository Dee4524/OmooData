-- Piece 12: family percentage gifting + saved beneficiaries.
CREATE TABLE beneficiaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  label TEXT NOT NULL,
  phone TEXT NOT NULL,
  network TEXT REFERENCES networks(code),
  detected_network TEXT REFERENCES networks(code),
  network_override BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, phone)
);
CREATE TABLE family_circles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE family_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id UUID NOT NULL REFERENCES family_circles(id) ON DELETE CASCADE,
  name TEXT NOT NULL, phone TEXT NOT NULL,
  network TEXT NOT NULL REFERENCES networks(code),
  detected_network TEXT REFERENCES networks(code),
  percent NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  UNIQUE (circle_id, phone)
);
-- Percents summing to 100 is enforced in the service (cross-row check).
CREATE TABLE family_gifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id UUID NOT NULL REFERENCES family_circles(id),
  owner_user_id UUID NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL CHECK (mode IN ('total_mb','budget_kobo')),
  total_mb INT, budget_kobo BIGINT,
  quote JSONB NOT NULL,
  leftover_credited_kobo BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('completed','partial')),
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_user_id, idempotency_key)
);
CREATE TABLE family_gift_orders (
  gift_id UUID NOT NULL REFERENCES family_gifts(id),
  order_id UUID NOT NULL REFERENCES orders(id),
  PRIMARY KEY (gift_id, order_id)
);
CREATE TABLE family_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id UUID NOT NULL REFERENCES family_circles(id),
  owner_user_id UUID NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL CHECK (mode IN ('total_mb','budget_kobo')),
  total_mb INT, budget_kobo BIGINT,
  cadence TEXT NOT NULL CHECK (cadence IN ('weekly','monthly')),
  next_run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  last_run_at TIMESTAMPTZ, last_gift_id UUID REFERENCES family_gifts(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

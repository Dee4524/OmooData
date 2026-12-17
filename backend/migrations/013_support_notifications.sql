-- Piece 13: support tickets + notifications outbox (stub sender).
CREATE TABLE support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  subject TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'other',
  order_id UUID REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','pending_user','pending_support','resolved','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE support_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_user_id UUID NOT NULL, author_role TEXT NOT NULL,
  body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('sms','email','whatsapp','telegram','in_app')),
  kind TEXT NOT NULL, message_key TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued_stub',
  dedupe_key TEXT NOT NULL UNIQUE,
  sent_at TIMESTAMPTZ, -- stays NULL until a real sender exists (review gate)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notification_outbox_user_idx ON notification_outbox (user_id, created_at DESC);

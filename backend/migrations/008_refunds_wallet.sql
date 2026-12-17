-- Piece 8: refunds + wallet. Exactly ONE refund per order (UNIQUE
-- order_id). Intent-first: this row is inserted before any ledger or
-- gateway effect, with deterministic ledger idempotency keys
-- (refund:<order_id>:liability / :payout), so a crash at any step can
-- resume without ever paying twice. Destination is always the source:
-- wallet -> wallet, card/transfer -> back through the gateway.
-- Wallet itself is a ledger account (004); there is no wallet balance
-- column anywhere. Cashback postings are ledger transactions with
-- idempotency key cashback:<order_id> (reversal: cashback:<order_id>:reversal),
-- posted only after delivery, 0 on Glo.

CREATE TABLE refunds (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                 UUID NOT NULL UNIQUE REFERENCES orders(id),
  user_id                  UUID NOT NULL REFERENCES users(id),
  amount_kobo              BIGINT NOT NULL CHECK (amount_kobo > 0),  -- full order price
  destination              TEXT NOT NULL
                           CHECK (destination IN ('wallet','source_card','source_transfer')),
  status                   TEXT NOT NULL DEFAULT 'intent'
                           CHECK (status IN ('intent','initiated','completed','needs_review')),
  reason                   TEXT NOT NULL,
  gateway_refund_reference TEXT,  -- 'refund_<order_id>', idempotent at gateway
  cashback_reversed_kobo   BIGINT NOT NULL DEFAULT 0 CHECK (cashback_reversed_kobo >= 0),
  attempts                 INT NOT NULL DEFAULT 0,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at             TIMESTAMPTZ
);
CREATE INDEX refunds_status_idx ON refunds (status, created_at)
  WHERE status <> 'completed';  -- resumePending scan

-- Wallet/coins account provisioning is lazy (first use), one per user/kind;
-- enforced by ledger_accounts_user_kind_unique in 004. This view is the
-- customer-facing balance read.
CREATE VIEW wallet_balances AS
SELECT user_id,
       MAX(balance_minor) FILTER (WHERE kind = 'user_wallet') AS wallet_balance_kobo,
       MAX(balance_minor) FILTER (WHERE kind = 'user_coins')  AS coins_balance
FROM ledger_balances
WHERE user_id IS NOT NULL
GROUP BY user_id;

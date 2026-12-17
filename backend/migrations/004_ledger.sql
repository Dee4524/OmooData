-- Piece 4: ledger core. Double-entry, append-only. Balances are DERIVED
-- from ledger_entries, never stored. Money is BIGINT kobo (NGN) or whole
-- coins (COINS); amounts are always positive, direction carries the sign.
-- Posting in production: one DB transaction, SELECT ... FOR UPDATE on the
-- touched ledger_accounts rows, check protected balances, insert. That is
-- what makes concurrent wallet spends unable to overspend.

CREATE TABLE ledger_accounts (
  id             TEXT PRIMARY KEY,  -- platform:float, user:<uuid>:wallet, ...
  kind           TEXT NOT NULL CHECK (kind IN (
                   'user_wallet','user_coins','user_receivable','platform_float',
                   'gateway_clearing','cashback_expense','gateway_fees',
                   'provider_cost','platform_revenue','refunds_payable','owner_funding')),
  user_id        UUID REFERENCES users(id),
  currency       TEXT NOT NULL CHECK (currency IN ('NGN','COINS')),
  allow_negative BOOLEAN NOT NULL,  -- FALSE for user_wallet/user_coins/refunds_payable/gateway_clearing
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind IN ('user_wallet','user_coins','user_receivable')) = (user_id IS NOT NULL)),
  CHECK (kind <> 'user_coins' OR currency = 'COINS'),
  CHECK (kind = 'user_coins' OR currency = 'NGN')
);
CREATE UNIQUE INDEX ledger_accounts_user_kind_unique
  ON ledger_accounts (user_id, kind) WHERE user_id IS NOT NULL;

INSERT INTO ledger_accounts (id, kind, user_id, currency, allow_negative) VALUES
  ('platform:float',           'platform_float',   NULL, 'NGN', TRUE),
  ('platform:gateway_clearing','gateway_clearing', NULL, 'NGN', FALSE),
  ('platform:cashback_expense','cashback_expense', NULL, 'NGN', TRUE),
  ('platform:gateway_fees',    'gateway_fees',     NULL, 'NGN', TRUE),
  ('platform:provider_cost',   'provider_cost',    NULL, 'NGN', TRUE),
  ('platform:revenue',         'platform_revenue', NULL, 'NGN', TRUE),
  ('platform:refunds_payable', 'refunds_payable',  NULL, 'NGN', FALSE),
  ('platform:owner_funding',   'owner_funding',    NULL, 'NGN', TRUE);

CREATE TABLE ledger_transactions (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key          TEXT NOT NULL UNIQUE,
  reference_type           TEXT NOT NULL,  -- order/payment/refund/wallet_topup/cashback/...
  reference_id             TEXT NOT NULL,
  memo                     TEXT NOT NULL DEFAULT '',
  currency                 TEXT NOT NULL CHECK (currency IN ('NGN','COINS')),
  reverses_transaction_id  UUID REFERENCES ledger_transactions(id),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- A transaction can be reversed at most once.
CREATE UNIQUE INDEX ledger_tx_single_reversal
  ON ledger_transactions (reverses_transaction_id)
  WHERE reverses_transaction_id IS NOT NULL;
CREATE INDEX ledger_tx_reference_idx ON ledger_transactions (reference_type, reference_id);

CREATE TABLE ledger_entries (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
  account_id     TEXT NOT NULL REFERENCES ledger_accounts(id),
  direction      TEXT NOT NULL CHECK (direction IN ('debit','credit')),
  amount_minor   BIGINT NOT NULL CHECK (amount_minor > 0),  -- kobo or coins
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_account_idx ON ledger_entries (account_id, created_at);
CREATE INDEX ledger_entries_tx_idx ON ledger_entries (transaction_id);

-- Append-only: corrections are reversal transactions, never edits.
CREATE TRIGGER ledger_transactions_no_update
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_entries_no_update
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Deferred balance check: at commit, every transaction's debits = credits
-- and it has at least two lines.
CREATE OR REPLACE FUNCTION check_ledger_transaction_balanced() RETURNS trigger AS $$
DECLARE
  debits BIGINT; credits BIGINT; lines INT;
BEGIN
  SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction='debit'),0),
         COALESCE(SUM(amount_minor) FILTER (WHERE direction='credit'),0),
         COUNT(*)
    INTO debits, credits, lines
    FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF lines < 2 OR debits <> credits THEN
    RAISE EXCEPTION 'unbalanced ledger transaction %', NEW.transaction_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_ledger_transaction_balanced();

-- Derived balances (normal direction per kind).
CREATE VIEW ledger_balances AS
SELECT a.id AS account_id, a.kind, a.user_id, a.currency,
       COALESCE(SUM(CASE
         WHEN (a.kind IN ('user_wallet','user_coins','platform_revenue',
                          'refunds_payable','owner_funding'))
              = (e.direction = 'credit')
         THEN e.amount_minor ELSE -e.amount_minor END), 0) AS balance_minor
FROM ledger_accounts a
LEFT JOIN ledger_entries e ON e.account_id = a.id
GROUP BY a.id, a.kind, a.user_id, a.currency;

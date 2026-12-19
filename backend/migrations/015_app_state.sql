-- Stage 5 swap: repository-backed application state.
-- Services keep their synchronous in-memory domain logic (ledger locks,
-- checkout serialization, fraud/rewards queues) as a write-through cache;
-- every mutating HTTP request persists a full versioned snapshot here
-- BEFORE the response is sent, and boot hydrates from it. Normalized
-- tables (001-014) + PostgresRepositories remain the query/reporting
-- layer and the target for a later per-entity async refactor before
-- live money (see docs/BETA-READINESS.md). One row per app instance key.
CREATE TABLE IF NOT EXISTS app_state (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  version    BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

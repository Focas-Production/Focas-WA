-- ============================================================
-- 070_api_idempotency.sql
--
-- Remembers public API requests sent with an `Idempotency-Key` header, so
-- an integration that retries doesn't send a message twice
-- (src/lib/api/v1/idempotency.ts). Rows are dropped after 24 hours.
-- Requests without the header never touch this table.
-- Idempotent — safe to run multiple times.
-- ============================================================
CREATE TABLE IF NOT EXISTS api_idempotency_keys (
  api_key_id    uuid NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  key           text NOT NULL,
  request_hash  text NOT NULL,   -- SHA-256 of method, path and body
  status        integer,         -- NULL while the first request is running
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, key)
);

CREATE INDEX IF NOT EXISTS api_idempotency_keys_created_idx
  ON api_idempotency_keys (api_key_id, created_at);

-- No policies: only the API itself (service role) reads or writes it.
ALTER TABLE api_idempotency_keys ENABLE ROW LEVEL SECURITY;

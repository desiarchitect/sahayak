-- Optional local profile (not required for npm test).
-- Aligns with multi-tenant-rag lesson. App role must not be superuser.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS sahayak_chunk (
  chunk_id   text PRIMARY KEY,
  tenant_id  text NOT NULL,
  body       text NOT NULL,
  embedding  vector(384),
  source_uri text
);

CREATE INDEX IF NOT EXISTS sahayak_chunk_tenant_idx ON sahayak_chunk (tenant_id);

-- Always filter: WHERE tenant_id = $tenant_from_auth
-- Prefer RLS with set_config('app.tenant_id', ...) for belt and braces.

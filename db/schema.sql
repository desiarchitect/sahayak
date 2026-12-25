-- Shared schema for milestone 10. The setup script runs this as the owner,
-- then your rules (db/starter-rules.sql) or the reference ones.
CREATE EXTENSION IF NOT EXISTS vector;

DROP TABLE IF EXISTS sahayak_chunk;

-- The app signs in as this role. It owns nothing and cannot bypass RLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sahayak_app') THEN
    CREATE ROLE sahayak_app LOGIN PASSWORD 'local_app_only'
      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

CREATE TABLE sahayak_chunk (
  chunk_id    text PRIMARY KEY,
  tenant_id   text NOT NULL,
  body        text NOT NULL,
  source_uri  text NOT NULL,
  -- Body plus the words of the file name, so "tatkal" finds policy/tatkal.md.
  search_text text NOT NULL,
  search_ts   tsvector GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
  embedding   vector(256) NOT NULL
);

CREATE INDEX sahayak_chunk_tenant_idx ON sahayak_chunk (tenant_id);
CREATE INDEX sahayak_chunk_search_idx ON sahayak_chunk USING gin (search_ts);
-- No HNSW index on purpose. With 42 rows an exact scan is faster and never misses.
-- At real size add one, turn on iterative scans, and measure recall per tenant:
--   CREATE INDEX ON sahayak_chunk USING hnsw (embedding vector_cosine_ops);

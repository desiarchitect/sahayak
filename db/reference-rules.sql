-- Milestone 10 (reference): the database refuses other tenants' rows by itself.
ALTER TABLE sahayak_chunk ENABLE ROW LEVEL SECURITY;
-- FORCE covers the table owner as well. Superusers still bypass it, always.
ALTER TABLE sahayak_chunk FORCE ROW LEVEL SECURITY;

-- With no tenant set, current_setting(..., true) is NULL or '', and no row matches.
CREATE POLICY sahayak_chunk_tenant ON sahayak_chunk
  FOR SELECT TO sahayak_app
  USING (tenant_id = current_setting('app.tenant_id', true));

-- Read only. Loading documents is a separate job with its own role.
GRANT SELECT ON sahayak_chunk TO sahayak_app;

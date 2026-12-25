-- Milestone 10: make the database refuse other tenants' rows by itself.
-- TODO:
-- 1. Turn on row-level security for sahayak_chunk, and force it.
-- 2. Add a SELECT policy for sahayak_app that compares tenant_id with
--    current_setting('app.tenant_id', true). No tenant set must mean no rows.
-- 3. Give sahayak_app read access and nothing more.

-- BUG: the app can read and write every tenant.
GRANT ALL ON sahayak_chunk TO sahayak_app;

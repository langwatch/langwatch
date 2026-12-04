-- IRREVERSIBLE: adds a nullable column and its index; migrations never drop one, a drop is an operator step.
-- The SHA-256 digest of a live legacy project key, the column the door looks the key up by.
-- The background step project:hash-legacy-api-keys fills existing rows.
-- Spec: modules/project/specs/legacy-key-hash-lookup.feature
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "apiKeyHash" TEXT;

-- ops pre-build: ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "apiKeyHash" TEXT;
-- then: CREATE INDEX CONCURRENTLY IF NOT EXISTS "Project_apiKeyHash_idx" ON "Project" ("apiKeyHash");
-- A failed CONCURRENTLY build leaves an invalid index: check pg_index.indisvalid and DROP INDEX CONCURRENTLY before retrying.
CREATE INDEX IF NOT EXISTS "Project_apiKeyHash_idx" ON "Project"("apiKeyHash");

-- Expand only: a nullable column the previous release never names, and the index a company series
-- check reads it through (ADR-223 decision 8). Organization module. A failed CONCURRENTLY build
-- leaves an INVALID index that IF NOT EXISTS skips: check pg_index.indisvalid, DROP INDEX
-- CONCURRENTLY it and run the pre-build again.
ALTER TABLE "SignUpAttempt" ADD COLUMN IF NOT EXISTS "companySeriesKey" TEXT;
-- ops pre-build: CREATE INDEX CONCURRENTLY IF NOT EXISTS "SignUpAttempt_companySeriesKey_createdAt_idx" ON "SignUpAttempt" ("companySeriesKey", "createdAt");
CREATE INDEX IF NOT EXISTS "SignUpAttempt_companySeriesKey_createdAt_idx" ON "SignUpAttempt"("companySeriesKey", "createdAt");

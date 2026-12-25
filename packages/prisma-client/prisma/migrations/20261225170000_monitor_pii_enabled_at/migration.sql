-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- When paid PII detection was last switched on, so the upgrade's move switches it off only once.
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "piiEnabledAt" TIMESTAMP(3);

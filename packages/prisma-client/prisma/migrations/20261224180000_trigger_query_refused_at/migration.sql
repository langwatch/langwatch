-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- When the privacy settings first refused the automation's query, until it is read again.
ALTER TABLE "Trigger" ADD COLUMN IF NOT EXISTS "queryRefusedAt" TIMESTAMPTZ(3);

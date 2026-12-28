-- IRREVERSIBLE: schema-only and additive. An app rollback keeps it: the previous release never
-- names it, so it serves on unchanged. Dropping it is an operator step, never a migration.
-- The run of the group task that switched an organization, so a check finds all of them.
ALTER TABLE "ClickHouseServerMove" ADD COLUMN IF NOT EXISTS "switchedInRun" TEXT;

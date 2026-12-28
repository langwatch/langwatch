-- IRREVERSIBLE: schema-only and additive. An app rollback keeps it: the previous release never
-- names it, so it serves on unchanged. Dropping it is an operator step, never a migration.
-- When the tables of a placement were last checked against the shared server's.
ALTER TABLE "ClickHouseServerMove" ADD COLUMN IF NOT EXISTS "preparedAt" TIMESTAMP(3);

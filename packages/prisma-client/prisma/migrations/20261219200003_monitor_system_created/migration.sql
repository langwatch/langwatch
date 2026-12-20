-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- Whether the system created the online evaluation, not a member; its results are not billed.
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "systemCreated" BOOLEAN NOT NULL DEFAULT false;

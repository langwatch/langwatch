-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- Who last saved the automation (ADR-272); older rows hold NULL and are read from the audit log.
ALTER TABLE "Trigger" ADD COLUMN IF NOT EXISTS "savedById" TEXT;

-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- Whether a query match still answers to the stored preconditions (ADR-271): set by the move and
-- by a write that names the preconditions; older rows keep a match deciding alone (ADR-239).
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "preconditionsAfterQuery" BOOLEAN NOT NULL DEFAULT false;

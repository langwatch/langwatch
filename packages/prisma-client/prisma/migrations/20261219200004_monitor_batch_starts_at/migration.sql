-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- Where a batch-level evaluation's first window starts; until a window ran, the clock catches up from it.
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "batchStartsAt" TIMESTAMP(3);

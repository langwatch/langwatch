-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- When a monitor moved to the evaluator it runs now, so a backtest leaves out the one before it.
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "evaluatorSince" TIMESTAMP(3);

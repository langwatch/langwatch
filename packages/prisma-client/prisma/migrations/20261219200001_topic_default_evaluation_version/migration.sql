-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- The version every write to a move row compares and bumps, so two passes never both land.
ALTER TABLE "TopicDefaultEvaluation" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;

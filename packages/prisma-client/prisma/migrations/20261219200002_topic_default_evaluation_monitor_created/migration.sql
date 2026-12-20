-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- Whether the online evaluation the row reserved was created; false while only its id is claimed.
ALTER TABLE "TopicDefaultEvaluation" ADD COLUMN IF NOT EXISTS "monitorCreated" BOOLEAN NOT NULL DEFAULT false;

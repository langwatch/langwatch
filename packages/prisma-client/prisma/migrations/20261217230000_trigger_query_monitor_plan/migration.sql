-- IRREVERSIBLE: adds three nullable columns and an index; a rollback leaves them in place for
-- the previous image, which never reads them. Dropping one is an operator step confirmed in Ops.
-- A trigger written as one LangWatchQL statement (release_online_evaluations_editor): the
-- statement, the match plan derived from it on every write, and the online evaluation a
-- follow-up action reads. All nullable, so a release still serving never names them.
ALTER TABLE "Trigger"
  ADD COLUMN IF NOT EXISTS "query" TEXT,
  ADD COLUMN IF NOT EXISTS "matchPlan" JSONB,
  ADD COLUMN IF NOT EXISTS "monitorId" TEXT;

-- Lists an evaluation's follow-up actions. Trigger is small, so the plain build is short; an
-- install with real traffic can build it ahead, outside Prisma's transaction:
-- ops pre-build: CREATE INDEX CONCURRENTLY IF NOT EXISTS "Trigger_projectId_monitorId_idx" ON "Trigger" ("projectId", "monitorId");
-- A failed concurrent build leaves an invalid index under this name that IF NOT EXISTS skips:
-- check pg_index.indisvalid and DROP INDEX CONCURRENTLY before retrying.
CREATE INDEX IF NOT EXISTS "Trigger_projectId_monitorId_idx" ON "Trigger" ("projectId", "monitorId");

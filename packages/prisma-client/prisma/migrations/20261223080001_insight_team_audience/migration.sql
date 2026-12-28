-- A team insight and the turn that filed it (modules/insight, ADR-006 decisions 11 and 15).
-- Expand step only: "audience" has a constant default, so an image that does not know it keeps
-- writing personal rows, and every row folded before this migration reads as "person". The two
-- source columns are nullable: a null reads as no turn source. One ALTER for the table, with no
-- rewrite: a constant default only changes the catalogue.
ALTER TABLE "InsightProjection"
  ADD COLUMN IF NOT EXISTS "audience" TEXT NOT NULL DEFAULT 'person',
  ADD COLUMN IF NOT EXISTS "turnSource" JSONB,
  ADD COLUMN IF NOT EXISTS "turnSourceKey" TEXT;

-- Backs the team feed read (PrismaInsightRepository.findTeamForReader):
-- WHERE "projectId" = $1 AND "audience" = 'team' ORDER BY "filedAt" DESC LIMIT n.
--
-- ops pre-build: a deployment with insights already filed builds both indexes ahead of the
-- release, outside Prisma's transaction, where CONCURRENTLY can run. The indexes name columns
-- this migration adds, so add those first, then build one index at a time:
--   SET lock_timeout = '5s';
--   ALTER TABLE "InsightProjection"
--     ADD COLUMN IF NOT EXISTS "audience" TEXT NOT NULL DEFAULT 'person',
--     ADD COLUMN IF NOT EXISTS "turnSource" JSONB,
--     ADD COLUMN IF NOT EXISTS "turnSourceKey" TEXT;
--   RESET lock_timeout;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "InsightProjection_projectId_audience_filedAt_idx"
--     ON "InsightProjection" ("projectId", "audience", "filedAt");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "InsightProjection_projectId_turnSourceKey_idx"
--     ON "InsightProjection" ("projectId", "turnSourceKey");
-- An ALTER that waits blocks every later read and write, hence its timeout: retry it if it stops.
-- The index builds need the timeout off, as they wait for older transactions. After all that,
-- this migration's statements are the no-ops that record the same intent. A build
-- that fails leaves an invalid index under its name, which IF NOT EXISTS then skips: check
--   SELECT indisvalid FROM pg_index WHERE indexrelid =
--     '"InsightProjection_projectId_audience_filedAt_idx"'::regclass;
-- (and the same for the second name) and DROP INDEX CONCURRENTLY before retrying.
CREATE INDEX IF NOT EXISTS "InsightProjection_projectId_audience_filedAt_idx"
  ON "InsightProjection" ("projectId", "audience", "filedAt");

-- Backs the lookup by turn source (PrismaInsightRepository.findTeamBySource):
-- WHERE "projectId" = $1 AND "turnSourceKey" = $2 AND "audience" = 'team'.
CREATE INDEX IF NOT EXISTS "InsightProjection_projectId_turnSourceKey_idx"
  ON "InsightProjection" ("projectId", "turnSourceKey");

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the columns: the table is a read model, rebuilt by
-- replaying the event log.

-- An insight card's actions and draft, a reader's postponement and the conversation a daily
-- run's schedule posts a card's clicks into (modules/insight). Expand step only: every column is
-- nullable, so an image that does not know them keeps reading and writing the tables. A null
-- reads as no actions, no draft, not postponed and no conversation, which is every row folded
-- before this migration. One statement per table, with no rewrite: only the catalogue changes.
ALTER TABLE "InsightProjection"
  ADD COLUMN IF NOT EXISTS "actions" JSONB,
  ADD COLUMN IF NOT EXISTS "draft" JSONB;

ALTER TABLE "InsightReaderProjection"
  ADD COLUMN IF NOT EXISTS "postponedUntil" DOUBLE PRECISION;

ALTER TABLE "InsightDailyScheduleProjection"
  ADD COLUMN IF NOT EXISTS "conversationId" TEXT;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the columns: the tables are read models, rebuilt by
-- replaying the event log.

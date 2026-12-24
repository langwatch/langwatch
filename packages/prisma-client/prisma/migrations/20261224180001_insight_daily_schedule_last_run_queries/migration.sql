-- How a daily run's queries ended (modules/insight): tried, failed and unconfirmed. Expand step
-- only: the column is nullable, so an image that does not know it keeps reading and writing the
-- table. A null reads as a run that did not count its queries, which is every row folded before
-- this migration. One statement, with no rewrite: only the catalogue changes.
ALTER TABLE "InsightDailyScheduleProjection"
  ADD COLUMN IF NOT EXISTS "lastRunQueries" JSONB;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the column: the table is a read model, rebuilt by
-- replaying the event log.

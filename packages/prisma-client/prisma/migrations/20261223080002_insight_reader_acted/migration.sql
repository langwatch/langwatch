-- Each member's press or comment on a card, and when they postponed it (modules/insight,
-- ADR-006 decision 14). Expand step only: every column is nullable, so an image that does not
-- know them keeps reading and writing the table. A null reads as never acted and not postponed,
-- which is every row folded before this migration. One ALTER for the table, with no rewrite:
-- only the catalogue changes.
ALTER TABLE "InsightReaderProjection"
  ADD COLUMN IF NOT EXISTS "postponedAt" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "actedAt" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "actionKind" TEXT,
  ADD COLUMN IF NOT EXISTS "actionId" TEXT;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the columns: the table is a read model, rebuilt by
-- replaying the event log.

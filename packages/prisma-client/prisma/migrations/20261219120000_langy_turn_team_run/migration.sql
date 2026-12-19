-- A team Langy turn's caller key and source (ADR-232 decision 15, modules/langy), folded off its
-- accepted event so its settle and a tool handler of the turn can read them. Expand step only: the
-- column is nullable, so an image that does not know it keeps reading and writing the table, and
-- every turn folded before this migration, or by such an image, reads as no team run.
-- One statement on the table, with no rewrite: adding a nullable column touches only the catalogue.
ALTER TABLE "LangyConversationTurnProjection"
  ADD COLUMN IF NOT EXISTS "teamRun" JSONB;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the column: the table is a read model, rebuilt by
-- replaying the event log.

-- A Langy turn's priced model calls, summed (ADR-232 decision 20, modules/langy), folded off its
-- turn_cost_recorded events so the turn's cost reads in one row. Expand step only: the column is
-- nullable, so an image that does not know it keeps reading and writing the table, and every turn
-- folded before this migration, or by such an image, reads as no cost recorded.
-- One statement on the table, with no rewrite: adding a nullable column touches only the catalogue.
ALTER TABLE "LangyConversationTurnProjection"
  ADD COLUMN IF NOT EXISTS "cost" JSONB;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the column: the table is a read model, rebuilt by
-- replaying the event log.

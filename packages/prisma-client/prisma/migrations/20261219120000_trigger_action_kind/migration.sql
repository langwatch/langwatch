-- The action of a trigger that the TriggerAction enum does not hold, such as ASK_LANGY (ADR-264).
-- Expand step only: the column is nullable, so an image that does not know it keeps reading and
-- writing the table, and a null reads as the row's `action`.
-- One statement on the table, with no rewrite: adding a nullable column touches only the catalogue.
ALTER TABLE "Trigger" ADD COLUMN IF NOT EXISTS "actionKind" TEXT;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. The column is
-- inert on a build that never writes it.

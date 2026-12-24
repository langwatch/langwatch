-- The scope a Langy conversation belongs to and whether it is a team or a private conversation
-- (ADR-232, modules/langy). Expand step only: both columns are nullable, so an image that does
-- not know them keeps reading and writing the table. A null scope is decided by the project and a
-- null visibility reads as private, which is every conversation folded before this migration.
-- One statement on the table, with no rewrite: adding a nullable column touches only the catalogue.
ALTER TABLE "LangyConversationProjection"
  ADD COLUMN IF NOT EXISTS "scopeType" TEXT,
  ADD COLUMN IF NOT EXISTS "visibility" TEXT;

-- IRREVERSIBLE: Prisma migration files carry no executable down step by convention. Manual
-- rollback is safe once no image reads the columns: the table is a read model, rebuilt by
-- replaying the event log.

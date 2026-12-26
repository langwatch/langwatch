-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step, never a migration.
-- Who sent each Langy message, so a team conversation names its authors (ADR-232). Nullable: an
-- answer, an import and rows from before it carry none; the read names the owner for those.
ALTER TABLE "LangyMessageProjection" ADD COLUMN IF NOT EXISTS "userId" TEXT;

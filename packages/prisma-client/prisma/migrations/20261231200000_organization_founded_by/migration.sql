-- IRREVERSIBLE: this migration only adds one nullable column, the person who created the
-- organization (ADR-223 v27). Dropping it is an operator step confirmed in Ops.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "foundedByUserId" TEXT;

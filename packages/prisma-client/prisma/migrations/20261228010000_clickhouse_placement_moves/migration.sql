-- IRREVERSIBLE: schema-only and additive. An app rollback keeps both: the previous release never
-- names them, so it serves on unchanged. Dropping them is an operator step, never a migration.
-- The organizations a group moves with, and those that stay on the server they are on.
ALTER TABLE "ClickHouseServerMove" ADD COLUMN IF NOT EXISTS "members" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "ClickHousePlacementHold" (
    "organizationId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClickHousePlacementHold_pkey" PRIMARY KEY ("organizationId")
);

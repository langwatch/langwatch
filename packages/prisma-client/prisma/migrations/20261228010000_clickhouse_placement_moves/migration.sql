-- IRREVERSIBLE: schema-only and additive. An app rollback keeps both: the previous release never
-- names them, so it serves on unchanged. Dropping them is an operator step, never a migration.
-- The organizations a group moves with, those that may move, and those that stay where they are.
ALTER TABLE "ClickHouseServerMove" ADD COLUMN IF NOT EXISTS "members" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "ClickHousePlacementDecision" (
    "organizationId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClickHousePlacementDecision_pkey" PRIMARY KEY ("organizationId", "decision"),
    CONSTRAINT "ClickHousePlacementDecision_decision_check" CHECK ("decision" IN ('approved', 'held'))
);

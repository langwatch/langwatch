-- IRREVERSIBLE: schema-only and additive. An app rollback keeps both tables: the previous release
-- never names them, so it serves on unchanged. Dropping them is an operator step, never a migration.
-- An organization's move between ClickHouse servers, and what each serving process follows of it.
CREATE TABLE IF NOT EXISTS "ClickHouseServerMove" (
    "organizationId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "phase" TEXT NOT NULL,
    "heldSince" TIMESTAMP(3),
    "heldUntil" TIMESTAMP(3),
    "writeDatabase" TEXT,
    "writeRole" TEXT,
    "returnRole" TEXT,
    "direction" TEXT,
    "note" TEXT,
    "copiedSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClickHouseServerMove_pkey" PRIMARY KEY ("organizationId")
);

CREATE TABLE IF NOT EXISTS "ClickHouseServerMoveReport" (
    "organizationId" TEXT NOT NULL,
    "processId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "earlierWrites" INTEGER NOT NULL,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClickHouseServerMoveReport_pkey" PRIMARY KEY ("organizationId", "processId")
);

-- IRREVERSIBLE: creates "PiiRedactionDailyUsage". A rollback leaves it in place: the previous
-- release never reads it. Dropping it is an operator step confirmed in Ops. Data-privacy module.
CREATE TABLE IF NOT EXISTS "PiiRedactionDailyUsage" (
    "day" DATE NOT NULL,
    "organizationId" TEXT NOT NULL,
    "use" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "batches" INTEGER NOT NULL DEFAULT 0,
    "texts" BIGINT NOT NULL DEFAULT 0,
    "characters" BIGINT NOT NULL DEFAULT 0,
    "calls" BIGINT NOT NULL DEFAULT 0,
    "heldTexts" BIGINT NOT NULL DEFAULT 0,
    "heldCalls" BIGINT NOT NULL DEFAULT 0,
    "oversizedBatches" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PiiRedactionDailyUsage_pkey" PRIMARY KEY ("day","organizationId","use","outcome")
);

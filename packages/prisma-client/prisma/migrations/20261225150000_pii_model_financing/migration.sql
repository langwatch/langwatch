-- IRREVERSIBLE: creates "PiiModelFinancing" and adds two defaulted columns to
-- "PiiRedactionDailyUsage". A rollback leaves both in place: the previous release never reads
-- them. Dropping them is an operator step confirmed in Ops. Data-privacy module.
CREATE TABLE IF NOT EXISTS "PiiModelFinancing" (
    "organizationId" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedByUserId" TEXT,
    "keptFree" BOOLEAN NOT NULL DEFAULT false,
    "capNoticedMonth" DATE,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PiiModelFinancing_pkey" PRIMARY KEY ("organizationId")
);

ALTER TABLE "PiiRedactionDailyUsage"
    ADD COLUMN IF NOT EXISTS "freeCharacters" BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "freeCostNanoUsd" BIGINT NOT NULL DEFAULT 0;

-- IRREVERSIBLE: creates "PiiRedactionDailyOutcome". A rollback leaves it in place: the previous
-- release never reads it. Dropping it is an operator step confirmed in Ops. Data-privacy module.
CREATE TABLE IF NOT EXISTS "PiiRedactionDailyOutcome" (
    "day" DATE NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "batches" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PiiRedactionDailyOutcome_pkey" PRIMARY KEY ("day","organizationId","outcome")
);

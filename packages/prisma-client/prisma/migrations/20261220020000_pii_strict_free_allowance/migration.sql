-- IRREVERSIBLE: creates "PiiRedactionUsageBilling" and "PiiRedactionSpendTotal". A rollback leaves
-- them in place: the previous release never reads them. Dropping them is an operator step
-- confirmed in Ops. Data-privacy module (modules/data-privacy/adrs/002-strict-free-allowance.md).
CREATE TABLE IF NOT EXISTS "PiiRedactionUsageBilling" (
    "organizationId" TEXT NOT NULL,
    "usageBilled" BOOLEAN NOT NULL,
    "paidPlan" BOOLEAN NOT NULL DEFAULT false,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "fromCatchUp" BOOLEAN NOT NULL,

    CONSTRAINT "PiiRedactionUsageBilling_pkey" PRIMARY KEY ("organizationId")
);

CREATE TABLE IF NOT EXISTS "PiiRedactionSpendTotal" (
    "organizationId" TEXT NOT NULL,
    "spentNanoUsd" BIGINT NOT NULL,
    "recentRequestIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" DOUBLE PRECISION NOT NULL,
    "updatedAt" DOUBLE PRECISION NOT NULL,
    "occurredAt" DOUBLE PRECISION NOT NULL,
    "acceptedAt" DOUBLE PRECISION NOT NULL,
    "lastEventId" TEXT NOT NULL,
    "projectionVersion" TEXT NOT NULL,

    CONSTRAINT "PiiRedactionSpendTotal_pkey" PRIMARY KEY ("organizationId")
);

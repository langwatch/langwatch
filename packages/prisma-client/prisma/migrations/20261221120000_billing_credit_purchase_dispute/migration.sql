-- IRREVERSIBLE: this migration only creates the CreditPurchaseDispute table (ADR-250 decision 18).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "CreditPurchaseDispute" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "creditPurchaseId" TEXT NOT NULL,
    "stripePaymentIntentId" TEXT NOT NULL,
    "stripeDisputeId" TEXT NOT NULL,
    "disputedAt" TIMESTAMP(3) NOT NULL,
    "keptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditPurchaseDispute_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditPurchaseDispute_creditPurchaseId_stripeDisputeId_key" ON "CreditPurchaseDispute"("creditPurchaseId", "stripeDisputeId");

CREATE INDEX IF NOT EXISTS "CreditPurchaseDispute_organizationId_idx" ON "CreditPurchaseDispute"("organizationId");

CREATE INDEX IF NOT EXISTS "CreditPurchaseDispute_stripePaymentIntentId_idx" ON "CreditPurchaseDispute"("stripePaymentIntentId");

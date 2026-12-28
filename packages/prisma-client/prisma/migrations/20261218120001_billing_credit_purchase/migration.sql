-- IRREVERSIBLE: this migration only creates the CreditPurchase table (ADR-250).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "CreditPurchase" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "amountUsdCents" INTEGER NOT NULL,
    "chargedAmountMinor" INTEGER NOT NULL,
    "chargedCurrency" TEXT NOT NULL,
    "stripeCheckoutSessionId" TEXT NOT NULL,
    "stripePaymentIntentId" TEXT,
    "stripeInvoiceId" TEXT,
    "purchasedByUserId" TEXT,
    "purchasedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'paid',
    "disputedAt" TIMESTAMP(3),
    "keptAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "depletionNoticeSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditPurchase_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditPurchase_stripeCheckoutSessionId_key" ON "CreditPurchase"("stripeCheckoutSessionId");

CREATE INDEX IF NOT EXISTS "CreditPurchase_organizationId_idx" ON "CreditPurchase"("organizationId");

CREATE INDEX IF NOT EXISTS "CreditPurchase_stripePaymentIntentId_idx" ON "CreditPurchase"("stripePaymentIntentId");

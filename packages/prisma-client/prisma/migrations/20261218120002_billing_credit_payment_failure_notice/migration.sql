-- IRREVERSIBLE: this migration only creates the CreditPaymentFailureNotice table (ADR-250).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "CreditPaymentFailureNotice" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "stripeCheckoutSessionId" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditPaymentFailureNotice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditPaymentFailureNotice_stripeCheckoutSessionId_key" ON "CreditPaymentFailureNotice"("stripeCheckoutSessionId");

CREATE INDEX IF NOT EXISTS "CreditPaymentFailureNotice_organizationId_idx" ON "CreditPaymentFailureNotice"("organizationId");

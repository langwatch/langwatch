-- IRREVERSIBLE: this migration only creates the auto top-up agreement and attempt tables (ADR-253).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "CreditAutoTopUpAgreement" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'on',
    "amountUsdCents" INTEGER NOT NULL,
    "chargedAmountMinor" INTEGER NOT NULL,
    "chargedCurrency" TEXT NOT NULL,
    "thresholdUsdCents" INTEGER NOT NULL,
    "monthlyLimitUsdCents" INTEGER NOT NULL,
    "stripeCustomerId" TEXT NOT NULL,
    "stripePaymentMethodId" TEXT NOT NULL,
    "cardBrand" TEXT NOT NULL,
    "cardLast4" TEXT NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "termsText" TEXT NOT NULL,
    "agreedByUserId" TEXT,
    "agreedAt" TIMESTAMP(3) NOT NULL,
    "stripeCheckoutSessionId" TEXT NOT NULL,
    "inFlightAttemptId" TEXT,
    "pausedAt" TIMESTAMP(3),
    "confirmMailPending" BOOLEAN NOT NULL DEFAULT false,
    "limitNoticeMonth" TEXT,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "endedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditAutoTopUpAgreement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditAutoTopUpAgreement_stripeCheckoutSessionId_key" ON "CreditAutoTopUpAgreement"("stripeCheckoutSessionId");

CREATE INDEX IF NOT EXISTS "CreditAutoTopUpAgreement_organizationId_idx" ON "CreditAutoTopUpAgreement"("organizationId");

CREATE TABLE IF NOT EXISTS "CreditAutoTopUpAttempt" (
    "id" TEXT NOT NULL,
    "agreementId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "amountUsdCents" INTEGER NOT NULL,
    "chargedAmountMinor" INTEGER NOT NULL,
    "chargedCurrency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'charging',
    "stripeInvoiceId" TEXT,
    "confirmUrl" TEXT,
    "failureCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditAutoTopUpAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditAutoTopUpAttempt_stripeInvoiceId_key" ON "CreditAutoTopUpAttempt"("stripeInvoiceId");

CREATE INDEX IF NOT EXISTS "CreditAutoTopUpAttempt_organizationId_startedAt_idx" ON "CreditAutoTopUpAttempt"("organizationId", "startedAt");

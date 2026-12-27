-- An organization admin's acceptance of the PII price for checks alone, the terms staff set on PII
-- checks, and the last maximum notice sent for them (ADR-201 decision 15). Data-privacy module.
-- IRREVERSIBLE: no down step. It adds nullable columns that nothing fills; rolling the release back
-- leaves them in place and unread. Dropping them is an operator step.
ALTER TABLE "Organization"
  ADD COLUMN IF NOT EXISTS "piiChecksPriceAcceptedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "piiChecksPriceAcceptedByUserId" TEXT;

ALTER TABLE "PiiModelFinancing"
  ADD COLUMN IF NOT EXISTS "checksFreeMonthlyNanoUsd" BIGINT,
  ADD COLUMN IF NOT EXISTS "checksMaximumNanoUsd" BIGINT,
  ADD COLUMN IF NOT EXISTS "checksNoticedMonth" DATE,
  ADD COLUMN IF NOT EXISTS "checksNoticedMaximumNanoUsd" BIGINT,
  ADD COLUMN IF NOT EXISTS "checksNoticedCharged" BOOLEAN;

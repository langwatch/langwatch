-- Expand only: a nullable column the previous release never names, which the company series
-- check compares within its series key so the same name is no look-alike of itself (ADR-223
-- decision 8). Organization module. No index: the read already narrows on the series key.
ALTER TABLE "SignUpAttempt" ADD COLUMN IF NOT EXISTS "companyFoldedName" TEXT;

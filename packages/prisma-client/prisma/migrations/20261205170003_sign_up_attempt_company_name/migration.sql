-- Expand only: a nullable column the previous release never names. It holds the company name a
-- company screening saw (personal data), kept 90 days by organization's sweep with the rest of
-- the attempt. Organization module, ADR-223 decision 8.
ALTER TABLE "SignUpAttempt" ADD COLUMN IF NOT EXISTS "companyName" TEXT;

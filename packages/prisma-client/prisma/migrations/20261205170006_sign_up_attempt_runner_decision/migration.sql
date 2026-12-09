-- Expand only: a nullable column the previous release never names, holding the other layers'
-- verdict where an enforcing decision model gave none, which the runner gate reads (ADR-223).
-- Organization module. No index: read with the account's open attempts, already on userId.
ALTER TABLE "SignUpAttempt" ADD COLUMN IF NOT EXISTS "runnerDecision" TEXT;

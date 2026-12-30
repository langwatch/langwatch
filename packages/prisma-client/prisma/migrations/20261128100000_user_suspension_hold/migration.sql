-- The hold an account suspension keeps on the account (ADR-209): while it is set, nothing but
-- lifting the suspension reactivates the account.
-- The hold names the suspension that set it, so only that suspension releases it.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "suspensionHeldAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "suspensionHeldBy" TEXT;

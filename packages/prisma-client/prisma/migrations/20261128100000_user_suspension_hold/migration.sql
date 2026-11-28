-- The hold an account suspension keeps on the account (ADR-209): while it is set, nothing but
-- lifting the suspension reactivates the account.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspensionHeldAt" TIMESTAMP(3);

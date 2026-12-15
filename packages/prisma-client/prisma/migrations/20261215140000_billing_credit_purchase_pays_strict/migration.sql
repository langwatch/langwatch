-- IRREVERSIBLE: adds CreditPurchase.paysStrict (ADR-252). Dropping a column is an operator step
-- confirmed in Ops, never a migration. True for rows an earlier release wrote: it sold credits
-- only under release_strict_credits.
ALTER TABLE "CreditPurchase" ADD COLUMN IF NOT EXISTS "paysStrict" BOOLEAN NOT NULL DEFAULT true;

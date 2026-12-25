-- IRREVERSIBLE: schema-only and additive. An app rollback keeps both columns: the previous release
-- never names them, so it serves on it unchanged. Dropping one is an operator step, never a migration.
-- piiEnabledAt: when paid PII detection was last switched on, so the move switches it off only once.
-- piiPriceConfirmedAt: when a member confirmed its price for this monitor in the app.
ALTER TABLE "Monitor"
    ADD COLUMN IF NOT EXISTS "piiEnabledAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "piiPriceConfirmedAt" TIMESTAMP(3);

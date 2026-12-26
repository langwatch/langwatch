-- A yes to the price of PII detection, kept on the guardrail it was given for (ADR-285). Null on
-- every existing row: none was asked, and the check runs or is skipped without it.
ALTER TABLE "GatewayGuardrail"
  ADD COLUMN IF NOT EXISTS "piiPriceConfirmedAt" TIMESTAMP(3);
-- IRREVERSIBLE: schema-only and additive. An app rollback keeps this column: the previous release
-- never names it, so it serves on it unchanged. Dropping it is an operator step.

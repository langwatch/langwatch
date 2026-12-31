-- IRREVERSIBLE: schema-only and additive. An app rollback keeps both columns: the previous release
-- never names them, so it serves on them unchanged. Dropping them is an operator step.
-- A PII check older than its price that is moved to a newer PII evaluator stays an older one, so it
-- goes on checking without a payer (ADR-213).
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "keepsPiiAge" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GatewayGuardrail" ADD COLUMN IF NOT EXISTS "keepsPiiAge" BOOLEAN NOT NULL DEFAULT false;

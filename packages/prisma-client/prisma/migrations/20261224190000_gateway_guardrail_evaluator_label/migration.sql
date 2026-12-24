-- A guardrail can name its evaluator, label and variables itself (ADR-282). Every existing row, and
-- a row the previous release writes, keeps running what the evaluator's guardrail monitor says.
ALTER TABLE "GatewayGuardrail"
  ADD COLUMN IF NOT EXISTS "evaluatorLabel" TEXT,
  ADD COLUMN IF NOT EXISTS "variables" JSONB,
  ADD COLUMN IF NOT EXISTS "usesMonitor" BOOLEAN NOT NULL DEFAULT true;
-- IRREVERSIBLE: schema-only and additive. An app rollback keeps these columns: the previous release
-- never names them, so it serves on them unchanged. Dropping one is an operator step.

-- An evaluator made from a shipped template records its id and version (ADR-265). Nullable, so
-- releases that do not name the columns keep reading and writing every row.
ALTER TABLE "Evaluator" ADD COLUMN IF NOT EXISTS "templateId" TEXT,
  ADD COLUMN IF NOT EXISTS "templateVersion" INTEGER;

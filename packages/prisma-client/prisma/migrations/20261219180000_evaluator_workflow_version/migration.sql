-- A workflow evaluator records the workflow version it runs, so a later publish leaves it alone.
-- Nullable: a null runs the published version, as releases that do not name the column expect.
ALTER TABLE "Evaluator" ADD COLUMN IF NOT EXISTS "workflowVersionId" TEXT;
ALTER TABLE "EvaluatorVersion" ADD COLUMN IF NOT EXISTS "workflowVersionId" TEXT;

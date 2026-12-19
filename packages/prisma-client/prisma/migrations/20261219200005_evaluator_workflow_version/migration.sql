-- IRREVERSIBLE: no down step. It adds two nullable columns; rolling the release back leaves them
-- in place, and the previous image never reads them. Dropping one is an operator step in Ops.
-- A workflow evaluator records the workflow version it runs, so a later publish leaves it alone.
-- Nullable: a null runs the published version, as releases that do not name the column expect.
ALTER TABLE "Evaluator" ADD COLUMN IF NOT EXISTS "workflowVersionId" TEXT;
ALTER TABLE "EvaluatorVersion" ADD COLUMN IF NOT EXISTS "workflowVersionId" TEXT;

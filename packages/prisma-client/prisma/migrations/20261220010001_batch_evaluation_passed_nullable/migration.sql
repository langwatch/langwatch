-- IRREVERSIBLE: new rows may hold NULL, so an app rollback keeps the column nullable.
-- The previous release always writes a boolean and reads NULL through its output salvage.
-- A dataset evaluation whose evaluator gave no verdict stores NULL, not a failed verdict.
ALTER TABLE "BatchEvaluation" ALTER COLUMN "passed" DROP NOT NULL;

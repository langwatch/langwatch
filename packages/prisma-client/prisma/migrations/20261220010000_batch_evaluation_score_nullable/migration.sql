-- IRREVERSIBLE: new rows may hold NULL, so an app rollback keeps the column nullable.
-- The previous release always writes a number and reads NULL through its output salvage.
-- A dataset evaluation whose evaluator gave no score stores NULL, not a real 0.
-- One ALTER per table per migration: passed follows in 20261220010001.
ALTER TABLE "BatchEvaluation" ALTER COLUMN "score" DROP NOT NULL;

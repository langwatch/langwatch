-- Expand only. A dataset evaluation whose evaluator gave no score stores NULL,
-- so "not scored" no longer reads as a real 0 in the experiment average.
-- The previous image always writes a number, so its rows stay valid.
-- One ALTER per table per migration: passed follows in 20261220010001.

-- AlterTable
ALTER TABLE "BatchEvaluation" ALTER COLUMN "score" DROP NOT NULL;

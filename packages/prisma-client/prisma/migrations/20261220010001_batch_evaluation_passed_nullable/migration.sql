-- Expand only. A dataset evaluation whose evaluator gave no verdict stores NULL
-- instead of a failed verdict it never reached.
-- The previous image always writes a boolean, so its rows stay valid.

-- AlterTable
ALTER TABLE "BatchEvaluation" ALTER COLUMN "passed" DROP NOT NULL;

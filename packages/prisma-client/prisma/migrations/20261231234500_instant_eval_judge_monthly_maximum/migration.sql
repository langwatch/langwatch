-- IRREVERSIBLE: adds one nullable column; a rollback leaves it in place for the previous image,
-- which never reads it. Dropping it is an operator step confirmed in Ops.
-- Staff's fixed Instant Evals maximum per UTC month for one organization, in nano-USD.
ALTER TABLE "InstantEvalJudgeUsageBilling" ADD COLUMN IF NOT EXISTS "monthlyMaximumNanoUsd" BIGINT;

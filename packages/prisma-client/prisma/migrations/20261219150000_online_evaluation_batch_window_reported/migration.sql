-- IRREVERSIBLE: adds one nullable column; a rollback leaves it in place for the previous image,
-- which never reads it. Dropping it is an operator step confirmed in Ops.
-- When the batch clock recorded that the window's results settled (ADR-263).
ALTER TABLE "OnlineEvaluationBatchWindow" ADD COLUMN IF NOT EXISTS "reportedAt" TIMESTAMP(3);

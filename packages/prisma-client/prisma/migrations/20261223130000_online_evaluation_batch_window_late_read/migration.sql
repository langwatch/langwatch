-- Up to when a batch window's late traces were judged (ADR-261), so the next run goes on from
-- there. Null on a window an older release recorded: it is read from its own start.
ALTER TABLE "OnlineEvaluationBatchWindow" ADD COLUMN IF NOT EXISTS "lateReadAt" TIMESTAMP(3);

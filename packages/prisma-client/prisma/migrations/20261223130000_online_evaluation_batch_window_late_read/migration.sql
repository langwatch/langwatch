-- Up to when a batch window's late traces were judged (ADR-261), so the next run goes on from
-- there. Null on a window an older release recorded: it is read from its own start.
-- `lateItems` names the late items its counts already hold, so one sent twice counts once.
ALTER TABLE "OnlineEvaluationBatchWindow"
  ADD COLUMN IF NOT EXISTS "lateReadAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lateItems" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Up to when a batch window's late traces were judged (ADR-261), so the next run goes on from
-- there. Null on a window an older release recorded: it is read from its own start.
-- `lateItems` names the late items its counts already hold, so one sent twice counts once.
-- `lateAfterTraceId` and `lateSinceAt` say where a full read stopped and when it began.
-- `byConversation` keeps the unit its items were counted in; null means traces.
ALTER TABLE "OnlineEvaluationBatchWindow"
  ADD COLUMN IF NOT EXISTS "lateReadAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lateItems" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "lateAfterTraceId" TEXT,
  ADD COLUMN IF NOT EXISTS "lateSinceAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "byConversation" BOOLEAN;

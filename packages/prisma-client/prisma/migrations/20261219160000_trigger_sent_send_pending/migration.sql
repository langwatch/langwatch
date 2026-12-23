-- IRREVERSIBLE: adds one nullable column; a rollback leaves it in place for the previous image,
-- which never reads it. Dropping it is an operator step confirmed in Ops.
-- Set while a value or batch alert's claim waits for its notification; NULL once sent (ADR-263).
ALTER TABLE "TriggerSent" ADD COLUMN IF NOT EXISTS "sendPendingAt" TIMESTAMP(3);

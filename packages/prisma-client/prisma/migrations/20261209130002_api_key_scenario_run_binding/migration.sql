-- The scenario run a run key was minted for, and that run's target type, written once (ADR-228).
-- Nullable and unindexed: older releases never write them, and reads go by the key's id.
ALTER TABLE "ApiKey" ADD COLUMN IF NOT EXISTS "scenarioRunId" TEXT, ADD COLUMN IF NOT EXISTS "scenarioRunTargetType" TEXT;

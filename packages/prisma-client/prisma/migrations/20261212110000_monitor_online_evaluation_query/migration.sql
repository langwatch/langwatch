-- The query on an online evaluation (ADR-235): additive and nullable, so the previous release
-- keeps reading and writing every monitor it already has. Re-runnable.
ALTER TABLE "Monitor"
  ADD COLUMN IF NOT EXISTS "query" TEXT,
  ADD COLUMN IF NOT EXISTS "endRule" JSONB,
  ADD COLUMN IF NOT EXISTS "schedule" JSONB,
  ADD COLUMN IF NOT EXISTS "dailyCapUsd" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "matchPlan" JSONB;

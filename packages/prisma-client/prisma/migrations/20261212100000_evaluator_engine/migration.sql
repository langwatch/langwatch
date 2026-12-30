-- The engine an evaluator judges with, and the copy each version snapshots (ADR-234).
ALTER TABLE "Evaluator" ADD COLUMN IF NOT EXISTS "engine" JSONB;

ALTER TABLE "EvaluatorVersion" ADD COLUMN IF NOT EXISTS "engine" JSONB;

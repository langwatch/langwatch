-- The version every write to a move row compares and bumps, so two passes never both land.
ALTER TABLE "TopicDefaultEvaluation" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;

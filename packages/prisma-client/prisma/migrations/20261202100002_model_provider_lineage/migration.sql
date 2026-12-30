-- The person and the API key a model provider was created through, written once (ADR-210).
-- Nullable and unindexed: older releases never name them.
ALTER TABLE "ModelProvider" ADD COLUMN IF NOT EXISTS "lineageUserId" TEXT, ADD COLUMN IF NOT EXISTS "lineageApiKeyId" TEXT;

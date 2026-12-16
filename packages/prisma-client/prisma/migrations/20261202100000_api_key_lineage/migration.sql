-- The person and the API key a key descends from, written once at creation (ADR-210).
-- Nullable and unindexed: older releases never name them, and no request reads by them.
ALTER TABLE "ApiKey" ADD COLUMN IF NOT EXISTS "lineageUserId" TEXT, ADD COLUMN IF NOT EXISTS "lineageApiKeyId" TEXT;

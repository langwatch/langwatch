-- The person and the API key a virtual key descends from, written once at creation (ADR-210).
-- Nullable and unindexed: older releases never name them, and resolve-key reads the row by hash.
ALTER TABLE "VirtualKey" ADD COLUMN IF NOT EXISTS "lineageUserId" TEXT, ADD COLUMN IF NOT EXISTS "lineageApiKeyId" TEXT;

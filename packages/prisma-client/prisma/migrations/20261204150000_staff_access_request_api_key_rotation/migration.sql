-- The one API key an `api-key:rotate` request names and what happens to it, signed with the
-- approval (ADR-220).
ALTER TABLE "StaffAccessRequest"
  ADD COLUMN IF NOT EXISTS "rotationApiKeyId" TEXT,
  ADD COLUMN IF NOT EXISTS "rotationApiKeyName" TEXT,
  ADD COLUMN IF NOT EXISTS "rotationAction" TEXT;

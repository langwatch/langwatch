-- The API key that minted a SCIM token, null when a person minted it (ADR-201 §2: a key never braids).
ALTER TABLE "ScimToken" ADD COLUMN IF NOT EXISTS "mintedByApiKeyId" TEXT;

-- IRREVERSIBLE: adds one nullable column; a rollback leaves it in place for the previous image,
-- which never reads it. Dropping it is an operator step confirmed in Ops.
-- The API key that minted a SCIM token, null when a person minted it (ADR-201 §2: a key never braids).
ALTER TABLE "ScimToken" ADD COLUMN IF NOT EXISTS "mintedByApiKeyId" TEXT;

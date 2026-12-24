-- Expand only: a nullable column the previous release never names, holding a virtual key's own
-- provider credential (secret fields sealed, kind, base URL and models in clear). Gateway module.
-- No index: read with the key's own row.
ALTER TABLE "VirtualKey" ADD COLUMN IF NOT EXISTS "providerCredential" JSONB;

-- IRREVERSIBLE: adds two columns to "StaffAccessRequest". A rollback leaves them in place:
-- the previous release never reads them, and they hold the change and the domains a
-- `signup:allow-plus-domain` request names, signed with the approval. Dropping them is an
-- operator step confirmed in Ops. Staff-access module, ADR-221.
ALTER TABLE "StaffAccessRequest"
    ADD COLUMN IF NOT EXISTS "plusAddressDomains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "plusAddressChange" TEXT;

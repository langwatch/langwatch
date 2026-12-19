-- IRREVERSIBLE: adds one column to "StaffAccessRequest". A rollback leaves it in place: the
-- previous release never reads it, and it holds the ids of the temporary project keys a session's
-- `project.temporary_api_key` calls minted, so revoking the session revokes them. Dropping it is
-- an operator step confirmed in Ops. Staff-access module, ADR-202 amendment 2026-12-19.
ALTER TABLE "StaffAccessRequest"
    ADD COLUMN IF NOT EXISTS "projectApiKeyIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- IRREVERSIBLE: adds "createdBy" to "User". A rollback leaves it in place: the previous release
-- never reads it, and it holds who minted each account ("system:scim" for a directory push, NULL
-- when the mint named nobody). Dropping it is an operator step confirmed in Ops. User module,
-- ADR-221 v11. Nullable with no default, so writers that never name it keep working.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "createdBy" TEXT;

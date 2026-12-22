-- IRREVERSIBLE: adds two columns with a null or a constant default; a rollback leaves them in
-- place for the previous image, which never reads them. Dropping one is an operator step confirmed in Ops.
-- The project a team access ask named, and the recipients a notice's mail already reached.
ALTER TABLE "OrganizationAccessNotice"
  ADD COLUMN IF NOT EXISTS "projectSlug" TEXT,
  ADD COLUMN IF NOT EXISTS "mailedToUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

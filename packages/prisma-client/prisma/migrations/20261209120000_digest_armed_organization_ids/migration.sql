-- The organizations the armed weekly digest is limited to while it rolls out (digest ADR-006);
-- empty is every organization, which is what each existing row means today.
-- Previous release: its Prisma client does not select the column, and the default fills it.
ALTER TABLE "DigestSettings" ADD COLUMN IF NOT EXISTS "armedOrganizationIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

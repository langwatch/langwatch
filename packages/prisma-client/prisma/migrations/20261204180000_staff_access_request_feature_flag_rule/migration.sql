-- The flag a `platform:feature-flag-rule` request sets, its value and the organizations it names,
-- signed with the approval (ADR-222).
ALTER TABLE "StaffAccessRequest"
  ADD COLUMN IF NOT EXISTS "featureFlagKey" TEXT,
  ADD COLUMN IF NOT EXISTS "featureFlagEnabled" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "featureFlagOrganizationIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

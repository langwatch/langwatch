-- IRREVERSIBLE: adds two nullable columns; migrations never drop one, a drop is an operator step.
-- The first refusal of a personal project's own legacy apiKey, and when its owner closed the
-- notice about it; written by the project module. Spec:
-- modules/project/specs/legacy-key-refusal-notice.feature (project ADR-002)
ALTER TABLE "Project"
  ADD COLUMN IF NOT EXISTS "legacyApiKeyRefusedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "legacyApiKeyNoticeClosedAt" TIMESTAMP(3);

-- IRREVERSIBLE: adds a nullable column; migrations never drop one, a drop is an operator step.
-- The API key naming no person that made a Dashboards board, so it reaches only the Only me
-- boards it made. Spec: modules/dashboard/specs/dashboards-organization-area.feature
ALTER TABLE "DashboardsV2" ADD COLUMN IF NOT EXISTS "createdByApiKeyId" TEXT;

-- IRREVERSIBLE: adds a nullable column; migrations never drop one, a drop is an operator step.
-- Where a Dashboards board's widgets read (its "Data from"), as JSON written by the dashboard
-- module; null keeps what the board read before. Spec: modules/dashboard/specs/dashboards-v4.feature
ALTER TABLE "DashboardsV2" ADD COLUMN IF NOT EXISTS "dataFrom" JSONB;

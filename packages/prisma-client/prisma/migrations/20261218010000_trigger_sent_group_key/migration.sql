-- The group an alert on a query's value opened an incident for: the GROUP BY values as JSON, or
-- '' for a statement with no GROUP BY. Kept after the incident resolves, so the group's cooldown
-- reads it. Nullable, so a release still serving never names it.
ALTER TABLE "TriggerSent" ADD COLUMN IF NOT EXISTS "groupKey" TEXT;

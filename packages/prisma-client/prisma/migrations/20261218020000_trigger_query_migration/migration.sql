-- What the silent migration of a trigger's old condition decided (ADR-258): adopted, or kept
-- on the old path with a reason, and the source it decided on. Nullable, so a release still
-- serving never names it; the old condition columns are left as they are.
ALTER TABLE "Trigger" ADD COLUMN IF NOT EXISTS "queryMigration" JSONB;

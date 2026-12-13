-- IRREVERSIBLE: adds a nullable column; migrations never drop one, a drop is an operator step.
-- When an online evaluation that reached its daily cap runs again (ADR-241): additive and
-- nullable, so the previous release keeps reading and writing every monitor. Re-runnable.
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "cappedUntil" TIMESTAMP(3);

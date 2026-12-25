-- IRREVERSIBLE: adds one nullable column to "SimulationSuite".
-- A rollback leaves it in place; dropping it is an operator step confirmed in Ops.
-- How many of a run plan's runs may be in flight at once; NULL queues them all at once
-- (modules/suite/specs/suite-run-max-parallel.feature).
ALTER TABLE "SimulationSuite"
  ADD COLUMN IF NOT EXISTS "maxParallel" INTEGER NULL;

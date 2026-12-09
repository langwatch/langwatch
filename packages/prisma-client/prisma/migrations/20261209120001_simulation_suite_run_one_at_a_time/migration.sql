-- IRREVERSIBLE: adds one column with a constant default to "SimulationSuite".
-- A rollback leaves it in place; dropping it is an operator step confirmed in Ops.
-- Whether a run plan queues its runs one at a time (modules/suite/specs/suite-run-one-at-a-time.feature).
ALTER TABLE "SimulationSuite"
  ADD COLUMN IF NOT EXISTS "runOneAtATime" BOOLEAN NOT NULL DEFAULT false;

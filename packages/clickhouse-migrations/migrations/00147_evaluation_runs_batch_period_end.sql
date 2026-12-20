-- +goose Up
-- +goose ENVSUB ON

-- The window a batch-level online evaluation judged the run in
-- (modules/evaluation/specs/online-evaluation-batch-level.feature, ADR-261):
--   BatchPeriodEnd  the end of the run's window; with the project and the evaluation it names
--                   the window, so a window's judged, capped, skipped and failed counts are read
--                   from its runs
-- The evaluationRun fold writes it from the reported event. NULL means the run was not a batch
-- item: every run at trace or conversation level, every row written before this file, and any
-- row an older release writes after a rollback.
--
-- No backfill: no run recorded its window before this file; such a window reads its counts from
-- the tally the batch items kept.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs
  ADD COLUMN IF NOT EXISTS BatchPeriodEnd Nullable(DateTime64(3)) DEFAULT NULL
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs DROP COLUMN IF EXISTS BatchPeriodEnd;

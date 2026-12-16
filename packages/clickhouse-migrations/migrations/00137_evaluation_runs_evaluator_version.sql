-- +goose Up
-- +goose ENVSUB ON

-- The evaluator version that judged each run, so a pass rate can be split by version
-- (modules/evaluation/specs/evaluator-version-on-run.feature). The evaluationRun fold writes it
-- from the reported event; NULL means the run carries no version: every row written before this
-- file, a run whose evaluator has no versions, and any row an older release writes after a
-- rollback, since it never sets the column.
--
-- No backfill: which version judged an older run was never recorded.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs
  ADD COLUMN IF NOT EXISTS EvaluatorVersion Nullable(UInt32) DEFAULT NULL
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs DROP COLUMN IF EXISTS EvaluatorVersion;

-- +goose Up
-- +goose ENVSUB ON

-- The runs a capped suite run has not queued yet, as JSON, so the run view lists them as Queued
-- (modules/suite/specs/suite-run-max-parallel.feature). The suiteRunState fold writes it from the
-- plan on the run's start and drops each run as it starts or closes. '[]' means none: every row
-- written before this file, a suite run with no max, and any row an older release writes.
--
-- No backfill: a suite run open across the deploy shows its held-back runs from its next event.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.suite_runs
  ADD COLUMN IF NOT EXISTS HeldBackRuns String DEFAULT '[]' CODEC(ZSTD(1))
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.suite_runs DROP COLUMN IF EXISTS HeldBackRuns;

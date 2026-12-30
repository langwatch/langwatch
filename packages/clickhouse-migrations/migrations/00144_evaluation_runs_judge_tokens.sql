-- +goose Up
-- +goose ENVSUB ON

-- The input tokens an online LLM judge run sent and the share its prompt cache served
-- (modules/evaluation/specs/evaluation-result-columns.feature, ADR-249):
--   JudgeInputTokens      every input token the judge call sent, cached ones included
--   JudgeCacheReadTokens  how many of them the prompt cache served
-- The evaluationRun fold writes them from the reported event. NULL means the run did not record
-- them: every row written before this file, a run whose judge reported no token usage, a run
-- written while release_online_evaluations_foundations is off, and any row an older release
-- writes after a rollback.
--
-- No backfill: no token counts were recorded for older runs.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs
  ADD COLUMN IF NOT EXISTS JudgeInputTokens Nullable(UInt64) DEFAULT NULL
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs
  ADD COLUMN IF NOT EXISTS JudgeCacheReadTokens Nullable(UInt64) DEFAULT NULL
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs DROP COLUMN IF EXISTS JudgeInputTokens;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_runs DROP COLUMN IF EXISTS JudgeCacheReadTokens;

-- +goose Up
-- +goose ENVSUB ON

-- The trace columns online evaluations filter on, so LangWatchQL reads them as plain SQL
-- (has(ToolNames, 'x'), Evaluations['slug'] = 'label', ConversationEnded), on both trace tables:
-- trace_summaries (the traces view) and trace_analytics (the trace_metrics view). Spec:
-- modules/trace/specs/online-evaluation-trace-columns.feature.
--
-- Plain columns with a DEFAULT, no MATERIALIZED expression: the trace folds write them, so a row
-- an older release writes, and every part from before this file, reads [] / false / {}.
-- EvaluationsOccurredAt is the summary fold's read-back state (when each slug's result was
-- judged), never exposed. This file starts no mutation and copies no rows; traces folded before
-- it keep the defaults until they are folded again.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  ADD COLUMN IF NOT EXISTS ToolNames Array(LowCardinality(String)) DEFAULT [] CODEC(ZSTD(1))
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  ADD COLUMN IF NOT EXISTS ConversationEnded Bool DEFAULT false
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  ADD COLUMN IF NOT EXISTS Evaluations Map(LowCardinality(String), String) DEFAULT map() CODEC(ZSTD(1))
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  ADD COLUMN IF NOT EXISTS EvaluationsOccurredAt Map(LowCardinality(String), UInt64) DEFAULT map() CODEC(ZSTD(1))
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics
  ADD COLUMN IF NOT EXISTS ToolNames Array(LowCardinality(String)) DEFAULT [] CODEC(ZSTD(1))
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics
  ADD COLUMN IF NOT EXISTS ConversationEnded Bool DEFAULT false
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics
  ADD COLUMN IF NOT EXISTS Evaluations Map(LowCardinality(String), String) DEFAULT map() CODEC(ZSTD(1))
  SETTINGS alter_sync = 1;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries DROP COLUMN IF EXISTS ToolNames;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries DROP COLUMN IF EXISTS ConversationEnded;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries DROP COLUMN IF EXISTS Evaluations;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries DROP COLUMN IF EXISTS EvaluationsOccurredAt;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics DROP COLUMN IF EXISTS ToolNames;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics DROP COLUMN IF EXISTS ConversationEnded;
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics DROP COLUMN IF EXISTS Evaluations;

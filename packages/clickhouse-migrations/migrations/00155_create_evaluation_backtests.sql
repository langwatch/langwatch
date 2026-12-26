-- +goose Up
-- +goose ENVSUB ON

-- ============================================================================
-- evaluation_backtests and evaluation_backtest_rows: a background backtest of an
-- unsaved online evaluation, and the rows it judged (ADR-284).
--
-- evaluation_backtests holds one row per run: what it judges, fixed at the start,
-- and its progress. Its state projection writes the whole row every time, so the
-- latest WrittenAt is the run. WrittenAt is the writer's clock, as in
-- instant_eval_runs (00098); UpdatedAt is the time of the last folded event.
--
-- evaluation_backtest_rows holds one row per judged row. A row is written once as
-- claimed before its evaluator is called, then again with the verdict, so a page
-- delivered twice finds it and never pays for the call again. Reads collapse the
-- two with FINAL.
--
-- Neither is time-partitioned: both are read by the run's own key, and a run has
-- 1,000 rows at most.
--
-- Retention: Definition holds the draft's prompt and Details, Excerpt and Expected
-- quote the customer's text, so both tables follow the project's trace retention.
-- A trace's row carries only the days left of its trace's own retention. An erased
-- trace's rows are deleted by TraceId; reads leave out archived and erased traces.
--
-- The TTL clauses are character for character what buildRetentionTTLExpression
-- emits for the tables' TABLE_TTL_CONFIG entries.
--
-- Cluster note: no ON CLUSTER, as in 00098.
-- ============================================================================

-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ${CLICKHOUSE_DATABASE}.evaluation_backtests
(
    TenantId String CODEC(ZSTD(1)),
    BacktestId String CODEC(ZSTD(1)),

    -- The saved evaluation being edited, or '' for a new one.
    MonitorId String DEFAULT '' CODEC(ZSTD(1)),
    UserId String CODEC(ZSTD(1)),
    -- The draft and the picks as JSON: a dataset's columns, or the traces' ids.
    Definition String CODEC(ZSTD(3)),

    Status LowCardinality(String) CODEC(ZSTD(1)),
    -- The budget that ended the run as JSON (name, resumesAt), or ''.
    SpentBudget String DEFAULT '' CODEC(ZSTD(1)),
    ErrorCode LowCardinality(String) DEFAULT '' CODEC(ZSTD(1)),
    Total UInt32,
    LastPage UInt32 DEFAULT 0,
    Judged UInt32 DEFAULT 0,
    Errors UInt32 DEFAULT 0,
    Matched UInt32 DEFAULT 0,
    Compared UInt32 DEFAULT 0,
    CostUsd Float64 DEFAULT 0,
    HasLateCosts UInt8 DEFAULT 0,

    CreatedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    UpdatedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    FinishedAt Nullable(DateTime64(3)) CODEC(Delta(8), ZSTD(1)),

    -- The projection's checkpoint over the run's own events.
    AcceptedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    OccurredAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    LastEventId String DEFAULT '' CODEC(ZSTD(1)),
    ProjectionVersion String DEFAULT '' CODEC(ZSTD(1)),

    WrittenAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    `_retention_days` UInt16 DEFAULT 0 CODEC(Delta(2), ZSTD(1))
)
ENGINE = ${CLICKHOUSE_ENGINE_REPLACING_PREFIX:-ReplacingMergeTree(}WrittenAt)
ORDER BY (TenantId, BacktestId)
TTL IF(_retention_days > 0, toDateTime(CreatedAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE
SETTINGS index_granularity = 8192${CLICKHOUSE_STORAGE_POLICY_SETTING};
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ${CLICKHOUSE_DATABASE}.evaluation_backtest_rows
(
    TenantId String CODEC(ZSTD(1)),
    BacktestId String CODEC(ZSTD(1)),
    -- The row's place in the run, from 0.
    Position UInt32,

    -- The dataset row's id, or the trace's. TraceId is '' for a dataset row.
    RowId String CODEC(ZSTD(1)),
    TraceId String DEFAULT '' CODEC(ZSTD(1)),
    ConversationId String DEFAULT '' CODEC(ZSTD(1)),

    -- claimed, then processed, skipped or error.
    Status LowCardinality(String) CODEC(ZSTD(1)),
    Passed Nullable(UInt8) CODEC(ZSTD(1)),
    Score Nullable(Float64) CODEC(ZSTD(1)),
    Label Nullable(String) CODEC(ZSTD(1)),
    Details Nullable(String) CODEC(ZSTD(3)),
    -- The row's first variable, cut short.
    Excerpt Nullable(String) CODEC(ZSTD(3)),
    Expected Nullable(String) CODEC(ZSTD(3)),
    -- The verdict the saved evaluation stored for the trace as JSON, or ''.
    Previous String DEFAULT '' CODEC(ZSTD(1)),
    Agrees Nullable(UInt8) CODEC(ZSTD(1)),
    CostUsd Nullable(Float64) CODEC(ZSTD(1)),

    CreatedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    WrittenAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    `_retention_days` UInt16 DEFAULT 0 CODEC(Delta(2), ZSTD(1))
)
ENGINE = ${CLICKHOUSE_ENGINE_REPLACING_PREFIX:-ReplacingMergeTree(}WrittenAt)
ORDER BY (TenantId, BacktestId, Position)
TTL IF(_retention_days > 0, toDateTime(CreatedAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE
SETTINGS index_granularity = 8192${CLICKHOUSE_STORAGE_POLICY_SETTING};
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Down
-- +goose ENVSUB ON

-- Down migrations are intentionally commented out to prevent accidental data
-- loss. To roll back, uncomment and run manually.

-- +goose StatementBegin
-- DROP TABLE IF EXISTS ${CLICKHOUSE_DATABASE}.evaluation_backtest_rows;
-- +goose StatementEnd

-- +goose StatementBegin
-- DROP TABLE IF EXISTS ${CLICKHOUSE_DATABASE}.evaluation_backtests;
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Up
-- +goose ENVSUB ON

-- Each trace's latest removal state (ADR-217), written by the trace module's removal projections:
-- 'archived' and 'restored' from the trace_removal pipeline, 'deleted' from an erasure request's
-- marked traces. The read side hides a trace that holds a 'deleted' row, whatever came later, or
-- whose latest row is not 'restored'. State is in the sort key, so no merge replaces a 'deleted'
-- row with a later restore.
--
-- No TTL and no partition by time: rows are ids only, and a 'deleted' row must outlive the
-- erasure so spans of that trace that arrive late stay hidden.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ${CLICKHOUSE_DATABASE}.trace_removals
(
    TenantId String CODEC(ZSTD(1)),
    TraceId String CODEC(ZSTD(1)),
    State LowCardinality(String),
    OccurredAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    RemovedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    RemovedByUserId String CODEC(ZSTD(1)),
    EraseAt Nullable(DateTime64(3)) CODEC(ZSTD(1)),
    RequestId String DEFAULT '' CODEC(ZSTD(1)),
    UpdatedAt DateTime64(3) CODEC(Delta(8), ZSTD(1))
)
ENGINE = ${CLICKHOUSE_ENGINE_REPLACING_PREFIX:-ReplacingMergeTree(}UpdatedAt)
ORDER BY (TenantId, TraceId, State)
SETTINGS index_granularity = 8192${CLICKHOUSE_STORAGE_POLICY_SETTING};
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP TABLE. `up` is idempotent, so `down` is deliberately a
-- no-op.
--
-- To roll back, uncomment and run manually.
--
-- DROP TABLE IF EXISTS ${CLICKHOUSE_DATABASE}.trace_removals;

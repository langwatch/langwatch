-- +goose Up
-- +goose ENVSUB ON

-- Labels the platform writes on a trace, beside the labels an SDK sends in the
-- langwatch.labels attribute (modules/trace/specs/trace-labels.feature). One row per trace,
-- label and source (the source is who wrote it, such as an automation's trigger id), written
-- through TraceApi.setTraceLabels by the trace module. Removed = 1 takes a label off for that
-- source; the latest row by UpdatedAt wins, so reads take argMax(Removed, UpdatedAt).
--
-- Retention: a label lives as long as its trace. The writer stamps the tenant's traces retention
-- into `_retention_days`, the table is in the "traces" category of RETENTION_TABLE_CATEGORY_MAP,
-- and the TTL below is what `buildRetentionTTLExpression` emits for its TABLE_TTL_CONFIG entry,
-- anchored on UpdatedAt: a label is written when its trace is seen, so it ages with the trace.
--
-- PARTITION BY the month of UpdatedAt, so a read bounded on UpdatedAt (the LangWatchQL view
-- trace_platform_labels and its floored twin) prunes to the months it asks for. UpdatedAt is
-- also the version and only rises, so a label's newest row is always in the newest partition
-- it has. The engine collapses versions only inside one month; every read already takes the
-- latest row with argMax, so a label written in two months keeps one row per month and still
-- reads once. Point reads by (TenantId, TraceId) or by label look up each month's primary key.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ${CLICKHOUSE_DATABASE}.trace_labels
(
    TenantId String CODEC(ZSTD(1)),
    TraceId String CODEC(ZSTD(1)),
    Label String CODEC(ZSTD(1)),
    Source String CODEC(ZSTD(1)),
    Removed UInt8 DEFAULT 0,
    UpdatedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    `_retention_days` UInt16 DEFAULT 0 CODEC(Delta(2), ZSTD(1)),
    INDEX idx_label Label TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = ${CLICKHOUSE_ENGINE_REPLACING_PREFIX:-ReplacingMergeTree(}UpdatedAt)
PARTITION BY toYYYYMM(UpdatedAt)
ORDER BY (TenantId, TraceId, Label, Source)
TTL IF(_retention_days > 0, toDateTime(UpdatedAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE
SETTINGS index_granularity = 8192${CLICKHOUSE_STORAGE_POLICY_SETTING};
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP TABLE. `up` is idempotent, so `down` is deliberately a
-- no-op.
--
-- To roll back, uncomment and run manually.
--
-- DROP TABLE IF EXISTS ${CLICKHOUSE_DATABASE}.trace_labels;

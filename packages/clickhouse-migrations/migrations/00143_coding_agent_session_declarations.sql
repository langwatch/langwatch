-- +goose Up
-- +goose ENVSUB ON

-- ============================================================================
-- coding_agent_session_declarations: a copy of the session events that declare
-- attributes (prompts and both declaration kinds), which LangWatchQL's
-- coding_session_events joins per session. Unpartitioned, like the id indexes
-- (00117), so a read by (TenantId, SessionId) is pruned by the sort key alone
-- rather than visiting every weekly partition of the source. Versions and
-- retention are the source row's own; a trace's erasure deletes its rows here
-- too. A view copies each insert; rows older than the view come from the
-- owner's background step (coding-agent:fill-session-declarations), which
-- marks each ClickHouse target filled with a tenantless row.
-- ============================================================================

-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ${CLICKHOUSE_DATABASE}.coding_agent_session_declarations
(
    TenantId String CODEC(ZSTD(1)),
    SessionId String CODEC(ZSTD(1)),
    TimeUnixMs DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    RecordId FixedString(64) CODEC(ZSTD(1)),
    EventKind LowCardinality(String) CODEC(ZSTD(1)),
    TraceId String CODEC(ZSTD(1)),
    Attributes Map(LowCardinality(String), String) DEFAULT map() CODEC(ZSTD(1)),
    UpdatedAt DateTime64(3) DEFAULT now64(3) CODEC(Delta(8), ZSTD(1)),
    `_retention_days` UInt16 DEFAULT 308 CODEC(Delta(2), ZSTD(1))
)
ENGINE = ${CLICKHOUSE_ENGINE_REPLACING_PREFIX:-ReplacingMergeTree(}UpdatedAt)
ORDER BY (TenantId, SessionId, TimeUnixMs, RecordId)
TTL IF(_retention_days > 0, toDateTime(TimeUnixMs) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE
SETTINGS index_granularity = 8192${CLICKHOUSE_STORAGE_POLICY_SETTING};
-- +goose StatementEnd

-- +goose StatementBegin
CREATE MATERIALIZED VIEW IF NOT EXISTS ${CLICKHOUSE_DATABASE}.coding_agent_session_declarations_mv
TO ${CLICKHOUSE_DATABASE}.coding_agent_session_declarations AS
SELECT TenantId, SessionId, TimeUnixMs, RecordId, EventKind, TraceId, Attributes, UpdatedAt,
  _retention_days
FROM ${CLICKHOUSE_DATABASE}.coding_agent_session_events
WHERE EventKind IN ('user_prompt', 'attributes_declared', 'prompt_attributes_declared');
-- +goose StatementEnd

-- +goose Down

-- IRREVERSIBLE: down is manual by house rule; the owner's fill step rebuilds the copy.

-- Down migrations are intentionally commented out to prevent accidental data
-- loss. To roll back, uncomment and run manually, after LangWatchQL's
-- coding_session_events has gone back to reading the session events.

-- +goose StatementBegin
-- DROP VIEW IF EXISTS ${CLICKHOUSE_DATABASE}.coding_agent_session_declarations_mv;
-- +goose StatementEnd

-- +goose StatementBegin
-- DROP TABLE IF EXISTS ${CLICKHOUSE_DATABASE}.coding_agent_session_declarations;
-- +goose StatementEnd

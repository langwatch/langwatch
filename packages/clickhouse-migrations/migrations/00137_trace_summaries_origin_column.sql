-- +goose Up
-- +goose ENVSUB ON

-- A trace's origin as its own trace_summaries column, named like trace_analytics.Origin.
--
-- Every trace search hides Langy's turns by origin. Read from Attributes['langwatch.origin'],
-- that filter loads each trace's whole Attributes map, which ran a large project's search out of
-- memory; one LowCardinality column is a few bytes a row instead.
--
-- DEFAULT, not MATERIALIZED, so the trace summary projection writes it from the same rule
-- (`deriveTraceOrigin`). The DEFAULT is that rule in SQL (TRACE_ORIGIN_CLICKHOUSE_EXPRESSION), so
-- an older release that inserts without the column still fills it, and a part written before
-- this ALTER computes it from its own map on read until the mutation below has stored it.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database uses the Replicated
-- engine (00001), which propagates DDL to every node on its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  ADD COLUMN IF NOT EXISTS Origin LowCardinality(String)
    DEFAULT if(Attributes['langwatch.origin'] = '', 'application', Attributes['langwatch.origin'])
    CODEC(ZSTD(1))
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- Stores the column in parts written before this migration, on every target goose runs on.
-- background step: trace:track-origin-column-materialisation
-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  MATERIALIZE COLUMN Origin
  SETTINGS mutations_sync = 0;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries DROP COLUMN IF EXISTS Origin;

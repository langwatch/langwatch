-- +goose Up
-- +goose ENVSUB ON

-- bloom_filter skip index on SpanId: the spanAnalytics store looks each span up before it
-- appends, and the span is almost never there yet. The primary key still opens one granule per
-- part for a key it does not hold; the bloom filter drops it. The rate is 0.0001 because a granule
-- stays when any id of a slice (up to 256) might be in it. No MATERIALIZE: new parts and
-- merges build it, and the lookup reads only the weeks around a new span (ADR-034).

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.span_analytics
  ADD INDEX IF NOT EXISTS idx_span_id SpanId TYPE bloom_filter(0.0001) GRANULARITY 1;
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Down
-- +goose ENVSUB ON

-- To roll back, uncomment and run manually.
--
-- +goose StatementBegin
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.span_analytics
--   DROP INDEX IF EXISTS idx_span_id;
-- +goose StatementEnd

-- +goose ENVSUB OFF

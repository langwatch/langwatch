-- +goose Up
-- +goose ENVSUB ON

-- bloom_filter skip index on ConversationId: the conversations view and the online evaluation
-- conversation check look up a handful of conversation ids. No MATERIALIZE: new parts and merges
-- build it, and those checks read only the last days (ADR-260).

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics
  ADD INDEX IF NOT EXISTS idx_conversation_id ConversationId TYPE bloom_filter(0.01) GRANULARITY 1;
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Down
-- +goose ENVSUB ON

-- To roll back, uncomment and run manually.
--
-- +goose StatementBegin
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_analytics
--   DROP INDEX IF EXISTS idx_conversation_id;
-- +goose StatementEnd

-- +goose ENVSUB OFF

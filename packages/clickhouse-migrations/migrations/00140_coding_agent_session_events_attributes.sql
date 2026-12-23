-- +goose Up
-- +goose ENVSUB ON

-- ============================================================================
-- coding_agent_session_events: the custom attributes of the turn a row
-- belongs to.
--
--   Attributes   `<namespace>.<name>` to string, as a tool declared them for
--                the turns that follow (`kanban.conversation`, `laze.channel`).
--                Stamped by the contribute command from the session's
--                declarations, by the row's own time. At most 16 keys,
--                values at most 200 chars, validated on the CLI and again
--                on the server.
--
-- Rows from before the column, and rows of turns nobody declared anything
-- for, read as an empty map. No backfill: there is nothing to backfill from.
-- ============================================================================

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.coding_agent_session_events
  ADD COLUMN IF NOT EXISTS Attributes Map(LowCardinality(String), String) DEFAULT map() CODEC(ZSTD(1));
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN, which forgets the attributes
-- of every row already written. `up` is idempotent (`ADD COLUMN IF NOT
-- EXISTS`), so `down` is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.coding_agent_session_events DROP COLUMN IF EXISTS Attributes;

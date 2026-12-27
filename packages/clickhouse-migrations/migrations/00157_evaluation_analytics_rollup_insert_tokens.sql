-- +goose Up
-- +goose ENVSUB ON

-- Remembers the newest insert tokens of evaluation_analytics_rollup, whose rows add up. The import
-- of old traces writes a batch under a token and writes it again when the worker stopped half
-- way; a server that remembers the token keeps one copy (ADR-289). A replicated table does so by
-- itself and ignores this setting; the plain table of a single server remembers none without it.
-- It keeps a small log beside the table and rewrites no part. Every other insert into this table
-- has deduplication off or repeats no block.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_analytics_rollup
  MODIFY SETTING non_replicated_deduplication_window = 10000;
-- +goose StatementEnd

-- +goose Down
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.evaluation_analytics_rollup
--   RESET SETTING non_replicated_deduplication_window;

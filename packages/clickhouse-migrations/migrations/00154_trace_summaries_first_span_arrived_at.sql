-- +goose Up
-- +goose ENVSUB ON

-- When each trace's first span reached LangWatch, epoch ms. CreatedAt cannot say:
-- it is when the summary was first written, after any wait in our queues, and a
-- rebuild sets it again. Span events are dated at their arrival, so a rebuild
-- gives this column the same value.
--
-- NULL means not known: every row written before this file, and any row an older
-- release writes on the new schema, since it never sets the column. A summary
-- that already has spans and no value keeps NULL, because a later span would
-- give it a time after the true one. Readers fall back to CreatedAt.
--
-- No backfill: the readers only ask about the last days, which the fallback covers.
--
-- Cluster note: no ON CLUSTER. When CLICKHOUSE_CLUSTER is set the database
-- uses the Replicated engine (00001), which propagates DDL to every node on
-- its own.

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries
  ADD COLUMN IF NOT EXISTS FirstSpanArrivedAtMs Nullable(UInt64) DEFAULT NULL CODEC(Delta(8), ZSTD(1))
  SETTINGS alter_sync = 1, mutations_sync = 0;
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN. `up` is idempotent, so `down`
-- is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.trace_summaries DROP COLUMN IF EXISTS FirstSpanArrivedAtMs;

-- +goose Up
-- +goose ENVSUB ON

-- ============================================================================
-- eval_results: a projection keyed by question, for the recall read (ADR-189).
--
-- The table's sort key leads with the trace, which serves the trace drawer. A
-- dashboard widget or a run recalls one question over thousands of traces, and
-- on the trace-first key that read touches a granule for nearly every trace
-- asked: on a 50M-row tenant, 5,000 traces read 40M rows in 1.2 to 1.8 s. The
-- projection sorts the same rows by (TenantId, QuestionHash, JudgeModel,
-- TraceId), so the same read touches only that question's granules: 280k rows
-- in under 200 ms cold. ClickHouse picks it per query; no reader changes.
--
-- A ReplacingMergeTree refuses a projection until deduplicate_merge_projection_mode
-- says what a merge does to it; 'rebuild' rebuilds it from the merged rows.
--
-- No MATERIALIZE PROJECTION: a part written before this file is read from the
-- table itself, which stays correct and no slower than before, in the same read
-- that uses the projection for newer parts. ClickHouse never merges such a part
-- with a newer one (their projection sets differ), so it goes when its rows'
-- trace-time TTL expires.
-- ============================================================================

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.eval_results
  MODIFY SETTING deduplicate_merge_projection_mode = 'rebuild';
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.eval_results
  ADD PROJECTION IF NOT EXISTS eval_results_by_question
  (
    SELECT *
    ORDER BY (TenantId, QuestionHash, JudgeModel, TraceId, SpanId, InputHash, JudgedColumn, SourceId, JudgedAt)
  );
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Down
-- +goose ENVSUB ON

-- A projection holds no data of its own: dropping it loses nothing.
-- To roll back, uncomment and run manually.

-- +goose StatementBegin
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.eval_results DROP PROJECTION IF EXISTS eval_results_by_question;
-- +goose StatementEnd

-- +goose ENVSUB OFF

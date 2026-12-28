-- +goose Up
-- +goose ENVSUB ON

-- ============================================================================
-- eval_results_by_question: the same rows as eval_results, sorted by question,
-- for the recall read (ADR-189).
--
-- eval_results' sort key leads with the trace, which serves the trace drawer. A
-- dashboard widget or a run recalls one question over thousands of traces, and
-- on the trace-first key that read touches a granule for nearly every trace
-- asked: on a 50M-row tenant, 5,000 traces read 40M rows in 1.2 to 1.8 s. This
-- table sorts the same rows by (TenantId, QuestionHash, JudgeModel, TraceId), so
-- the same read touches only that question's granules: 280k rows in under 200 ms
-- cold. Recall reads it; everything else reads eval_results.
--
-- A table filled by a view rather than a projection: a ReplacingMergeTree takes
-- a projection only with deduplicate_merge_projection_mode set, and MODIFY
-- SETTING on an existing table fails on a server whose background pool is
-- smaller than the stock free-entry thresholds (a stock server on four cores).
--
-- The view fills it inside every insert into eval_results. Rows written before
-- this file are copied by the background step
-- instant-eval:fill-eval-results-by-question, which then marks the server
-- filled; until then recall also reads eval_results for the keys the copy
-- misses, so no text already judged is judged or billed again.
--
-- Same columns, engine, partition, TTL and retention category as eval_results,
-- so a result expires with its trace in both tables and retroactive retention
-- restamps both. The trace erasure deletes from both.
-- ============================================================================

-- +goose StatementBegin
CREATE TABLE IF NOT EXISTS ${CLICKHOUSE_DATABASE}.eval_results_by_question
(
    TenantId String CODEC(ZSTD(1)),
    TraceId String CODEC(ZSTD(1)),
    SpanId String DEFAULT '' CODEC(ZSTD(1)),
    QuestionHash String CODEC(ZSTD(1)),
    Question String CODEC(ZSTD(3)),
    Kind LowCardinality(String) CODEC(ZSTD(1)),
    JudgeModel LowCardinality(String) CODEC(ZSTD(1)),
    InputHash String DEFAULT '' CODEC(ZSTD(1)),
    JudgedColumn LowCardinality(String) DEFAULT '' CODEC(ZSTD(1)),
    KeyVersion UInt16 CODEC(ZSTD(1)),
    Source LowCardinality(String) CODEC(ZSTD(1)),
    SourceId String CODEC(ZSTD(1)),
    Status LowCardinality(String) CODEC(ZSTD(1)),
    Score Nullable(Float64) CODEC(ZSTD(1)),
    Label String DEFAULT '' CODEC(ZSTD(1)),
    Probability Nullable(Float64) CODEC(ZSTD(1)),
    Probabilities String DEFAULT '' CODEC(ZSTD(1)),
    Error String DEFAULT '' CODEC(ZSTD(1)),
    OccurredAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    JudgedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    UpdatedAt DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    `_retention_days` UInt16 DEFAULT 0 CODEC(Delta(2), ZSTD(1))
)
ENGINE = ${CLICKHOUSE_ENGINE_REPLACING_PREFIX:-ReplacingMergeTree(}UpdatedAt)
PARTITION BY toYearWeek(OccurredAt)
ORDER BY (TenantId, QuestionHash, JudgeModel, TraceId, SpanId, InputHash, JudgedColumn, SourceId, JudgedAt)
TTL IF(_retention_days > 0, toDateTime(OccurredAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE
SETTINGS index_granularity = 8192${CLICKHOUSE_STORAGE_POLICY_SETTING};
-- +goose StatementEnd

-- +goose StatementBegin
CREATE MATERIALIZED VIEW IF NOT EXISTS ${CLICKHOUSE_DATABASE}.eval_results_by_question_mv
TO ${CLICKHOUSE_DATABASE}.eval_results_by_question AS
SELECT
    TenantId, TraceId, SpanId, QuestionHash, Question, Kind, JudgeModel, InputHash,
    JudgedColumn, KeyVersion, Source, SourceId, Status, Score, Label, Probability,
    Probabilities, Error, OccurredAt, JudgedAt, UpdatedAt, _retention_days
FROM ${CLICKHOUSE_DATABASE}.eval_results;
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Down
-- +goose ENVSUB ON

-- Down migrations are intentionally commented out to prevent accidental data
-- loss. To roll back, uncomment and run manually. The previous release never
-- reads this table, so leaving it in place is a safe rollback.

-- +goose StatementBegin
-- DROP VIEW IF EXISTS ${CLICKHOUSE_DATABASE}.eval_results_by_question_mv;
-- +goose StatementEnd

-- +goose StatementBegin
-- DROP TABLE IF EXISTS ${CLICKHOUSE_DATABASE}.eval_results_by_question;
-- +goose StatementEnd

-- +goose ENVSUB OFF

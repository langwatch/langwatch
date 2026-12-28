-- +goose Up
-- +goose ENVSUB ON

-- Keep the original judge's fitting notice with a recalled monitor verdict.
-- Null means no recorded fitting evidence, including verdicts kept before this migration.
-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.eval_results
    ADD COLUMN IF NOT EXISTS InputOriginalTokens Nullable(UInt64),
    ADD COLUMN IF NOT EXISTS InputFittedTokens Nullable(UInt64);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.eval_results_by_question
    ADD COLUMN IF NOT EXISTS InputOriginalTokens Nullable(UInt64),
    ADD COLUMN IF NOT EXISTS InputFittedTokens Nullable(UInt64);
-- +goose StatementEnd

-- Update the insert trigger in place so concurrent inserts are not lost.
-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.eval_results_by_question_mv
MODIFY QUERY
SELECT
    TenantId, TraceId, SpanId, QuestionHash, Question, Kind, JudgeModel, InputHash,
    JudgedColumn, KeyVersion, Source, SourceId, Status, Score, Label, Probability,
    Probabilities, Error, OccurredAt, JudgedAt, UpdatedAt, _retention_days,
    InputOriginalTokens, InputFittedTokens
FROM ${CLICKHOUSE_DATABASE}.eval_results;
-- +goose StatementEnd

-- +goose ENVSUB OFF

-- +goose Down
-- Leave the nullable columns and view in place on rollback; older writers
-- omit them and older readers ignore them.
SELECT 1;

-- +goose Up
-- +goose ENVSUB ON

-- ============================================================================
-- coding_agent_sessions: each branch with the repository it was declared in.
--
--   GitBranchRepositories: one entry per (repository host, owner, name,
--                          branch) the session declared, first seen first and
--                          bounded. GitBranches (00077) keeps the names only.
--
-- A session's branches can span repositories: a subagent declares a branch in
-- another checkout, and the main thread can move between repositories. The
-- Sessions list looks each branch's pull requests up in this column's
-- repository, not the session's current one.
--
-- A row folded before this column carries the DEFAULT [], and the readers
-- look its branches up in the session's repository, as they always did.
-- GitBranches stays written, so an older image keeps reading what it reads.
--
-- DEFAULT [] for the same reason as 00077 and 00099: a variable-size column
-- added by ALTER is unmaterialised in every part written before it, and a read
-- of such a part without a default decodes garbage (Code 173 at read time,
-- Code 241 at merge time).
-- ============================================================================

-- +goose StatementBegin
ALTER TABLE ${CLICKHOUSE_DATABASE}.coding_agent_sessions
  ADD COLUMN IF NOT EXISTS GitBranchRepositories Array(Tuple(String, String, String, String)) DEFAULT [] CODEC(ZSTD(1));
-- +goose StatementEnd

-- +goose Down
-- IRREVERSIBLE: the rollback is a DROP COLUMN, which forgets which repository
-- each folded branch was declared in. `up` is idempotent (`ADD COLUMN IF NOT
-- EXISTS`), so `down` is deliberately a no-op.
--
-- To roll back, uncomment and run manually.
--
-- ALTER TABLE ${CLICKHOUSE_DATABASE}.coding_agent_sessions DROP COLUMN IF EXISTS GitBranchRepositories;

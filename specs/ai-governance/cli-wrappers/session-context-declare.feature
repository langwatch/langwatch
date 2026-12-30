# The agent-declared working context, `langwatch ingest context`
#
# Implementation:
#   sdks/typescript/src/cli/commands/ingestion/context.ts               (the declare command)
#   sdks/typescript/src/cli/utils/governance/codex-live-session.ts      (which codex session is live on this machine)
#   sdks/typescript/src/cli/utils/governance/codex-agents-md.ts         (the guidance block in ~/.codex/AGENTS.md)
#   sdks/typescript/src/cli/utils/governance/session-guidance.ts        (the one guidance text every channel carries)
#   plugins/langwatch/scripts/launch.mjs                                (the plugin hook that runs the guidance command)
#   sdks/typescript/src/cli/utils/governance/session-context-hooks.ts   (the raw-hooks guidance entry)
#   sdks/typescript/src/cli/utils/governance/telemetry-targets.ts       (logout removal)
#
# Related specs:
#   specs/ai-governance/cli-wrappers/session-context-hook.feature , the hooks that report context automatically
#   specs/coding-agent/session-git-context.feature , what the pipeline does with the record
#   specs/coding-agent/pull-request-linkage.feature , how branches become pull requests
#
# Motivation: the hooks report the directory the agent process runs in. That is
# correct until the agent works somewhere else: a claude session that only `cd`s
# inside its shell tool, or a codex agent that lives for weeks in a scratch
# directory and reviews one checkout after another. Codex records its directory
# once at session start and nothing moves it, so a standing agent reports no
# repository, no branch and no pull request, no matter how much it works.
#
# The command lets the agent declare its context itself: run from inside a
# checkout, it posts the same session-context record the hooks post, for the
# session the agent is running in. The guidance channels tell every session to
# run it when it switches repository or branch, so the agent does not need to
# be taught per machine.
#
# The record folds like any other session-context record: the platform appends
# each branch it sees, keeps the latest as the session's branch, and matches
# pull requests against all of them. The repository owner and name on the
# session row keep the first repository the session reported; a declaration for
# a second repository still lands its branch. After a declaration, the next
# automatic hook may re-post the process's own directory once before going
# quiet again; the fold appends, so this is expected and harmless.

Feature: Agent-declared session context

Rule: The agent can declare its working context itself

  @unit
  Scenario: Declaring inside a checkout posts repo, branch and worktree
    Given a resolvable coding-agent session
    When the declare command runs inside a git worktree with an origin remote
    Then one log record is posted carrying the session id
    And it carries the repository host, owner and name from the origin remote
    And it carries the current branch and the worktree name
    And the command prints one line naming what it declared

  @unit
  Scenario: A claude session is resolved from its own environment
    Given an environment where CLAUDECODE is set and CLAUDE_CODE_SESSION_ID names a session
    When the declare command runs with no flags
    Then the record declares claude_code with that session id

  @unit
  Scenario: A codex session is resolved from the one active rollout
    Given no claude environment and a codex rollout active within the last fifteen minutes
    When the declare command runs with no flags
    Then the record declares codex with the session id of that rollout

  @unit
  Scenario: A codex launched inside a claude session declares for the claude session
    Given an environment where CLAUDECODE is set
    And a codex rollout active within the last fifteen minutes
    When the declare command runs with no flags
    Then the record declares claude_code, not codex

  @unit
  Scenario: Explicit flags override every resolution
    Given an environment where CLAUDECODE is set
    When the declare command runs with an explicit agent and session id
    Then the record declares exactly that agent and session id

  # Codex holds its rollout transcript open for the whole session and spawns
  # the shell that runs the command, so the session asking is identifiable by
  # construction. The first ancestor process holding a rollout open is it.
  # The identifying property is the open rollout, not the process name.
  @unit
  Scenario: The invoking codex session is resolved from the ancestor process that holds the rollout open
    Given the command runs under a codex process that holds its rollout open
    And another codex session wrote its rollout more recently
    When the declare command runs with no flags
    Then the record declares codex with the session id of the ancestor's rollout

  # Any process can hold a file named like a rollout open. Only codex writes
  # one into its sessions tree, so the name alone establishes nothing.
  @unit
  Scenario: A rollout-shaped file outside the codex sessions tree names no session
    Given an ancestor process holds a file named like a rollout, outside the codex sessions tree
    When the declare command runs with no flags
    Then that file names no session and resolution continues past it

  # The process tree cannot always be read: a restrictive sandbox, a platform
  # without the tools, or a command run outside any codex process at all.
  @unit
  Scenario: Ancestor resolution unavailable falls back to recent-rollout inference
    Given no ancestor process holds a codex rollout open
    When the declare command runs with no flags
    Then the session is inferred from the recently written rollouts instead

  # Nothing on disk says which of two simultaneously active sessions spawned
  # the process running the command, so it names neither. A session mid-turn
  # wrote its rollout seconds ago, which is what tells a second running
  # session apart from a session that ended when codex was restarted.
  @unit
  Scenario: Two simultaneously active codex sessions declare nothing
    Given two codex rollouts each written within the last minute
    When the declare command runs with no flags
    Then nothing is posted
    And the command prints one line saying to name the session with the flags
    And the exit code is zero

  @unit
  Scenario: The session in the middle of a turn wins over an idle one
    Given one codex rollout written within the last minute
    And other codex rollouts written earlier inside the fifteen minute window
    When the declare command runs with no flags
    Then the record declares codex with the session id of the rollout written within the last minute

  @unit
  Scenario: A codex restart still resolves without flags
    Given the rollout of a session that ended on restart, still inside the window
    And the rollout of the running session, written within the last minute
    When the declare command runs with no flags
    Then the record declares codex with the session id of the running session

  @unit
  Scenario: Explicit flags name a session while two are active
    Given two codex rollouts each written within the last minute
    When the declare command runs with an explicit agent and session id
    Then the record declares exactly that agent and session id

  @unit
  Scenario: A stale rollout does not resolve
    Given only a codex rollout last written before the window
    When the declare command runs with no flags
    Then nothing is posted
    And the command prints one line saying no live session was found and how to pass one
    And the exit code is zero

  @unit
  Scenario: Outside a git repository nothing is posted
    Given a resolvable coding-agent session
    When the declare command runs in a directory that is not a git repository
    Then nothing is posted
    And the command prints one line saying there is no repository here
    And the exit code is zero

  @unit
  Scenario: A detached HEAD declares the repository without a branch
    Given a resolvable coding-agent session
    When the declare command runs inside a checkout with a detached HEAD
    Then the record carries the repository identity and no branch

  # A tool pinned with `langwatch instrument <tool> --key/--project` has no
  # personal ingest key to fall back on, so a declaration that read only the
  # personal path had nowhere to go. The pin, and the endpoint it carries,
  # decide where the declaration lands, exactly as they do for the hooks.

  @unit
  Scenario: A pinned tool declares to the project it is pinned to
    Given a resolvable coding-agent session and a tool pinned to a project key
    When the declare command runs inside a git worktree with an origin remote
    Then the record is posted to the pinned endpoint
    And it is authorized with the pinned key

  @unit
  Scenario: Without telemetry configuration nothing is posted
    Given a resolvable coding-agent session and a CLI that is not signed in
    When the declare command runs without an OTLP endpoint in the environment
    Then nothing is posted
    And the command prints one line saying telemetry is not configured
    And the exit code is zero

  @unit
  Scenario: A declaration and a hook for the same context post once between them
    Given a session whose context the hook already posted
    When the declare command runs in the same checkout for the same session
    Then nothing is posted
    And a declaration delivered at once says the context was already declared

  @unit
  Scenario: A live traceparent rides the record
    Given an environment carrying a traceparent
    When the declare command posts a record
    Then the record carries that trace and span id

  @unit
  Scenario: A failed post does not record the fingerprint
    Given a collector that refuses the post
    When the declare command runs
    Then the fingerprint is not written
    And the exit code is zero

  # Under codex's default sandbox the agent's shell has no network, so the
  # command can never deliver from there and retrying inside the sandbox is
  # worthless. The session report can: codex spawns its notify program from
  # its own process, outside the sandbox, and the claude hooks run outside it
  # too. So a declaration that cannot be sent waits for a seam that can.
  @unit
  Scenario: A declaration that cannot be delivered is queued, not lost
    Given a collector the declare command cannot reach
    When the declare command runs
    Then nothing is posted
    And the declaration is queued for the next session report
    And the fingerprint is not written
    And a declaration delivered at once says the declaration is queued
    And the exit code is zero

  @unit
  Scenario: A declaration that cannot be delivered does not hold the agent's shell
    Given a collector the declare command cannot reach, its connection attempt still open
    When the declaration has been queued
    Then the command ends itself with exit code zero after its one line

  # Codex's sandbox refuses every write under the home directory, including
  # into a directory that already exists, and allows the temp directory. The
  # queue has to reach wherever the agent is allowed to write, or it is empty
  # in exactly the case it exists for.
  @unit
  Scenario: A sandboxed declaration is queued where the sandbox allows
    Given a shell that cannot write the state directory
    When the declare command queues a declaration
    Then it is queued in the temp directory instead
    And the next session report still finds and sends it

  @unit
  Scenario: A successful declaration queues nothing
    Given a collector that accepts the post
    When the declare command runs
    Then nothing is left queued

  @unit
  Scenario: The next session report sends the queued declaration
    Given a declaration queued for a session
    When that session next reports its context
    Then the queued declaration is posted
    And the fingerprint records the declared context
    And nothing is left queued

  # The seam reports the directory its own process runs in, which is the one
  # the declaration exists to correct, so the declared context has to be the
  # last record written or the session keeps the seam's branch.
  @unit
  Scenario: The queued declaration is the session's latest branch
    Given a declaration queued for a session working in another checkout
    When that session next reports its context
    Then the seam posts its own directory first
    And the queued declaration is posted after it

  @unit
  Scenario: An expired queued declaration is dropped without posting
    Given a declaration queued more than an hour ago
    When that session next reports its context
    Then the queued declaration is not posted
    And it is removed from the queue

  @unit
  Scenario: A queued declaration survives a failed send
    Given a declaration queued for a session
    And a collector the session report cannot reach either
    When that session next reports its context
    Then the declaration stays queued for the next turn

  # Each send to a collector that does not answer waits for its deadline, and
  # the hook has seven seconds of the agent's ten. Once one send in a report
  # got no answer, the rest would only spend the budget on the same silence.
  @unit
  Scenario: A report that cannot reach the collector sends no queued declarations
    Given declarations queued for several sessions
    And a collector the session report cannot reach
    When a session reports its context
    Then the queued declarations are not sent
    And they all stay queued for the next turn

  @unit
  Scenario: A drain stops at the first queued declaration the collector does not answer
    Given declarations queued for several sessions
    And a collector that stops answering after the first send
    When the queue drains
    Then nothing is sent after the send that got no answer
    And every declaration not delivered stays queued

  @unit
  Scenario: The queue drains once the collector answers again
    Given declarations queued for several sessions while the collector could not be reached
    And a collector that answers again
    When a session reports its context
    Then every queued declaration is posted
    And nothing is left queued

Rule: A Claude Code subagent declares for itself

  # A subagent shares its parent's session id and its shell carries nothing
  # that names the subagent. Inside Claude Code the declaration prints a
  # reference and waits; the PostToolUse hook of the Bash call that ran it,
  # which carries that call's agent_id and output, records exactly the
  # references in its own output (PostToolUseFailure when a later step
  # failed). A fallback records a declaration no hook took, for the main
  # thread, once the Bash call has ended (an interrupted call fires no hook).
  # Design: langwatch/tasks#1452.

  @unit
  Scenario: A subagent's declaration is recorded by the call that ran it
    Given a subagent runs the declaration in a Bash call
    When the declaration runs
    Then nothing is posted yet
    When that call's PostToolUse hook runs with the declaration's output
    Then the posted record carries that subagent's agent_id

  @unit
  Scenario: A main-thread declaration names no subagent
    Given the main thread runs the declaration in a Bash call
    When that call's PostToolUse hook runs with the declaration's output
    Then the posted record carries no agent_id

  @unit
  Scenario: Overlapping subagent calls each keep their own declaration
    Given two subagents each run a declaration before either call ends
    When each call's PostToolUse hook runs, in the opposite order
    Then each posted record carries the agent_id of the subagent that ran it

  @unit
  Scenario: Every declaration in one Bash call names the subagent
    Given a subagent chains two declarations in one Bash call
    When that call's PostToolUse hook runs
    Then both declarations are posted with that subagent's agent_id

  @unit
  Scenario: A rejected declaration leaves nothing for the next one
    Given a subagent's declaration call was rejected before it ran
    When the main thread then runs a declaration
    Then the main thread's record carries no agent_id

  @unit
  Scenario: A declaration no hook attributes is recorded for the main thread
    Given a declaration whose Bash call never fires a PostToolUse hook
    When the settle wait ends
    Then the declaration is posted with no agent_id

  @unit
  Scenario: A declaration the hook and the settle wait both reach posts once
    Given a declaration recorded by its call's PostToolUse hook
    When the settle wait ends
    Then nothing more is posted

  @unit
  Scenario: A held declaration is sent where the declaring command would have sent it
    Given a declaration run with its own telemetry endpoint
    When its call's PostToolUse hook runs with a different endpoint
    Then the declaration is posted to the endpoint the declaration resolved

  @unit
  Scenario: A held declaration is sent even when the fallback finds no telemetry configured
    Given a declaration no hook attributes
    When the settle wait ends in an environment with no telemetry configured
    Then the declaration is posted to the endpoint the declaration resolved

  @unit
  Scenario: The fallback waits for a Bash call that is still running
    Given a declaration whose Bash call keeps running past the settle wait
    When the call ends and its PostToolUse hook runs
    Then the declaration is posted once, with the subagent's agent_id

  @unit
  Scenario: Only the call that ran the declaration records it
    Given a declaration whose output a later Bash call prints
    When the later call's PostToolUse hook runs
    Then nothing is posted for it

  @unit
  Scenario: A declaration the hook was sending when it was cut off keeps its subagent
    Given a subagent's call hook that claimed a declaration and never finished sending it
    When the settle wait ends
    Then the declaration is posted with that subagent's agent_id

  @unit
  Scenario: A fallback that cannot start does not break the declaration
    Given the fallback process cannot be started
    When the declaration starts it
    Then the failure is handled and the declaration stays for its call's hook

  @unit
  Scenario: A plugin that still sends PreToolUse posts nothing before the call
    Given a plugin from before PostToolUse attribution
    When its PreToolUse hook runs for a declaration
    Then nothing is posted

  @unit
  Scenario: The fallback is this CLI run again on the settle path
    Given a declaration held for its call's hook
    When the declaration starts its fallback
    Then the fallback runs the hidden settle command with the ref, the session and the Bash call
    And that command reaches the settle path with the same values

  @unit
  Scenario: A declaration in a Bash call that fails afterwards still names the subagent
    Given a subagent's Bash call that declares and then fails
    When Claude Code fires PostToolUseFailure with the call's output
    Then the declaration is posted with that subagent's agent_id

  @unit
  Scenario: A subagent's declaration does not silence the main thread's
    Given the main thread declared its context
    When a subagent declares the same context
    Then the subagent's declaration is posted too, under its own fingerprint

Rule: The agent is told when to declare

  The guidance is one short text with one source in the code, injected through
  each agent's own always-loaded channel: the claude plugin's SessionStart
  hook, the raw settings hooks for a claude without plugin support, and the
  global AGENTS.md for codex, which has no plugin system.

  @unit
  Scenario: Instrumenting codex installs the guidance block idempotently
    Given a codex home whose AGENTS.md has no LangWatch block
    When the codex guidance is asserted twice
    Then AGENTS.md carries exactly one LangWatch block
    And the block names the declare command

  # A login walks every tool's persisted wiring and skips the pinned ones,
  # because a pin is deliberate scope and a login must not re-point it at the
  # personal path. The guidance names no endpoint and no key, so it was being
  # withheld for a reason that does not apply to it: a background agent pinned
  # to a project, which is the case that most needs to declare the checkout it
  # moved to, was the one never told to.

  @unit
  Scenario: A codex pinned to a project still gets the guidance on login
    Given a codex wired for telemetry and pinned to a project key
    And an AGENTS.md with no LangWatch block
    When a new login refreshes the telemetry wiring
    Then AGENTS.md carries the guidance block
    And the pinned codex wiring is left as it was

  @unit
  Scenario: User content in AGENTS.md survives install and removal untouched
    Given an AGENTS.md with the user's own instructions
    When the guidance is installed and then removed
    Then the user's content is byte for byte what it was

  @unit
  Scenario: Logout removes exactly the LangWatch AGENTS.md block
    Given an AGENTS.md carrying the LangWatch block and user content
    When logout removes the telemetry targets
    Then the block is gone and the user's content remains

  @unit
  Scenario: An AGENTS.md we created and emptied is removed entirely
    Given an AGENTS.md that holds only the LangWatch block
    When the guidance is removed
    Then the file is gone

  @integration
  Scenario: The plugin's guidance hook emits the guidance as session context
    When the plugin's launcher runs the session guidance hook against the installed CLI
    Then stdout is one JSON object whose additionalContext carries the guidance
    And the exit code is zero

  @unit
  Scenario: The raw claude hooks carry the guidance entry
    Given a settings file without the LangWatch hooks
    When the claude_code session hooks are installed
    Then a SessionStart entry runs the guidance command
    And logout removes it with the other LangWatch entries

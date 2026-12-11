# ADR-233: One saved Langy session per scope, resumed when work arrives

**Date:** 2026-12-11

**Status:** Proposed

> One line: a scope's team Langy is **one saved pi session**, not a process kept alive. Any
> work for the scope (a message in any team conversation, a feed press, a scheduled run) resumes
> that session in a worker. It compacts near 350K tokens and hands each task to a subagent,
> because its system prompt says so. How it starts a subagent is left open.

## Context

[ADR-232](./232-team-langy.md) gives each scope one Langy that every team conversation shares.
The Langy agent service runs one Langy per conversation today:

- **One worker per conversation.** `Pool` in `services/langyagent/app/workerpool/pool.go` keys
  its registry (`workers`) and its first-turn dedupe (`spawnLocks`) by `conversationID`. The
  worker's kernel UID is derived from the same id (`workerUIDFor`, ADR-033).
- **Workers are reaped.** `reapIdle` retires a worker idle for `LANGY_WORKER_IDLE_MS` (10 minutes
  by default) or older than `LANGY_WORKER_MAX_AGE_MS` (5 hours), and at capacity `acquire` evicts
  the least recently active idle worker. Capacity is `LANGY_MAX_WORKERS`.
- **The session already outlives its worker, briefly.** `provisionSessionDir` in
  `services/langyagent/adapters/pi/spawn.go` stages the conversation's pi session in
  `SESSIONS_ROOT/.pi-sessions/<conversationId>` (the path comes from the `Pool` method
  `piSessionDir` in `pool.go`), outside the worker home, so a
  respawned worker resumes the same pi session and the provider's cached prompt prefix. A stash
  with no live worker is swept after 24 hours (`sessionStashTTL`).
- **A restart loses every session.** `New` calls `wipeSessionsRoot` at boot, which empties
  `SESSIONS_ROOT` (an `emptyDir` in the pod) so no plaintext credentials or clones survive a crash.
  The chart pins one replica (ADR-047).
- **There is no subagent support** in the Langy agent service today, and the worker config
  (`workerConfig` in `spawn.go`) sets no compaction threshold.

## Decision

1. **The unit is a saved session, not a live process.** A scope's team Langy is one pi session
   saved per scope. Workers still start on demand and are still reaped when idle; what lasts is
   the session. When work arrives for any team conversation in the scope, the pool resumes the
   scope's session in a worker, exactly as it resumes a conversation's stash today.
2. **Team turns are keyed by scope; private turns by conversation.** For a team turn the pool's
   registry, spawn lock and session directory are keyed by the scope. A private conversation keeps
   one session of its own, as today. A team session is never resumed for a private turn, and a
   private session never for a team turn.
3. **Several conversations queue into one session.** Every message into the agent names its
   conversation and its author, and every reply is routed back to the conversation it answers. The
   scope's session takes one turn at a time; turns from other conversations of the scope wait in
   the queue that already holds messages sent while Langy is busy.
4. **The session is saved outside the worker pod.** A restart, or another replica, resumes it
   instead of starting cold. Where it is kept, and how credentials are removed from it before it
   is saved, is decided by the PR that builds it; until then the boot wipe stays.
5. **It compacts near 350K tokens.** The pi worker config sets compaction at about 350K tokens
   of context, and the session keeps working after it. The figure comes from a product owner's own
   research and has not been measured on Langy; a scenario that checks memory across team
   conversations before and after compaction is the test of it.
6. **It delegates through its system prompt.** The scope's Langy hands every task to a subagent,
   and sends follow-up work to the subagent already on that task. This is an instruction in the
   system prompt, checked by scenario tests. Its tools are not restricted: the product rule is
   Langy's judgement, not a hard limit.

### Left open: how a subagent is started

- **Option A: the harness's own mechanism.** The subagent runs inside the scope's worker,
  through pi (its own support or an extension). It shares the worker's UID, home, egress rules
  and key, so nothing new crosses the ADR-033 boundary. It also shares the worker's lifetime and
  capacity slot, and a long task holds the scope's worker busy.
- **Option B: a delegate tool.** Langy calls a tool that asks the manager for a separate worker,
  with its own UID, home, key and pi session, and gets the result back as the tool's answer. Each
  subagent is isolated and reaped on its own, and can run on a narrower key. It costs a worker
  slot per subagent, a new tool and protocol between workers, and a decision on how the subagent's
  session is saved.

The PR that builds delegation picks one and amends this record.

## Rationale / Trade-offs

Keeping one process alive per scope would hold a worker slot and its memory for every active
project, around the clock, and would still die on a restart. A saved session costs disk at rest
and a resume when work arrives, and the code already resumes a stash today. The price is a cold
start on the first turn after a long pause, and a provider cache that may have expired by then.

Queueing every conversation of a scope into one session (decision 3) has a cost: the session
takes one turn at a time, so a long team turn or a scheduled run holds up every other team
conversation in the scope until it finishes. Delegation (decision 6) keeps the turns that hold
the session short; private conversations are not held up, since each keeps its own session.

One session per scope means one context that grows with every team conversation. Compaction
keeps it bounded, and delegation keeps it small: subagents carry the tool output and the scope's
session carries the conversations and the results. Relying on the system prompt rather than
removing tools keeps Langy able to answer a quick question itself; the scenarios show whether it
delegates when it should.

One session per scope also carries what any turn read into every later team turn. Trace text
holds content from the customer's own end users, so an instruction planted there and read by a
scheduled run or a team turn stays in the scope's session, and compaction can carry it forward;
a later team turn on the write-capable team key could act on it, and so could a scheduled run.
[ADR-232](./232-team-langy.md) decision 18 proposes keeping scheduled runs to reads, so that none
acts on it unwatched. Either way, what is left is bounded by the team key's write set inside its
project; ADR-232, decision 18, records it.

## Consequences

- `Pool` changes its key for team turns from conversation to scope: the registry, `spawnLocks`,
  the UID derivation and `piSessionDir`. Private turns are unchanged.
- The turn protocol (`services/langyagent/adapters/pi/protocol.go`, `reader.go`) and the turn
  wire contract carry the conversation and the author on every message and reply.
- `wipeSessionsRoot` and `sessionStashTTL` no longer bound a team session once it is saved
  outside the pod. The saved session holds the content of every team conversation in the scope,
  so its storage, retention and deletion follow the conversations' own.
- A second replica can resume a saved session, but two replicas must never run the same scope's
  session at once; the one-replica pin in ADR-047 stays until something guarantees that.
- A Project dashboard's team conversation is one of its project's team conversations and runs on
  the project's key ([ADR-232](./232-team-langy.md), decision 4), so it shares the project's
  session. A dashboard at a higher scope has private chats, which keep one session each.
- `workerConfig` gains a compaction setting.
- The system prompt template (`services/langyagent/internal/assets`) gains the delegation rule,
  and scenario tests check it.
- No product code changes in this PR.

### Open questions

1. **Subagents:** Option A or Option B, above.

## References

- Related ADRs: [ADR-033](./033-langy-worker-network-isolation-under-gvisor.md) (worker
  isolation), [ADR-047](./047-langy-foundations.md) (one replica, durability),
  [ADR-048](./048-langy-shutdown-handoff.md) (shutdown handoff), [ADR-232](./232-team-langy.md).
- Code: `services/langyagent/app/workerpool/pool.go`,
  `services/langyagent/app/workerpool/sessionsroot.go`, `services/langyagent/adapters/pi/spawn.go`.
- Specs: `specs/langy/team-conversation.feature`.

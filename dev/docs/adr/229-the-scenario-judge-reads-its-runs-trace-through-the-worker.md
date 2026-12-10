# ADR-229: The scenario judge reads its own run's trace through the worker

**Date:** 2026-12-10

**Status:** Proposed

**Supersedes:** ADR-228 (a scenario run key reads its own run's restricted content), proposed
in PR 10476 and not merged.

> One line: on platform runs against **http and connected** agents, the judge's trace reads go
> over the child's **IPC channel** to the worker, which reads **one pinned trace** in the run's
> own project as **Admins** see it. No API key can read restricted content.

## Context

- The scenario judge reads the agent's spans back with the SDK's `RemoteTraceFetcher`, which
  calls `GET {endpoint}/api/trace/{id}` with the run's minted key. A key reads restricted content
  as the public (ADR-208), so on a project that restricts content the judge judged redacted text.
- ADR-228 answered this with a key per run, bound on its row, and an ingest mark the read
  matched. That adds a migration, a mark every ingest path must carry, and a key that reads
  restricted content for an hour.
- The worker already spawns the child and holds an IPC channel for voice children.

## Decision

1. **IPC for http and connected children.** The worker opens an IPC slot for these targets as it
   does for voice. Code, workflow, prompt, voice and connector targets are unchanged, as are SDK
   runs on a customer's machine and the Go runner.
2. **A placeholder endpoint in the child.** The run config's LangWatch endpoint becomes
   `http://judge-trace.invalid`. The child replaces the global `fetch`: `GET /api/trace/{id}` at
   that origin is sent to the worker, `/api/traces/settle-settings` is answered 404 (the run
   already carries its wait settings), and any other path at that origin, such as the evaluators
   API, goes to the real endpoint. Every other request is untouched.
3. **One pinned trace per run.** Before the first call of any agent in the run, the child sends
   the trace id of the active span (the SDK's run root). The worker accepts the first pin only,
   and only while the project holds no trace with that id; a later pin, a pin of an existing id,
   and a read of any other id are refused. The scenario contract holds the messages.
4. **The worker's read.** `ScenarioJudgeTraceReadService` calls
   `TraceApi.readOrderedSpansForTrace` for the pinned id in the run's project, which reads by
   tenant and that one trace id and never follows a link, parent or thread. It answers
   `{ spans }`, the shape `/api/trace/:id` answers with.
5. **Protections as Admins see them.** `TraceApi.resolveAdminProtections` opens a restricted
   category where Admins or all members are its audience. Content restricted to no one, or to
   another role or group only, and custom attribute rules stay hidden.

## Rationale / Trade-offs

The worker cannot choose the trace id up front: the SDK starts its run root itself and takes no
id, and forcing one would need a parent span that does not exist or a replaced id generator in a
provider the SDK builds. So the child pins once, and the worker makes the pin safe on its own
terms. The id comes from the SDK's in-process span context, before any agent has answered and
before any span of the trace has ended and been exported. Refusing an id that already exists
means even a child that pinned a foreign id could only read a trace started after the pin, which
is to say one whose content passed through the run. Nothing reads restricted content by key.

The cost is a fail-closed edge: if the existence check fails, or a span of the run lands before
the pin, the judge reads nothing remote, as it did before platform judging read traces at all.

## Consequences

- Judges on projects that restrict trace content see the content they judge, with no setting.
- The run key's `traces:view` stays: the Go runner and SDK runs elsewhere still read with it.
- A new remote-read path in the child must go through the placeholder, or it reads by key.

## References

- ADR-097 (remote-trace judging), ADR-208 (a privacy rule may name API keys)
- `specs/scenarios/judge-reads-own-run-trace.feature`

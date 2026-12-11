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
   exactly that parsed origin is sent to the worker, the SDK's three evaluator calls
   (`GET /api/evaluations/list`, `GET /api/evaluators/{id}` and
   `POST /api/evaluations/{ref}/evaluate`) go to the real endpoint, and anything else at that
   origin, `/api/traces/settle-settings` included (the run already carries its wait settings), is
   answered 404. Every other request is untouched.
3. **One pinned trace per run.** Before the first call of any agent in the run, the child sends
   the trace id of the active span (the SDK's run root). The worker accepts the first pin only,
   and only while the project holds no trace with that id; a later pin, a pin of an existing id,
   and a read of any other id are refused. A child may have at most 2 reads in flight, and one
   read a second (plus a margin) in each window of the longest verdict wait, 330s; past either it
   is answered 429. The window, not the run, bounds the count, since a run may hold many
   verdicts. The scenario contract holds the messages and limits.
4. **The worker's read.** `ScenarioJudgeTraceReadService` calls
   `TraceApi.readOrderedSpansForTrace` for the pinned id in the run's project, which reads by
   tenant and that one trace id and never follows a link, parent or thread. It answers
   `{ spans }`, the shape `/api/trace/:id` answers with, capped at 10,000 spans (the store's own
   per-trace cap). Before the read the worker counts the trace's distinct stored spans
   (`TraceApi.findTracePresence`); spans only arrive, so a read can only outgrow that count. A
   larger trace, a read short of the count, or one reaching the cap past it, is answered 413.
   Other readers are unchanged.
5. **Protections as Admins see them.** `TraceApi.resolveAdminProtections` opens a restricted
   category where Admins or all members are its audience. Content restricted to no one, or to
   another role or group only, and custom attribute rules stay hidden. System instructions and
   tool calls ride inside the conversation in many formats, so while either is hidden from the
   judge, its view hides input and output too (`turnSafeTraceProtections`, the rule grading uses), failing closed: the
   trace read answers its redacted placeholder for every span's input, output and conversation
   attributes. Other readers of the trace are unchanged.

## Rationale / Trade-offs

The worker cannot choose the trace id up front: the SDK starts its run root itself and takes no
id, and forcing one would need a parent span that does not exist or a replaced id generator in a
provider the SDK builds. So the child pins once, and the worker makes the pin safe on its own
terms. The id comes from the SDK's in-process span context, before any agent has answered and
before any span of the trace has ended and been exported. The worker accepts the pin only when
neither a trace summary nor any stored span exists yet for that id. Both lag ingest, so this is
defence in depth rather than a proof of freshness. The trust assumption is that only platform
SDK code runs in the child: it alone pins, and the worker answers reads for that one id alone.

The judge sees with Admin visibility, so its verdict text can quote Admin-only content to
whoever started the run. That is by design: the run's author already chose what the judge
weighs, and the verdict is the judge's own reading of the evidence.

The cost is a fail-closed edge: if the existence check fails, or a span of the run lands before
the pin, the judge reads nothing remote, as it did before platform judging read traces at all.

## Consequences

- Judges on projects that restrict trace content see the content they judge, with no setting.
- The run key's `traces:view` stays: the Go runner and SDK runs elsewhere still read with it.
- A new remote-read path in the child must go through the placeholder, or it reads by key.
- Follow-up: the child still holds `LANGWATCH_API_KEY` (`apps/scenario-child/src/config.ts`),
  as it did before this decision, for telemetry and the evaluator calls; narrowing it is separate
  work.

## References

- ADR-097 (remote-trace judging), ADR-208 (a privacy rule may name API keys)
- `specs/scenarios/judge-reads-own-run-trace.feature`

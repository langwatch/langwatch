# ADR-228: A scenario run's key reads its own run's restricted trace content

**Date:** 2026-12-09

**Status:** Accepted

> One line: a scenario run's minted key reads restricted trace content **as Admins do**, but
> only on a trace carrying **its own run's ingest mark**, and only for a run against an **http or
> connected** agent. No new role, permission or audience.

## Context

- A scenario judge reads the agent's traces back over `GET /api/trace/:id` with the run's minted
  key. A key reads restricted content as the public (ADR-208), so on a project that restricts
  trace content the judge saw `[REDACTED]` and judged blind.
- The trace already names a run in `scenario.run_id`, but any sender writes that attribute, as
  it writes labels, origin and metadata (`trace-origin-hoisting.ts`). A key holder who knows a
  trace id can add a span to that trace. A match on anything a sender writes opens any trace.
- Run keys were shared per (person, starting key, project, permissions) and recorded no run, so
  "the run's own key" did not exist: two runs by one person held one key.

## Decision

1. **One key per scenario run, bound on its row.** `mintRunKey` takes `scenarioRun: { runId,
targetType }`. A scenario run's key is never shared with another run or with a mint that names
   no run, and its `ApiKey` row records `scenarioRunId` and `scenarioRunTargetType`. Only a
   system-managed key can carry the binding: a create for any other key drops it.
   `ApiKeyApi.findScenarioRunBinding` answers it by key id.
2. **Ingest marks the run's own spans.** The OTLP door resolves the key; when it is bound to a
   run, every span of the export gets `langwatch.reserved.scenario_run_id` set to that run. The
   record-span command strips every sender's `langwatch.reserved.*` value from span, event,
   link and resource attributes first, so no sender can write the mark, and a peer calling
   `TraceApi.recordSpan` cannot pass one. The collector door marks nothing. The mark rides up to
   the trace summary like `scenario.run_id`, first writer wins.
3. **The read opens only the one trace it names.** `resolveForApiKey` takes the trace id of a
   single-trace read (`/api/trace/:id`, `/api/traces/:id`, its transcript). When content would
   be hidden, it asks the key's binding and the trace summary's mark; on a match with an http or
   connected target, each category reads as Admins see it. Content restricted to no one, custom
   attribute rules, lists and searches are unchanged. A lookup that throws is logged and answers
   no.

## Rationale / Trade-offs

Both sides rest on what LangWatch sets: the key's binding is written by the mint, and the mark
is written by ingest from the authenticated key after stripping the sender's copy. Code and
workflow targets are excluded because their run key is forwarded to the engine as
`workflow.api_key`, where user code can hold it and mark any trace it knows the id of; they do
not fetch remote traces for the judge anyway. For http and connected targets the key stays in
the scenario child.

The residual risk: a holder of an http run's key can still add a span to a trace whose id it
knows, and if that trace had no mark yet, read it for the key's life (at most an hour). Only the
scenario child holds that key. Per-run keys mean one key row per run; the existing sweep retires
them.

## Consequences

- A judge sees the content it is judging on projects that restrict it, with no setting to turn.
- `ApiKey` gains two nullable columns (`20261209130002_api_key_scenario_run_binding`).
- Any future way of sending spans with a run key must pass the door's resolved run, or its spans
  simply stay unmarked (redacted), which is the safe side.

## References

- ADR-208 (a privacy rule may name API keys), ADR-201 §4 (verified marks)
- `modules/trace/specs/scenario-run-own-trace-content.feature`
- `modules/api-key/specs/scenario-run-key-binding.feature`

# ADR-235: An online evaluation is defined by a LangWatchQL query

**Date:** 2026-12-12

**Status:** Proposed

> One line: a monitor stores one LangWatchQL statement over `traces` as its query, plus a level,
> an end rule, a schedule and a daily cap. Analytics describes the statement; the monitor module
> derives a match plan from the description and stores it beside the query. Behind
> `release_online_evaluations_foundations`, expand only.

## Context

A monitor picks the traces it judges with `preconditions`, a fixed list of field, rule and value
triples, and runs at `trace` or `thread` level. That list cannot say "conversations on the web
channel whose last answer failed evaluator A", cannot run on a schedule over a window, and has no
spend limit. LangWatchQL already reads traces, spans and evaluations with the platform's
permission and tenancy rules, and the analytics module owns its parser and validator.

Matching must stay cheap on the arriving trace. Most filters (an attribute, a model, a trace
field, text in the captured input) can be checked on the trace as it lands. Others (a span
subquery, another evaluation's result) read more of the same trace. Anything the vocabulary does
not recognise must still run, but not on every arriving trace.

## Decision

1. **The query is a statement string.** `Monitor.query` holds one `SELECT ... FROM traces WHERE
...` statement. Its aliased selections become the variables the evaluator reads.
2. **Analytics describes, monitor decides.** `AnalyticsApi.describeLangWatchQLStatement` validates
   the statement with the project's protections and returns the view, the top-level AND chain of
   the WHERE as conditions (text plus an expression tree), the selections, the parameters and
   whether it has a LIMIT, or the issues that refuse it. No other module parses SQL.
3. **The vocabulary lives in the monitor contract.** `recogniseMonitorCondition` names each
   condition (`attribute`, `trace_field`, `model`, `text_contains`, `span`, `evaluation`,
   `period`, or `custom`) and what it reads. `deriveMonitorMatchPlan` decides where each runs: on
   the arriving trace at trace level, on a one-minute micro-batch when any condition is custom,
   on the conversation at conversation level, on the window at batch level. An evaluation
   condition names the monitor it depends on.
4. **Matching reads at match time.** The plan never asks for denormalised columns on traces. A
   span or evaluation condition reads the matched trace's rows, bounded by tenant and trace id.
5. **Levels.** `trace`, `conversation`, `batch`. `conversation` is stored as `thread`, so the
   evaluation runtime of this and the previous release keeps treating it as a thread monitor;
   readers see `thread` too, the level the online evaluation drawer knows. A batch monitor needs a schedule and a query, and is
   left out of the monitors run on each message.
6. **End rule.** At conversation level only: `onEndedAttribute` (the
   `langwatch.conversation.ended` attribute), an optional condition over traces, and quiet
   minutes, which also set `threadIdleTimeout` when the caller does not.
7. **Expand only.** Five nullable columns on `Monitor` (`query`, `endRule`, `schedule`,
   `dailyCapUsd`, `matchPlan`), added in one re-runnable statement. A monitor without them runs
   as before. A stored JSON shape this release cannot read is read as unset.
8. **Flag.** Without `release_online_evaluations_foundations` reads omit the fields and show the
   stored level, and a write that sends any of them is refused with `query_fields_unavailable`.
   Every refusal is a 422 `validation_error` whose `meta.issues` lists each issue with its field.

## Rationale / Trade-offs

Storing the statement rather than a structured filter keeps one language for dashboards, Langy
and online evaluations, and lets the editor show plain-word rows for the vocabulary and raw SQL
for the rest. Deriving and storing the plan at write time means the runtime never parses, and a
plan version lets a later release re-derive it. The cost is that the stored plan can go stale if
the vocabulary changes; the version field is how a later release finds those.

## Consequences

- ADR-239 applies a trace-level plan at runtime; other levels still run on their preconditions.
- A rollback to a release without these columns keeps working, but would run a batch monitor as a
  trace monitor: enable batch only once the runtime that schedules it has shipped.
- Replicated monitors copy the query fields with the rest of the row.

## References

- Spec: `modules/monitor/specs/monitor-query.feature`,
  `modules/analytics/specs/lwql-statement-description.feature`

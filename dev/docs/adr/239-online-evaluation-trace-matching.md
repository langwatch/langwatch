# ADR-239: A trace-level match plan is checked in the trace filter language at preparation

**Date:** 2026-12-12

**Status:** Proposed

> One line: each vocabulary condition of a trace-level match plan is stored as a filter in the
> trace filter language; behind `release_online_evaluations_editor` the evaluation runtime checks
> the joined filter on the settled trace through `TraceApi.matchesFilterQuery`, reading spans and
> results of that one trace only when the plan needs them. Plan version 2.

## Context

ADR-235 stores a match plan beside each monitor's query, but the runtime still runs on the
monitor's preconditions. A streaming plan has to be checked on each arriving trace without
ClickHouse scans and without new denormalised columns on traces (no `ToolNames`,
`ConversationEnded` or evaluations map). The trace module already matches the explorer's filter
language in memory on one folded trace, with evaluation fields and fail-closed span fields.

## Decision

1. **One language on the arriving trace.** `deriveMonitorMatchPlan` stores a `filter` on each
   condition, written by `monitorConditionFilter`: attribute, trace field, model, a span name, and
   another evaluator's verdict, label, status or score. A batch window bound is the empty filter.
   A condition the filter language cannot say exactly (text search, span kind or attributes,
   several conditions on one span, a wildcard model, a negative number, an ordering on text, a
   list of scores, two conditions on one result column) gets
   `null` and moves the plan to the micro-batch. Negations negate the whole equality, so a
   missing value stays out. Every text value is quoted.
2. **Evaluation groups stay bound.** An evaluation condition is one parenthesised group, so a
   label is read from the evaluator named next to it and no other. A group reads a repeated field
   as alternatives, so a condition that would repeat one is left to the micro-batch.
3. **Variables name their source.** Each variable gets `source` (trace input, trace output, trace
   id, conversation id, or the LLM-readable trace without a token budget). One without a source
   moves the plan to the micro-batch. The runtime turns sources into the evaluator's mappings; a plan without variables
   keeps the monitor's own mappings.
4. **Checked at preparation.** After dedup, the delay and deterministic sampling (a hash of
   monitor id and trace id), the evaluation runtime reads the trace summary, reads spans
   (`TraceApi.getEvaluationMatchSpans`: name, type, status) and the trace's evaluation runs only
   when the plan reads them, and calls `TraceApi.matchesFilterQuery`. A match is ready to judge
   and skips the preconditions; a miss is dropped. Every read is bounded by tenant and trace id.
   A span read that hits its row cap says so, and the trace is dropped rather than matched on
   part of its spans.
5. **Flag and scope.** Only with `release_online_evaluations_editor` on, a query and a plan, at
   trace level. Everything else, and an unreadable flag, runs on preconditions as before.
6. **Plan version 2.** A version 1 plan, a condition without a filter or a variable without a
   source is skipped as stale until the monitor is saved again. A micro-batch plan is skipped on
   arrival; the micro-batch runtime runs it.

## Rationale / Trade-offs

Reusing the explorer's matcher keeps one in-memory semantics for triggers, the trace explorer and
online evaluations, and needs no new trace columns. The cost is one summary read per monitor with
a plan, plus a span read or run read when the plan names spans or evaluations. Translating at write
time keeps parsing off the hot path. Conditions that would match differently are not translated
rather than approximated, so streaming never judges a trace the query would refuse.

## Consequences

- With the flag on, a query monitor saved before this release skips until it is saved again.
- Micro-batch plans judge nothing until the micro-batch runtime ships.
- A span read is capped like the other light span reads; a trace with more spans than the cap is
  not judged by a plan that names spans.
- The editor writes `llm_readable_trace` with a token budget, so such a variable runs on the
  micro-batch until the arriving trace can render the digest under that budget.

## References

- Specs: `modules/evaluation/specs/online-evaluation-trace-matching.feature`,
  `modules/monitor/specs/monitor-query.feature`, `modules/trace/specs/trace-filter-match-spans.feature`
- ADR-235 (the query and the plan)

# ADR-239: A trace-level match plan is checked in the trace filter language at preparation

**Date:** 2026-12-12

**Status:** Proposed

> One line: each vocabulary condition of a trace-level match plan is stored as a filter in the
> trace filter language; behind `release_online_evaluations_editor` the evaluation runtime checks
> the joined filter on the settled trace through `TraceApi.matchesFilterQuery`, reading the spans
> of that one trace only when the plan needs them. Plan version 2.

## Context

ADR-235 stores a match plan beside each monitor's query, but the runtime still runs on the
monitor's preconditions. A streaming plan has to be checked on each arriving trace without
ClickHouse scans and without new denormalised columns on traces (no `ToolNames`,
`ConversationEnded` or evaluations map). The trace module already matches the explorer's filter
language in memory on one folded trace, with evaluation fields and fail-closed span fields.

## Decision

1. **One language on the arriving trace.** `deriveMonitorMatchPlan` stores a `filter` on each
   condition, written by `translateMonitorCondition`: attribute, trace field, model, a span name,
   and another evaluator's verdict, label, status or score. A batch window bound is the empty
   filter. A condition the filter language cannot say exactly (text search, span kind or
   attributes, several conditions on one span, a wildcard model, a negative number, an ordering on
   text, a list of scores, two conditions on one result column) gets `null` and moves the plan to
   the micro-batch. Negations negate the whole equality, so a missing value stays out. Every text
   value is quoted, and the matcher keeps a quoted value's spaces as written.
2. **Evaluation groups stay bound.** An evaluation condition is one parenthesised group, so a
   label is read from the evaluator named next to it and no other. A group reads a repeated field
   as alternatives, so a condition that would repeat one is left untranslated.
3. **Another monitor's result waits.** Every monitor of a trace is prepared when the trace
   settles, so the run an evaluation condition reads is usually not done yet. A trace-level
   condition on another monitor's result keeps its filter but runs on the micro-batch, and the
   arriving-trace runtime skips any plan that depends on another monitor.
4. **One filter within the cap.** The joined filter is the conditions ANDed without extra
   parentheses (each is already a tag, a NOT or a group). The trace filter language refuses more
   than 20 nodes and fails closed, so a plan whose joined filter is past the cap goes to the
   micro-batch at derivation.
5. **Variables name their source.** Each variable gets `source` (trace input, trace output, trace
   id, conversation id, or the LLM-readable trace). The LLM-readable trace counts with no budget
   or a whole-number literal one (`llm_readable_trace(TraceId, 8000)`). The runtime reads the
   literal from the variable's stored text and renders the trace under the smaller of it and the
   judge's budget; the plan stores no budget field, so a release that predates the budget still
   reads the plan. A budget that is not a literal has no source. One without a source moves the plan to
   the micro-batch. The runtime turns sources into the evaluator's mappings; a
   plan without variables keeps the monitor's own mappings.
6. **Checked at preparation.** After dedup, the delay and deterministic sampling (a hash of
   monitor id and trace id), the evaluation runtime reads the trace summary, reads spans
   (`TraceApi.getEvaluationMatchSpans`: name, type, status) only when the plan reads them, and
   calls `TraceApi.matchesFilterQuery`. A match is ready to judge and skips the preconditions; a
   miss is dropped. Every read is bounded by tenant and trace id. A span read that hits its row
   cap says so, and the trace is dropped rather than matched on part of its spans.
7. **Flag and scope.** Only with `release_online_evaluations_editor` on, a query and a plan, at
   trace level. A monitor without a query runs on preconditions as before. A monitor with a query
   judges nothing while the flag is off or unreadable, at trace and conversation level alike: the
   editor saves its preconditions empty, so running them would judge every trace with no daily
   cap. The online evaluations list marks it "Needs the new editor" (`Monitor.waitsForEditor`).
   The one exception is the every-trace query the upgrade writes from empty preconditions
   (`queryRunsAsPreconditions`): it keeps running on those preconditions and is not marked.
8. **Plan version 2.** A version 1 plan, a condition without a filter or a variable without a
   source is skipped as stale until the monitor is saved again. A micro-batch plan is left alone
   on arrival: the first attempt drops it with no event and no run row, and the micro-batch
   runtime runs it. Only a retry, after an attempt that failed before the plan was read, ends as
   skipped, so that run stops retrying. The version is one literal list, so the OpenAPI
   document reads `enum: [1, 2]`.

## Rationale / Trade-offs

Reusing the explorer's matcher keeps one in-memory semantics for triggers, the trace explorer and
online evaluations, and needs no new trace columns. The cost is one summary read per monitor with
a plan, plus a span read when the plan names spans. Translating at write time keeps parsing off
the hot path. Conditions that would match differently are not translated rather than
approximated, so streaming never judges a trace the query would refuse.

## Consequences

- With the flag on, a query monitor saved before this release skips until it is saved again.
- Micro-batch plans judge nothing until the micro-batch runtime ships; it has to wait for the
  runs of the monitors a plan depends on.
- A span read is capped like the other light span reads; a trace with more spans than the cap is
  not judged by a plan that names spans.
- The editor writes `llm_readable_trace(TraceId, 8000)`, which runs on the arriving trace.

## References

- Specs: `modules/evaluation/specs/online-evaluation-trace-matching.feature`,
  `modules/monitor/specs/monitor-query.feature`, `modules/trace/specs/trace-filter-match-spans.feature`
- ADR-235 (the query and the plan)

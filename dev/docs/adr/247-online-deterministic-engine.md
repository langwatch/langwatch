# ADR-247: A deterministic online evaluation reads its result from a column of its own query

**Date:** 2026-12-13

**Status:** Proposed

**Amends:** [ADR-234](./234-evaluator-engine-union.md) decisions 1, 3, 4 and 5: `query` has fields,
is derived from `langwatch/query` and aliases back to it.

> One line: an evaluator version on the `query` engine names a column of the online evaluation's
> query and how to read it (Matched or No match, or a score). Its runs always go through the
> one-minute micro-batch (ADR-246), take the column from the variables the page pass selected,
> call no model, record a cost of zero and never hold any of the daily cap.

## Context

- ADR-234 added `query` to the engine union with no fields: an evaluation whose result is
  computed by its own query, with no judge. Nothing ran it, and the editor showed the card as
  Soon.
- The query lives on the online evaluation (ADR-235), not on the evaluator version (ruling 8 of
  the plan). The version covers how to judge.
- ADR-246 runs a trace-level plan on ClickHouse once a minute: a `page { traceIds }` pass of the
  stored statement over the settled traces, which hands each matched trace the values its
  statement selected. A computed column such as `max_tool_repeats(TraceId) >= 5 AS matched` can
  only be read there; the arriving trace has no such value.
- Plan row 3.2: "Deterministic on the same runner: Matched, No match or a number, zero model
  cost." Flow G (agent loops) and the Token spike template read their result this way.

## Decision

1. **The engine.** `{ kind: "query", resultType, column, failOnMatch }`. `resultType` is
   `matched` (the column is a yes or no) or `score` (the column is a number). `column` names a
   column the query selects. `failOnMatch`, for `matched` only, says a Matched trace fails (the
   default: the query looks for something wrong) or passes. A stored `{ kind: "query" }` reads as
   `matched` on the column `matched`, failing on a match.
2. **Where it is stored.** The version keeps it on its legacy fields, as code keeps its program
   (ADR-242): `type: "evaluator"`, `config.evaluatorType: "langwatch/query"`, and
   `config.settings` holding `resultType`, `column` and `failOnMatch`. `deriveEvaluatorEngine`
   reads the engine from them, so a previous release reads the stored engine and the editor edits
   the config. The legacy alias of the engine is `langwatch/query`, which is also the monitor's
   check type. A monitor save accepts that check type on its type alone, as it does code and
   workflow checks: the settings live on the evaluator, read field by field with defaults. The
   save does refuse a query that outputs no `TraceId` (`query_trace_id_missing`) whatever the
   plan's mode, as decision 3 runs it on the micro-batch, and the editor's describe answers the
   same refusal as the draft's deterministic issues.
3. **Always the micro-batch.** A trace-level online evaluation with a query whose version runs
   the query engine runs on the micro-batch whatever its plan's mode, since only ClickHouse
   computes the column. With `release_online_evaluations_editor` and
   `release_online_evaluations_microbatch` on, the arriving trace is queued as ADR-246 says. Either
   flag off, no query, a level other than trace, or a plan from an earlier version drops the
   arriving run with a reason naming which. A version 1 plan is never run.
4. **Every row is a result.** The query's WHERE says which traces are evaluated; the column says
   the result. A trace the page pass returns a row for records one result. A trace with no row was
   not matched and records nothing, as ADR-246 says.
5. **Reading the column.** From the variables the micro-batch command carries (ADR-246
   decision 6), with no read of the trace, no judge, no cost row and no daily cap hold:
   - `matched`: true, 1, `"true"` or `"1"` is Matched; false, 0, `"false"` or `"0"` is No match.
     The result is the label `Matched` or `No match`, and `passed` is false on Matched when
     `failOnMatch`, else true.
   - `score`: a finite number, or text that reads as one (ClickHouse sends 64-bit integers as
     text), is the score. No verdict.
   - A null value is a skipped run: the query computed nothing for that trace.
   - A column the variables do not hold, or a value of another shape, is an error result naming
     the column and what it held (`QueryResultColumnMissing`, `QueryResultUnreadable`).
   - A run with no variables at all (a command that did not come from the micro-batch) is a
     skipped run saying the query engine runs only in the micro-batch.
6. **Cost.** The run records `CostUsd = 0` and `Engine = query`, and is never `judgedOn`. The
   daily cap is not held: nothing is spent. The cost estimate counts no model calls for the
   engine (ADR-243 prices it at zero already).
7. **Test it.** The draft test (ADR-244) reads the result the same way from the page pass's
   variables, with no evaluator call and no `EVALUATION_TEST` cost row.
8. **Editor.** With the micro-batch flag on, How to judge offers Deterministic. Its body picks
   the result type, the column out of the query's variables, and for Matched whether a match
   fails. It refuses to save until the query selects `TraceId` and the column. The cost strip shows
   no model calls and no daily cap. With the flag off the card stays Soon.
9. **Results.** A Matched or No match evaluation is put into words as matches: the list reads
   "42 matched of 2,140", and the Results tab leads with the Matched count, which ClickHouse counts
   before labels are grouped. A window or version row that also holds another engine's verdicts
   reads as a pass rate. A score evaluation
   reads as any score.

## Rationale / Trade-offs

Reading the column in the evaluation module, from the variables the micro-batch already hands
the run, keeps one runner and one result path: the same receipt-free report, error rate and
result columns as every online run. A separate five-minute window process manager (the engines
report's first design) would have been a second runner for the same pass.

Storing the engine in the legacy config, not only on the engine column, lets a release that
does not know the fields keep them: the engine is derived from the config whenever it is read.

Requiring the micro-batch even when the plan could stream costs up to a minute of latency and
one ClickHouse query a minute per evaluation with traffic. The alternative, reading the column in
memory when the statement allows it, would need two evaluators of the same column to agree on
ClickHouse and in-memory semantics; one path avoids that.

## Consequences

- Deterministic evaluations record a result for every trace their WHERE matches, at no model
  cost. Their pass rate is the share of No match when a match fails.
- A deterministic evaluator picked outside an online evaluation (a guardrail, the evaluate API,
  an experiment) has no query to read and fails as an unknown evaluator type, until plan row 8.1
  refuses it as `engine_not_realtime`.
- After a rollback to a release before this one, a deterministic evaluation whose plan is a
  micro-batch plan is queued and then fails as an unknown evaluator type, as is one whose plan
  streams. Pause deterministic evaluations, or turn the micro-batch flag off, before rolling back.

## References

- Specs: `modules/evaluation/specs/online-evaluation-deterministic.feature`,
  `modules/monitor/specs/online-evaluation-editor-how-to-judge.feature`,
  `modules/monitor/specs/online-evaluation-results-screens.feature`
- ADR-234 (engine union), ADR-235 (the query), ADR-243 (cost estimate), ADR-244 (Test it),
  ADR-246 (micro-batch)

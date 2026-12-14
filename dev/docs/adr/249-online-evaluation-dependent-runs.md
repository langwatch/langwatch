# ADR-249: Online evaluations that run after another evaluation's result

**Date:** 2026-12-14

**Status:** Proposed

**Builds on:** [ADR-235](235-online-evaluation-query.md) (an online evaluation is one LangWatchQL
statement; a condition on the `evaluations` view is planned as kind `evaluation` and its evaluator
id lands in `matchPlan.dependsOn`), [ADR-246](246-online-evaluation-microbatch.md) (a plan the
arriving trace cannot answer runs on the one-minute micro-batch), [ADR-247](247-online-deterministic-engine.md)
(refusals of a query on save are issues on the `query` field).

**Behavioural contract:**
[modules/monitor/specs/monitor-dependent-evaluations.feature](../../../modules/monitor/specs/monitor-dependent-evaluations.feature)
and
[modules/evaluation/specs/online-evaluation-dependent.feature](../../../modules/evaluation/specs/online-evaluation-dependent.feature).

> One line: a subscriber on `lw.evaluation.reported` queues the trace on the micro-batch for every
> online evaluation whose query reads the result that landed, carrying that result; the save refuses
> loops and chains longer than three evaluations.

## Context

A query such as `WHERE TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'task' AND
Label = 'unresolved')` asks to judge a trace only after another evaluation answered on it ("why was
this task not resolved"). ADR-246 already plans it on the micro-batch and retries an unmatched trace
for three ticks, so a dependent result that lands within about three minutes is seen. Anything
slower (a queued judge, a provider retry, a second dependent in a chain) misses it, and every
settled trace sits in the queue for three ticks even when the upstream evaluation never runs on it.

## Decision

1. **The result that lands starts the run.** The evaluation pipeline subscribes to
   `lw.evaluation.reported` (`dependentEvaluations`, deduplicated per event). For a processed result
   on a trace it asks `MonitorApi.findDependents` for the enabled per-message monitors whose
   `matchPlan.dependsOn` names the reporting evaluator, and queues the trace on the micro-batch for
   each one that runs there and samples the trace. The micro-batch then checks the stored query,
   applies the daily cap and the receipt, and judges as for any other matched trace. A flag that
   cannot be read, or a trace whose summary does not read back yet, throws, so the event is
   delivered again rather than consumed with nothing queued. The summary is read anchored on the
   result's time first, then unanchored, so a late result on an older trace still finds it.
2. **A settled trace is not queued for a dependent plan.** On arrival such a run ends unmatched with
   the reason that it waits for the result it reads, so the queue holds only traces the upstream
   evaluation answered.
3. **One run per upstream result and dependent.** The dependent run's evaluation id is
   `eval_dep_` plus the first 32 hex characters of `sha256(upstream evaluation id, monitor id)`. The
   queue holds a dependent run in its own slot, the trace and that id, so a redelivered event lands
   in the same slot (which keeps its first entry) while a second result on the same trace queues
   its own run. The slot is remembered for a day after it queued, so a result delivered again after
   its run left the queue queues nothing and the run is judged once.
4. **The judge reads the upstream result.** The queued command carries `dependency` (evaluator id,
   evaluation id, label, passed, score, details). A matched run adds `upstream_result` (the label,
   else `passed`/`failed`, else the score) and `upstream_details` to the query's variables; a
   variable the query selects under the same name wins. A query that selects no variables keeps
   its mappings, and the two are added beside the data they build. A built-in LLM judge reads
   its canonical fields as before and fills its prompt from the variables and upstream values too;
   langevals still receives only the fields it declares. The editor counts both as known
   variables once the query has a condition on another evaluation, in either predicate order.
5. **Loops and long chains are refused on save.** Create and update build the project's dependency
   graph without the monitor being saved, add its new edges, and refuse with
   `MonitorQueryInvalidError` on the `query` field: `query_dependency_cycle` when the monitor would
   run after itself (the message names the evaluation that closes the loop), and
   `query_dependency_chain_too_deep` when the longest chain through it holds more than three
   evaluations. A dependency on an id the project holds no monitor for (an SDK evaluator) starts a
   chain. A save that names no dependency is not checked, so an older loop never blocks unrelated
   edits.
6. **The runtime checks the same graph.** `findDependents` returns each dependent with its place in
   the longest chain ending at it, or none inside a loop. The subscriber drops and logs a dependent
   past place three or inside a loop. Two concurrent saves can still leave a loop; this check bounds
   it without a depth counter on the command.
7. **Same flags, no new one.** Dependent runs ride on `release_online_evaluations_editor` and
   `release_online_evaluations_microbatch`. Only the micro-batch runs them, so its flag already gates
   every dependent run and the editor offers "Another evaluation" only where it is on. A third flag
   could be off while the micro-batch is on, which would silently drop every dependent plan on
   arrival and queue nothing when results land.
8. **Trace level only.** Conversation and batch level monitors with such a condition are saved and
   checked for loops, but run as before; their own runners own that change.

## Consequences

- During a rolling deploy, a worker of the previous release reads a dependent run's slot as a
  trace id, finds no match and lets it expire unjudged. Only projects with both release flags on
  queue such slots, and only during the overlap.

- A dependent result is judged about a minute after its upstream result lands, however late that
  is, and traces the upstream evaluation never answered cost no queue slot or ClickHouse read.
- The editor's Test it judges recent traces without an upstream result, so `{{upstream_result}}`
  reads empty there.
- `MonitorApi` grows `findDependents`, which reads the project's monitors once per processed online
  result on a project with the micro-batch on; projects hold tens of monitors, so this stays one
  small Postgres read.

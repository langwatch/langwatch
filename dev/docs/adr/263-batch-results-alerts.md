# ADR-263: An alert on the batch results of an online evaluation fires once per settled window

**Date:** 2026-12-19

**Status:** Proposed

**Builds on:** [ADR-261](261-online-evaluation-batch-level.md) (the batch window and its counts),
the value alerts of phase 4 (`modules/automation/specs/trigger-query-value-alerts.feature`).

> One line: behind `release_online_evaluations_editor`, evaluation records a settled fact for each
> batch window once its judged items are in; automation subscribes and checks every batch alert
> that follows the evaluation, a value alert whose rule carries `batch.metric`, through the value
> alerts' own delivery and incidents, one incident per window.

## Context

ADR-261 runs a batch-level evaluation one window at a time and counts each window from the runs
that carry it. Plan row 5.3 asks for the batch results as an automation subject, alert only: a
batch never adds to a dataset or labels. A member wants to hear when a window's pass rate or
average score crossed a line, when fewer items were judged than expected, or when the window
stopped early (capped, limited or failed). It must fire once per window and stay idempotent under
replay and redelivery. Phase 4 already holds the trigger plumbing: one trigger is one LangWatchQL
statement, a value statement has a rule, and value alerts fire through incidents on TriggerSent.

## Decision

1. **The fact.** Evaluation records `lw.evaluation.batch_window_settled` on its
   `evaluation_lifecycle` aggregate (`monitor:<id>:batches`), keyed by the evaluation and the
   window's end, so a second send is one event. It carries the window's status and reason, matched
   and sent, the judged, capped, skipped and failed counts, the passed count among those with a
   pass or fail, and the scored count and average score.
2. **When the counts are read.** The batch clock reads, on each tick, the windows finished in the
   last 2 hours not yet reported (`OnlineEvaluationBatchWindow.reportedAt`). A window counts as
   settled once every sent item has a result (judged, capped, skipped or failed), or 15 minutes
   after it finished, whichever comes first; a failed window that sent nothing settles at once.
   The counts are read from `evaluation_runs` as ADR-261 reads them, each trace at its latest run.
   The fact is recorded, then the window is marked reported; a lost mark resends the same keyed
   event. Only projects with the flag on report.
3. **The subject.** A batch alert is a value alert of the evaluation (`monitorId`) whose rule
   holds `batch: { metric }`, one of `pass_rate`, `average_score`, `judged` or `stopped`. It
   saves through the value alert path unchanged: the statement names the evaluation and the
   metric, the rule's operator and threshold are the line (`stopped` is `gte 1`). The window
   replaces `timePeriod`, so the minimum and cooldown are 0. A batch rule stores no `timePeriod`
   at all: every rule write drops the earlier rule's keys first. A release before batch alerts
   requires `timePeriod`, so its sweep and evaluator leave a stored batch alert out, and a
   rollback needs no step. The value alert sweep and evaluator of this release skip it too.
4. **The firing.** Automation's peer subscriber hands the fact to `BatchAlertService`, which
   reads the active triggers following the evaluation with a batch rule, skips a paused or deleted
   evaluation (a spent daily cap does not count as paused here: the cap is what stopped the batch
   the alert reports), resolves the open incident of any earlier window, and decides from the fact's
   counts. A breach opens the incident `window:<periodEnd>` and sends through
   `ValueAlertDeliveryService`, the delivery value alerts use. An open or resolved incident for
   the same window means it already fired: a redelivery sends nothing. A notification a retry can
   fix frees the incident and throws, so the fact is delivered again.
5. **The editor.** At batch level the follow-up block offers only Send alert, with the four
   conditions. An alert stored at another level is saved as a new batch alert that replaces it,
   and back. The Automations list says the condition ("a batch's pass rate under 90%") and names
   the subject "<evaluation> batches".

## Rationale

Deciding from a fact the evaluation records keeps each module on its own tables: automation never
reads `evaluation_runs` or the window rows, and evaluation never knows about triggers. Reusing the
value alert rule, its save path and its delivery keeps one way to store and send an alert on a
value; a separate trigger kind would have needed its own save checks, REST shape and history.
Keying the incident by the window gives once-per-window firing on the ledger that already enforces
one open incident per group. Reading the counts after the window settles, rather than when the
window finishes, lets the judged items land first; the 15 minute bound keeps a stuck judge from
holding the alert forever.

## Consequences

- One nullable column, `OnlineEvaluationBatchWindow.reportedAt`, and one Postgres read of the
  recently finished windows per tick.
- One event per window on `evaluation_lifecycle`, and one optional `batch` field on the value
  alert rule, which the REST schema documents.
- A window whose items land after the 15 minute bound is alerted on with the counts it had.
- A rollback leaves batch alerts stored but unfired: the earlier sweep cannot parse a rule
  without `timePeriod`, so it never checks one.

## References

- Specs: `modules/evaluation/specs/online-evaluation-batch-level.feature`,
  `modules/automation/specs/trigger-batch-alerts.feature`,
  `modules/automation/specs/automations-page.feature`,
  `modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature`.
- Plan row 5.3, flow A8.

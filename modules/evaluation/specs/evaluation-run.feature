Feature: An evaluation run folds and executes deterministically

  A run must reach its terminal state exactly once no matter how many
  completions arrive for it, must skip rather than fail when its evaluator
  or preconditions do not hold, and must record an evaluator's own error as
  a result rather than lose the run.

  # evaluation-run.projection.ts, evaluation-analytics-fold.projection.ts,
  # evaluation-analytics-rollup.projection.ts, evaluation-analytics-row.projection.ts,
  # evaluation-execution-outcome.service.ts, evaluation-execution-intent.service.ts,
  # evaluation-execution-preparation.service.ts, evaluation-precondition.service.ts,
  # evaluator-availability.service.ts, evaluation-inputs-offload.service.ts

  @unit @unimplemented
  Scenario: An evaluation run reaches a terminal state exactly once
    Given a run that has already been marked finished
    When a further completion for it arrives
    Then the run's terminal state and finish time are unchanged

  @unit @unimplemented
  Scenario: A run whose evaluator is unavailable is marked skipped, not failed
    Given an evaluation whose evaluator is not available
    When the run is prepared
    Then the run is skipped with the reason recorded and no cost is charged

  @unit @unimplemented
  Scenario: An evaluation whose preconditions do not hold is not executed
    Given an evaluation whose precondition excludes the trace
    When the evaluation is considered
    Then it does not run and the trace is not billed for it

  @unit
  Scenario: A run reads the trace's spans for its checks only when a check needs them
    Given an evaluator that requires no contexts and a monitor with no precondition on a span
    When the evaluation is considered
    Then its checks read no spans, and the evaluator judges the trace it loads

  @unit @unimplemented
  Scenario: Two completions for the same run fold to one analytics row
    Given a run reported complete twice
    When the analytics rollup is folded
    Then it holds one row for that run

  @unit @unimplemented
  Scenario: An evaluator error is recorded as an error result, not a lost run
    Given an evaluator that throws
    When the run executes
    Then the run finishes with an error result carrying the failure's code

  @unit
  Scenario: A completion folded after a start applies the run's completed state normally
    Given a run that has already been folded from its started event
    When its completed event is folded
    Then the run's status, score and pass state reflect the completion

  @unit
  Scenario: A tenant kept indefinitely is stamped with the indefinite sentinel, not refused
    Given a tenant whose retention policy resolves to 0, meaning keep forever
    When the evaluation run and analytics rows are written
    Then each write accepts the 0 retention and stamps it on the row

  @unit
  Scenario: A negative or fractional retention is refused by name
    Given a write carrying a retention that is negative or not a whole number of days
    When it is validated
    Then it is refused and nothing is written

  # Both reports carry one idempotency key, so billing counts the evaluation once.
  @unit
  Scenario: An evaluation reported again keeps its latest result
    Given an evaluation reported as failed and reported again as passed
    When both reports are folded in one batch
    Then the evaluation run holds the passed result
    And the run is the same as when each report is folded on its own, its scheduled time included

  @unit
  Scenario: A report that arrives after the report that replaced it changes nothing
    Given an evaluation reported as failed and reported again as passed
    When the failed report is retried, and folded or accepted after the passed one
    Then the evaluation run and its analytics row still hold the passed result

  # Two requests or spans received in the same millisecond still tie: the report accepted last wins.
  @unit
  Scenario: Reports of one evaluation in one request or span keep the order they were sent in
    Given a request or a span that reports one evaluation as failed and then as passed
    When its reports are recorded and the failed one is accepted last
    Then the passed report is timed a millisecond after the failed one
    And the evaluation run holds the passed result
    And the report of any other evaluation keeps the time of the request or span

  @unit
  Scenario: A run rebuilt from the event log holds the latest of its reports
    Given an evaluation reported as failed and reported again as passed, both in the event log
    When its run is rebuilt from the log
    Then the run is the same as when each report was folded on its own

  @unit
  Scenario: The analytics row of an evaluation reported again holds its latest result
    Given an evaluation reported as failed, whose analytics row is still cached
    When the same evaluation is reported again as passed
    Then the analytics row stored holds the passed result

  # #9575: deterministic ids keep the KSUID byte layout their row was stored with.
  @unit
  Scenario: An evaluation run stored before its id layout was recorded keeps its id on the next write
    Given an evaluation run row stored without an IdLayout
    When the run is read back and written again
    Then its id is derived in the legacy layout, exactly as it was stored
    And the row records the layout "v1-legacy"

  @unit
  Scenario: A new evaluation run mints a corrected id and records its layout
    Given an evaluation run that was never stored
    When the run is folded and written
    Then its id is derived in the corrected layout
    And the row records the layout "v2"

  # evaluation_runs is partitioned by week of ScheduledAt and deduped by (TenantId, EvaluationId)
  # within a partition, so a ScheduledAt that moves leaves the old version behind for good.
  @integration
  Scenario: A reported evaluation keeps its partition when its run is folded again
    Given an evaluation reported by the SDK, folded and stored
    When its events are folded again from scratch two weeks later, as a projection replay does
    Then evaluation_runs holds the run in one weekly partition
    And its ScheduledAt is the time the evaluation was reported

  @unit
  Scenario: A second schedule event does not move an evaluation run to another partition
    Given an evaluation run that was scheduled
    When a schedule event for the same evaluation is folded again later
    Then its ScheduledAt stays the time it was first scheduled

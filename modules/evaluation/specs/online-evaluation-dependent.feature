Feature: An online evaluation runs when the result it reads lands
  A trace-level online evaluation whose query reads another evaluation's result (its match plan
  names that evaluation in runsAfter: a positive IN on the results it reports) runs on the
  one-minute micro-batch. It is not queued when the
  trace settles, since the result it reads is usually not there yet. Instead a subscriber on
  lw.evaluation.reported finds the evaluations that run after the one that reported, and queues
  the trace for each of them with the upstream result. The micro-batch then checks the query and
  judges the trace with the upstream result available as the variables upstream_result and
  upstream_details. Sampling, the daily cap and the receipt apply as for any online run, and the
  run is idempotent per upstream evaluation and dependent evaluation. A chain longer than 3
  evaluations, or a loop, is dropped and logged. Gated by release_online_evaluations_editor. ADR-254
  (dev/docs/adr/254-online-evaluation-dependent-runs.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a trace-level online evaluation "Why not resolved" whose query reads the result of "Task resolved"

  @unit
  Scenario: A settled trace is not queued for an evaluation that waits for another result
    When a trace settles and "Why not resolved" is prepared
    Then nothing is queued
    And the run is dropped because it waits for the result it reads

  @unit
  Scenario: A reported result queues the trace for the evaluations that run after it
    When "Task resolved" reports a processed result on a trace
    Then the trace is queued for "Why not resolved" with the trace fields and the upstream result

  @unit
  Scenario: The dependent run's id is the same for the same upstream result
    When the same "Task resolved" result is delivered twice
    Then both deliveries queue the trace under the same evaluation id

  @unit
  Scenario: A skipped or failed upstream result queues the run with its status
    When "Task resolved" reports a skipped or an error result on a trace
    Then the trace is queued for "Why not resolved" with that status in the upstream result
    And the micro-batch query decides whether it matches

  @unit
  Scenario: An upstream result that judged nothing reads as its status
    When the micro-batch matches a trace queued with an upstream result that errored
    Then the judge reads upstream_result as "error"

  @unit
  Scenario: A query on traces another evaluation never judged is queued when the trace settles
    Given a trace-level online evaluation whose query is TraceId NOT IN the results of "Task resolved"
    When a trace settles and it is prepared
    Then the trace is queued on the micro-batch as any other query, not held for a result

  @unit
  Scenario: A query on a status no result is reported with is queued when the trace settles
    Given a trace-level online evaluation whose query reads "Task resolved" results with Status 'in_progress'
    When a trace settles and it is prepared
    Then the trace is queued on the micro-batch as any other query, not held for a result

  @unit
  Scenario: Two results on one trace each run the evaluation after them
    When the micro-batch sends the runs after two "Task resolved" results on one trace
    Then each run is sent under its own job id, so neither is dropped as a duplicate

  @unit
  Scenario: A result on no trace queues nothing
    When "Task resolved" reports a result with no trace id
    Then nothing is queued

  @unit
  Scenario: Without the editor flag a reported result queues nothing
    Given release_online_evaluations_editor is off for the project
    When "Task resolved" reports a processed result on a trace
    Then nothing is queued

  @unit
  Scenario: A trace outside the dependent evaluation's sample is not queued
    Given "Why not resolved" samples 10% of traces
    When "Task resolved" reports a processed result on a trace outside that sample
    Then nothing is queued

  @unit
  Scenario: A dependent evaluation that does not run on the micro-batch is not queued
    Given "Why not resolved" is at conversation level
    When "Task resolved" reports a processed result on a trace
    Then nothing is queued

  @unit
  Scenario: A dependent evaluation past the third in its chain is dropped and logged
    Given "Why not resolved" is the fourth evaluation in its chain
    When "Task resolved" reports a processed result on a trace
    Then nothing is queued and the drop is logged

  @unit
  Scenario: A dependent evaluation caught in a loop is dropped and logged
    Given "Why not resolved" and "Task resolved" run after each other
    When "Task resolved" reports a processed result on a trace
    Then nothing is queued and the drop is logged

  @unit
  Scenario: A trace whose summary cannot be read yet is delivered again
    When "Task resolved" reports a processed result on a trace whose summary does not read back yet
    Then nothing is queued
    And the result is delivered again, so the dependent run queues once the summary reads back

  @unit
  Scenario: A result on a trace older than the anchored read still queues its dependents
    When "Task resolved" reports a processed result on a trace the anchored summary read does not reach
    Then the summary is read without an anchor and the dependent run is queued

  @unit
  Scenario: A dependent run that already drained is not queued again
    Given "Why not resolved" queued its run for a result and the micro-batch took it off the queue
    When the same result is delivered again within a day
    Then nothing is queued, so the run is judged once

  @unit
  Scenario: A flag that cannot be read is delivered again
    When "Task resolved" reports a processed result and the flag store cannot be read
    Then nothing is queued
    And the result is delivered again rather than read as the flag off

  @unit
  Scenario: A redelivered result keeps one queued run and another result on the trace adds its own
    When "Task resolved" reports the same result twice and then a second result on the same trace
    Then "Why not resolved" holds one queued run for each of the two results

  @unit
  Scenario: The matched dependent run reads the upstream result as variables
    When the micro-batch matches a trace queued with an upstream label "unresolved" and details
    Then the judge reads upstream_result as "unresolved" and upstream_details as the details

  @unit
  Scenario: A dependent query that selects no variables still hands the judge the upstream result
    Given the query of "Why not resolved" selects only TraceId
    When the micro-batch matches a trace queued with an upstream result
    Then the judge reads the trace through its mappings as before
    And upstream_result and upstream_details are added beside them

  @unit
  Scenario: A built-in LLM judge's prompt reads the upstream result
    Given "Why not resolved" judges with the editor's LLM judge and its prompt names {{upstream_result}}
    When its dependent run is judged, with or without variables the query selected
    Then the prompt the model reads holds the upstream result

  @unit
  Scenario: A variable the query selects under the same name wins over the upstream result
    Given the query selects a variable named upstream_result
    When the micro-batch matches a trace queued with an upstream result
    Then the judge reads the query's upstream_result

  @unit
  Scenario: An upstream verdict with no label reads as passed or failed
    When the micro-batch matches a trace queued with an upstream result that failed with no label
    Then the judge reads upstream_result as "failed"

  @integration
  Scenario: A reported result reaches the dependent evaluation's queue through the subscriber
    Given the evaluation module installed as a worker hosts it
    When a result of "Task resolved" is reported to it
    Then the dependentEvaluations subscriber queues the trace for "Why not resolved" with the upstream result

  @integration
  Scenario: A reported result runs the dependent evaluation through the micro-batch
    Given the redis micro-batch queue
    When "Task resolved" reports a processed result on a trace
    Then the trace waits in the micro-batch queue for "Why not resolved" with the upstream result
    And a second delivery of the same result keeps the first entry

  # Queue jobs per result: a result nothing runs after mints no dependentEvaluations job.

  @unit
  Scenario: A recorded result says whether an online evaluation runs after its evaluator
    When "Task resolved" records a result
    Then its reported event says an evaluation runs after it
    And a result of an evaluator nothing runs after says none does

  @unit
  Scenario: A result nothing runs after queues no dependent job
    When a reported event says no evaluation runs after its evaluator
    Then the dependentEvaluations subscriber is not queued for it

  @unit
  Scenario: A result that does not say whether anything runs after it is offered as before
    When a reported event carries no word on what runs after it, as an older event or an SDK report does
    Then the dependentEvaluations subscriber is queued for it

  @unit
  Scenario: Monitors that cannot be read leave the result offered to its dependents
    When "Task resolved" records a result and the monitors cannot be read
    Then its reported event says nothing about what runs after it
    And the dependentEvaluations subscriber is queued for it

  @unit
  Scenario: A project with the micro-batch off records results without reading its monitors
    Given the project's online evaluation micro-batch is off
    When "Task resolved" records a result
    Then no monitor is read for it
    And its reported event says nothing runs after it

  @unit
  Scenario: A micro-batch flag that cannot be read leaves the result offered to its dependents
    When "Task resolved" records a result and the micro-batch flag cannot be read
    Then its reported event says nothing about what runs after it
    And the dependentEvaluations subscriber is queued for it

  @unit
  Scenario: An evaluation that starts reading a result is offered the next result
    Given "Task resolved" recorded a result while nothing ran after it
    When "Why not resolved" is saved to read its result and "Task resolved" records the next one
    Then the next reported event says an evaluation runs after it

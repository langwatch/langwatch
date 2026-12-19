Feature: Evaluation runs that stop making progress end as a visible error

  An evaluation run is scheduled or in progress until its result is stored.
  Every attempt updates the run, and attempts are at most ten minutes apart,
  so a run with no change for six hours has lost its work: a worker died
  mid-run, a retry was never staged, or a job was dropped. Without a sweep
  that run stays "scheduled" or "in progress" for ever, and the trace shows
  neither a result nor a reason.

  A sweep on the evaluation_batch pipeline's clock runs every fifteen
  minutes as a scheduled process manager, one at a time across workers. It
  finds runs left unfinished past the bound, across every tenant and
  placement, and completes each as an error that says why. The completion is
  keyed by its run, so a second sweep, or a late real result, never records
  two endings; a real result arriving later still replaces the error.

  @unit
  Scenario: A run unfinished past the bound ends as an error with its reason
    Given a run scheduled seven hours ago that has not changed since
    When the stuck-run sweep runs
    Then the run is completed with status error
    And its error says the evaluation stopped making progress

  @unit
  Scenario: A run that is still making progress is left alone
    Given a run in progress whose last attempt was one hour ago
    And a run that already has its result
    When the stuck-run sweep runs
    Then neither run is touched

  @unit
  Scenario: Two sweeps end a stuck run once
    Given a run unfinished past the bound
    When the stuck-run sweep runs twice
    Then both sweeps send the same completion for the run
    And the run's completion is keyed by the run, so it is recorded once

  @unit
  Scenario: A sweep that cannot end a run fails so the outbox retries it
    Given a run unfinished past the bound
    And a queue that refuses the completion
    When the stuck-run sweep runs
    Then the sweep fails
    So that the outbox runs it again

  @unit
  Scenario: One ClickHouse server that cannot be read does not stop the sweep
    Given a private placement whose ClickHouse refuses the read
    When the stuck-run sweep reads the unfinished runs
    Then the runs of the shared server are still returned

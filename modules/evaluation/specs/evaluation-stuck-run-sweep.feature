Feature: Evaluation runs that stop making progress end as a visible error

  An evaluation run is scheduled or in progress until its result is stored.
  Every attempt updates the run, and attempts are at most ten minutes apart,
  so a run with no change for six hours has lost its work: a worker died
  mid-run, a retry was never staged, or a job was dropped. Without a sweep
  that run stays "scheduled" or "in progress" for ever, and the trace shows
  neither a result nor a reason.

  A sweep on the evaluation_batch pipeline's clock runs every fifteen
  minutes as a scheduled process manager, one at a time across workers. It
  finds runs left unfinished past the bound that changed within the last
  three days, across every tenant and placement, and completes each as an
  error that says why. Earlier sweeps already ended anything older. The completion is
  keyed by its run, so a second sweep, or a late real result, never records
  two endings; a real result arriving later still replaces the error.

  Runs of a trace deleted forever are skipped, never written. Erasure deletes
  their rows, so they only show up until it completes. A worker remembers
  where its last sweep stopped reading past them and its next sweep reads on
  from there; after a restart, or on another worker, a sweep starts over.

  Recovery is bounded by the three-day lookback. A run that stays out of every
  successful read for longer, because the sweep did not run or its ClickHouse
  placement did not answer for that long, keeps its unfinished status; there
  is no backfill past the lookback.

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
    When the stuck-run sweep runs twice on the same worker
    Then both sweeps send the same completion for the run
    And both completions carry the run's job id and event key, so it is recorded once

  @unit
  Scenario: A sweep that cannot end a run fails
    Given a run unfinished past the bound
    And a queue that refuses the completion
    When the stuck-run sweep runs
    Then the sweep fails rather than counting the run as ended

  @unit
  Scenario: A stuck run of a deleted trace is left unwritten
    Given a stuck run whose trace was deleted forever
    When the stuck-run sweep runs
    Then no completion is sent for that run

  @unit
  Scenario: Runs of deleted traces do not hold back other stuck runs
    Given more stuck runs of deleted traces than one sweep ends, all older than another stuck run
    When the stuck-run sweep runs
    Then it reads past them and ends the other stuck run

  @unit
  Scenario: Runs of deleted traces that changed at the same moment are each read once
    Given more stuck runs of deleted traces than one sweep ends, all changed at the same moment
    When the stuck-run sweep runs
    Then it reads each of them once, ordered by tenant and evaluation within that moment
    And it ends the stuck run behind them

  @unit
  Scenario: The next sweep reads on from where a sweep stopped
    Given more stuck runs of deleted traces than one sweep reads
    When the stuck-run sweep runs twice on the same worker
    Then the first sweep ends nothing
    And the second sweep reads on from where the first stopped and ends the stuck run behind them

  @unit
  Scenario: A sweep that could not read a placement does not resume past it
    Given more stuck runs of deleted traces than one sweep reads
    And a ClickHouse placement that did not answer the sweep
    When the stuck-run sweep runs twice on the same worker
    Then the second sweep reads from the beginning

  @unit
  Scenario: A result recorded just before the sweep's error is kept
    Given a run the sweep found unfinished
    And a real result for that run recorded before the sweep's error
    When the sweep's error completion is folded into the run
    Then the run keeps the real result

  @unit
  Scenario: A result recorded just after the sweep's error replaces it
    Given a run the sweep ended with an error
    When a real result for that run is recorded
    Then the run holds the real result

  @integration
  Scenario: The unfinished-run read runs on ClickHouse
    Given runs on ClickHouse that are quiet and unfinished, recently changed, finished, or older than the lookback
    When the stuck-run sweep reads the unfinished runs
    Then only the quiet unfinished runs are returned, each at its latest status

  @unit
  Scenario: One ClickHouse server that cannot be read does not stop the sweep
    Given a private placement whose ClickHouse refuses the read
    When the stuck-run sweep reads the unfinished runs
    Then the runs of the shared server are still returned

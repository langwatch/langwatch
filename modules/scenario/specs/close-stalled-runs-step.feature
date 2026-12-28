Feature: The scenario:close-stalled-runs upgrade step closes historical stalled runs

  Runs stored before the stall watchdog (ADR-094) existed may never have received
  a terminal event. A background data step on the worker closes every run quiet
  past the backfill staleness threshold; newer runs are the watchdog's. An operator
  re-runs it from Ops > Upgrades (Retry step).

  # services/stalled-runs-backfill.service.ts, declared in scenario.module.ts

  @unit
  Scenario: The background step closes stalled historical runs
    Given simulation runs are stored without a terminal event
    And each has been quiet for longer than the backfill staleness threshold
    When the scenario:close-stalled-runs step runs
    Then each run is finished with status ERROR and reason "stalled"
    And the step reports how many runs it found and closed

  @unit
  Scenario: A dry run of the step closes nothing
    Given stalled historical runs exist
    When the scenario:close-stalled-runs step runs as a dry run
    Then it reports how many runs would be closed
    And no terminal event is written

  @unit
  Scenario: A failed close fails the step so it retries
    Given three stalled historical runs exist
    And the terminal write for one of them fails
    When the scenario:close-stalled-runs step runs
    Then the other two runs are still closed
    And the step fails, so the upgrade runner retries it

  # Runs of an organization on a placement, or on its own server, are not on the shared server.
  @integration
  Scenario: Stalled runs on a placement's database are found
    Given a stalled run on the shared server and another on a placement's database
    When the stalled runs are swept
    Then both runs are found, each with its own tenant
    And a run stored on both servers is found once

  @integration
  Scenario: The copy of a run that a move left behind is not closed
    Given a run on a placement that finished after its organization moved there
    And its older copy on the shared server is still in progress
    When the stalled runs are swept
    Then the run is not found

  @unit
  Scenario: A dry run that could not read a ClickHouse server fails
    Given a private server that does not answer
    When the scenario:close-stalled-runs step runs as a dry run
    Then the step fails, so its count is never taken for the whole

  @integration
  Scenario: A ClickHouse server that does not answer does not hide the others' stalled runs
    Given a stalled run on the shared server and a private server that does not answer
    When the stalled runs are swept
    Then the shared server's run is found
    And the sweep reports that not every server was read

  @unit
  Scenario: A server with too many stalled runs does not hide the others'
    Given a stalled run on the shared server and a private server with 100,000 of them
    When the stalled runs are swept
    Then the shared server's run is found
    And the sweep reports that not every server was read
    But where the only server has that many, the sweep fails

  @unit
  Scenario: A ClickHouse server that does not answer fails the step after the others' runs are closed
    Given the sweep found stalled runs but could not read one server
    When the scenario:close-stalled-runs step runs
    Then the found runs are closed
    And the step fails, so the upgrade runner retries it

  @unit
  Scenario: Two routes to one ClickHouse server are swept once
    Given two private routes to one server
    When the stalled runs are swept
    Then the shared server is asked once and the private server once

  @unit
  Scenario: A process with no private route sweeps stalled runs with one statement
    Given a process with no private route
    When the stalled runs are swept
    Then one statement is sent, and it names no organization

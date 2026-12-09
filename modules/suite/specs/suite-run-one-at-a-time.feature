Feature: A suite run that goes one scenario at a time

  Scenarios that share seeded test data in the customer's own environments
  interfere when they run side by side. A run plan can run one at a time: the
  suite queues its first run only, and each next run once the one before it
  finished, whatever its outcome, its teardown included. The order is the
  plan's own: each scenario against each target, each repeat, in turn.

  The suite run's own events carry the order, so a worker restart or several
  workers never lose or double a run: the start carries every run in plan
  order, and each completed item frees the place for the next.

  @unit
  Scenario: With the switch off, every run is queued at once
    Given a run plan that does not run one at a time
    When the plan runs
    Then every run of the plan is queued straight away
    And the suite run's start carries no order of runs

  @unit
  Scenario: With the switch on, only the first run is queued
    Given a run plan set to run one at a time
    When the plan runs
    Then no run is queued by the request itself
    And the suite run's start carries every run in plan order
    And the suite run queues the first run only

  @unit
  Scenario: Each next run is queued once the one before it finished
    Given a suite run going one at a time with its first run queued
    When the first run finishes
    Then the suite run queues the second run, and nothing else

  @unit
  Scenario: A failed or errored run does not stall the suite run
    Given a suite run going one at a time
    When a run finishes as a failure or an error
    Then the suite run still queues the next run

  @unit
  Scenario: A run that cannot be queued closes as an error and the next one goes
    Given a suite run going one at a time
    When the plan's run cap refuses a run, a refusal that can never pass refuses it, such as its agent being offline, or its last attempt to queue fails
    Then that run closes as an error
    And the next run is queued
    But an earlier failed attempt is tried again

  @unit
  Scenario: The next run waits for the previous run's teardown
    Given a suite run going one at a time against a target that declares a teardown hook
    When a run finishes before its teardown has reported
    Then the next run is not queued yet
    And it is queued once that teardown reports, whatever its outcome
    But a teardown that never reports holds the next run up for twice the hook timeout at most
    And a run against a target that declares no teardown frees the next run as soon as it finishes
    And a run the suite run closed without queueing it frees the next run at once, as it never ran

  @unit
  Scenario: Repeats and several targets go one at a time in plan order
    Given a run plan of two scenarios against two targets, repeated twice, set to run one at a time
    When every run finishes in turn
    Then the runs were queued one by one in plan order

  @unit
  Scenario: A repeated finished fact queues nothing twice
    Given a suite run going one at a time whose first run finished and queued the second
    When the first run's finish arrives again
    Then nothing more is queued

  @unit
  Scenario: Cancelling the suite run queues nothing further
    Given a suite run going one at a time with a run in flight
    When the run in flight is cancelled
    Then no further run is queued
    And every run not yet queued closes as cancelled, so the suite run finishes

  @unit
  Scenario: A run request can ask for one at a time when the plan does not
    Given a run plan that does not run one at a time
    When a run of it asks to go one at a time
    Then that run goes one at a time
    And the plan's own setting is left as it is

  @unit
  Scenario: A stored plan or test suite row reads with the setting on or off
    Given a stored run plan or test suite row carrying the one-at-a-time setting, on or off
    When the row is read
    Then it reads without a refusal and holds the setting it carries
    And a row from before the setting existed reads as running everything at once

  @integration
  Scenario: The run plan form switches one at a time on
    Given I am editing a run plan
    When I turn on "Run one at a time", which says it waits for each scenario to finish
    And I save the plan
    Then the plan runs its scenarios one at a time

Feature: A suite run that caps how many runs are in flight at once

  Scenarios that share seeded test data in the customer's own environments
  interfere when they run side by side. A run plan can set its max parallel
  runs: the suite queues that many runs only, and each next run once a run in
  flight finished, whatever its outcome, its teardown included. A max of 1 runs
  the scenarios one at a time; no max queues every run at once. The order is
  the plan's own: each scenario against each target, each repeat, in turn.

  The suite run's own events carry the order, so a worker restart or several
  workers never lose or double a run: the start carries the max and every run
  in plan order, and each completed item frees a slot for the next.

  @unit
  Scenario: With no max, every run is queued at once
    Given a run plan with no max parallel runs
    When the plan runs
    Then every run of the plan is queued straight away
    And the suite run's start carries no order of runs

  @unit
  Scenario: With a max, only that many runs are queued
    Given a run plan with a max parallel runs
    When the plan runs
    Then no run is queued by the request itself
    And the suite run's start carries the max and every run in plan order
    And the suite run queues as many runs as the max allows

  @unit
  Scenario: Each next run is queued once a run in flight finished
    Given a suite run with a max of 1 and its first run queued
    When the first run finishes
    Then the suite run queues the second run, and nothing else

  @unit
  Scenario: A max of 2 keeps two runs in flight
    Given a suite run of three runs with a max of 2
    When it starts
    Then the first two runs are queued
    And the third is queued only once one of them finished, its teardown included

  @unit
  Scenario: A failed or errored run does not stall the suite run
    Given a suite run with a max parallel runs
    When a run finishes as a failure or an error
    Then the suite run still queues the next run

  @unit
  Scenario: A run that cannot be queued closes as an error and the next one goes
    Given a suite run with a max parallel runs
    When the plan's run cap refuses a run, a refusal that can never pass refuses it, such as its agent being offline, or its last attempt to queue fails
    Then that run closes as an error
    And the next run is queued
    But an earlier failed attempt is tried again

  @unit
  Scenario: A run holds its slot until its teardown reported
    Given a suite run with a max parallel runs against a target that declares a teardown hook
    When a run finishes before its teardown has reported
    Then the next run is not queued yet
    And it is queued once that teardown reports, whatever its outcome
    But a teardown that never reports holds the slot for twice the hook timeout at most
    And a run against a target that declares no teardown frees its slot as soon as it finishes
    And a run the suite run closed without queueing it frees its slot at once, as it never ran

  @unit
  Scenario: Repeats and several targets go in plan order
    Given a run plan of two scenarios against two targets, repeated twice, with a max of 1
    When every run finishes in turn
    Then the runs were queued one by one in plan order

  @unit
  Scenario: A repeated finished fact queues nothing twice
    Given a suite run with a max of 1 whose first run finished and queued the second
    When the first run's finish arrives again
    Then nothing more is queued

  @unit
  Scenario: Cancelling the suite run queues nothing further
    Given a suite run with a max parallel runs and a run in flight
    When the run in flight is cancelled
    Then no further run is queued
    And every run not yet queued closes as cancelled, so the suite run finishes

  @unit
  Scenario: Stopping the suite run between runs queues nothing further
    Given a suite run with a max of 1 whose first run finished and waits for its teardown
    When every run of the suite run is cancelled, with no run in flight for the cancel to reach
    Then the suite run itself is told to stop
    And no further run is queued, even once that teardown reports or its wait runs out
    And every run not yet queued closes as cancelled, so the suite run finishes

  @unit
  Scenario: A run sent before the stop closes at delivery instead of starting
    Given a suite run with a max parallel runs whose next run was sent but not yet delivered
    When the suite run is stopped before that run is delivered
    Then the run is not queued when it is delivered
    And it closes as cancelled, so the suite run counts it and its slot frees

  @unit
  Scenario: A run delivered just as its suite run is stopped is refused, not started
    Given a suite run with a max parallel runs that was stopped
    When one of its runs is delivered after the stop, before the suite run's state shows it
    Then the scenario owner refuses to queue it, from the stop it recorded first
    And the suite run closes it as cancelled, so it counts and its slot frees

  @unit
  Scenario: A run queued just as its suite run is stopped is cancelled once it is queued
    Given a run passes the stop check and is being queued
    When Stop all lands before the queueing finishes
    Then the run is queued and then cancelled
    And the queueing itself does not fail

  @unit
  Scenario: A run of a stopped batch that no cancel reached is never started
    Given Stop all read the batch before a just-queued run showed in it
    When a worker picks that run up
    Then it reads the batch's stop mark before starting the run
    And it closes the run as cancelled without starting its child

  @unit
  Scenario: A capped suite run lists the runs it has not queued yet
    Given a suite run with a max of 1 over 4 runs
    When it starts
    Then it lists all 4 runs as held back
    And a run leaves the list once it starts
    And a finished suite run has no run left waiting
    And the run view reads only that plan's open suite runs from the last week, not the project's whole history

  @unit
  Scenario: A stopped capped suite run keeps listing the runs it never queued
    Given a suite run with a max of 1 over 4 runs, its first run running
    When it is stopped
    Then its 3 runs never queued are listed as cancelled at once, before each closes
    And they stay listed, each with the status it closed with
    And the run view reads them for the runs it shows, even once the suite run finished

  @unit
  Scenario: A waiting run's Queued row gives way to the run once it reports
    Given a held-back run and the runs that reported so far
    When the run view merges them
    Then each held-back run that has not reported shows as a Queued row, with no time or cost
    And a held-back run that reported shows as itself, once

  @integration
  Scenario: The run view lists the runs waiting for a free slot
    Given a run plan of 4 scenarios run with a max of 1, its first run running
    When its run is opened
    Then the 3 waiting scenarios show as Queued rows saying "Waiting for a free slot"
    And a Queued row shows a still clock, not the spinner a running row shows
    And the run counts 0 of 4 judged
    And a waiting row offers no Stop of its own, since Stop all stops it

  @integration
  Scenario: A stopped run keeps its runs never queued as Cancelled rows
    Given a run plan of 4 scenarios run with a max of 1, stopped while its first run ran
    When its run is opened
    Then the 3 scenarios never queued show as Cancelled rows
    And the run still counts 0 of 4 judged

  @unit
  Scenario: A run request's max overrides the plan's
    Given a run plan with or without a max parallel runs
    When a run of it asks for its own max
    Then that run keeps to the request's max
    And the plan's own setting is left as it is

  @unit
  Scenario: A stored plan or test suite row reads with or without a max
    Given a stored run plan or test suite row carrying a max parallel runs, or none
    When the row is read
    Then it reads without a refusal and holds the max it carries
    And a row from before the setting existed reads as queueing everything at once

  @unit
  Scenario: A max parallel runs above 100 is refused before anything is saved or run
    Given a plan save, a run request or the plan form carrying a max parallel runs of 101
    When it is checked
    Then it is refused as a validation error saying at most 100 runs can be in flight at once
    And the plan form says "Enter a whole number from 1 to 100, or leave it empty"
    And a max of 100 is accepted

  @integration
  Scenario: A run plan's max parallel runs is stored and kept
    Given a run plan saved with a max parallel runs of 2
    When it is read back from the database
    Then it holds a max of 2
    And a save or a run by name that leaves the max out keeps it
    But a save or a run by name that clears it stores no limit

  @integration
  Scenario: The run plan form sets the most runs in flight
    Given I am editing a run plan
    When I set "Max parallel runs" to 2, which says 1 runs the scenarios one at a time
    And I save the plan
    Then the plan runs at most 2 of its scenarios at once
    And clearing the field saves the plan with no limit

  @integration
  Scenario: A max parallel runs that is not a whole number holds the save
    Given I am editing a run plan
    When I set "Max parallel runs" to 0 and save the plan
    Then the field says "Enter a whole number from 1 to 100, or leave it empty"
    And the plan is not saved
    But an empty field saves the plan with no limit

  @unit
  Scenario: A run stopped before anything was judged reads as stopped, not 0%
    Given a suite run whose every run was cancelled by Stop all
    When the run's summary and its entry in the runs list are shown
    Then both read "Stopped" in a neutral colour, with no pass rate

  @unit
  Scenario: A partly stopped run rates its judged runs only and names the cancelled ones
    Given a suite run with 1 passed, 1 failed and 2 cancelled runs
    When the run's summary is shown
    Then the pass rate is 50%, over the judged runs only
    And it says 2 were cancelled

  @unit
  Scenario: An uncapped suite run stopped before it queues still finishes
    Given a suite run with no max parallel runs
    And Stop all lands after the suite run starts but before its runs are queued
    When the scenario owner refuses each run because its batch is stopped
    Then each run closes as cancelled, never queued
    And the suite run reaches its total and finishes

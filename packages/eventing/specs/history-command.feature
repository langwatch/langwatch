Feature: A command brings in old aggregates whole
  A command registered with `history` carries every event of many old aggregates. Its events go into
  the log in one append, each fold and map is written once from memory, and nothing reacts to them.
  Decisions: dev/docs/adr/289-old-traces-come-in-through-an-import-door.md

  @unit
  Scenario: Old aggregates are folded in memory and written once
    Given a pipeline with a fold, two maps and a subscriber
    When a history command brings in two aggregates with two events each
    Then the log holds their four events
    And the fold and each map hold what the events make of them, after one write each
    And no projection or subscriber job is queued

  @unit
  Scenario: Folded history leaves no copy in the cache
    Given a pipeline whose fold keeps its states in a cache
    When a history command brings in two aggregates
    Then the fold is asked to keep no copy of either

  @unit
  Scenario: A job that failed between two stores counts nothing twice
    Given a history command whose write to one store is refused once
    When its job runs again
    Then the log holds each event once
    And the rows that add up are written once, after every other store took its own

  @unit
  Scenario: An aggregate another command wrote to is folded again from the log
    Given an aggregate with an event another command recorded
    When a history command brings in that event again and a new one
    Then only the new event is added to the log
    And the fold's state is replaced by one of all the aggregate's events, in its own lane

  @unit
  Scenario: A retry of a mixed batch counts the known aggregate once
    Given an aggregate with an event another command recorded
    When a history command brings in a new event for it and a new aggregate
    And one store refuses the first write
    Then its job runs again and every event counts once

  @unit
  Scenario: A job delivered again after its writes counts nothing twice
    Given a history command that wrote every store
    When the same job is delivered again
    Then the log and every store are as they were

  @unit
  Scenario: An event another command records between two deliveries counts once
    Given a history command that wrote every store
    And another command that then records an event for one of its aggregates
    When the history job is delivered again
    Then every event of both commands counts once

  @unit
  Scenario: A known aggregate whose job is delivered again counts nothing twice
    Given an aggregate with an event another command recorded
    When a history command brings in a new event for it and its job is delivered three times
    Then every event counts once

  @unit
  Scenario: A retry with fewer aggregates adds no row a second time
    Given a history command that wrote every store
    And one of its aggregates that is refused since then
    When the history job is delivered again
    Then the rows that add up are as they were

  @unit
  Scenario: A retry with fewer aggregates loses no row of the others
    Given a history command of 5,100 events whose second insert of rows that add up was refused
    And one of its aggregates that is refused since then
    When the history job runs again
    Then the rows of the other aggregate's last 100 events are added

  @unit
  Scenario: An event the log does not show yet is folded in
    Given an aggregate with an event another command recorded
    When a history command brings in two events for it and the log shows only the first
    Then the fold holds all three events

  @unit
  Scenario: An event recorded while history is written is not lost
    Given a history command that is writing its folds
    When another command records an event for one of the aggregates before the job ends
    Then the fold holds that event and those of the history command

  @unit
  Scenario: A command that holds an event twice stores it once
    Given a history command with two events under one key
    When its job runs
    Then the log and every store hold the first of them only

  @unit
  Scenario: Two commands sent at the same moment count an event once
    Given two history commands of the same millisecond with the same event
    When both jobs run
    Then the log and every store hold the event once

  @unit
  Scenario: A long fold leaves the process to other work in between
    Given a history command whose events of one aggregate take long to fold
    When its job folds them, for a new aggregate and for one another command wrote to
    Then the process does other work before the last event is folded

  @unit
  Scenario: A history command does not coalesce its appends
    Given a command registered with `history` and a coalescing bound
    When its pipeline is registered
    Then the registration is refused

  @unit
  Scenario: A pipeline with rows that span aggregates takes no history command
    Given a pipeline whose fold is keyed by something other than its aggregate
    When a history command runs on it
    Then it is refused, and nothing is stored

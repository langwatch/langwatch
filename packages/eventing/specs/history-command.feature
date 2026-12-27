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
  Scenario: An aggregate another command wrote to takes the projection lanes
    Given an aggregate with an event another command recorded
    When a history command brings in that event again and a new one
    Then only the new event is added to the log, and it is folded onto the stored state

  @unit
  Scenario: A retry of a mixed batch hands the known aggregate over once
    Given an aggregate with an event another command recorded
    When a history command brings in a new event for it and a new aggregate
    And one store refuses the first write
    Then its job runs again and every event counts once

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

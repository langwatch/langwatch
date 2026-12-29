Feature: The evaluations of old traces come in together
  An import of old traces sends their finished evaluations many at a time. Each leaves the rows its
  own report would leave, and nothing reacts to it.
  Decisions: dev/docs/adr/289-old-traces-come-in-through-an-import-door.md

  @integration
  Scenario: Evaluations imported together leave the rows their own reports would
    Given a scored, a failed, a skipped and a guardrail evaluation of old traces
    When they are imported together
    Then the runs, their events, their analytics and their rollup rows are those of one report each
    And no job is left for anything that reacts to an evaluation

  @integration
  Scenario: An import retried after a refused write counts no evaluation twice
    Given an import whose write of the runs, of the analytics or of the rollup is refused once
    When its job runs again
    Then the rows are those of an import that was never refused

  @integration
  Scenario: Evaluations whose import is delivered again count once
    Given an import of evaluations that was stored, and a live report that followed for one of them
    When the import's job is delivered again
    Then each evaluation counts once, and the live report stays

  @integration
  Scenario: Evaluations imported onto live ones count once
    Given evaluations that were reported live
    When an import brings them in again beside new ones, and its job is delivered twice
    Then each evaluation counts once

  @integration
  Scenario: An evaluation of a trace deleted forever is not imported
    Given an import with an evaluation of a kept trace and one of a trace deleted forever
    When it is imported
    Then only the kept trace's evaluation is stored

  @unit
  Scenario: A large import is sent in commands the queue can carry
    Given 2,500 evaluations, or evaluations with very long inputs
    When they are cut into commands
    Then each command holds at most 1,000 evaluations and about 4 million characters
    And every evaluation is in one command, in the order given

  @unit
  Scenario: Evaluations of many weeks are sent in several commands
    Given 120 evaluations, each a week older than the next
    When they are cut into commands
    Then no command covers more than 50 different weeks

  @integration
  Scenario: Evaluations of many weeks are all stored
    Given 200 evaluations, each a week older than the next
    When they are imported together
    Then every one of them has its run and its analytics

  @unit @integration
  Scenario: Evaluations sent twice at once count once
    Given the same evaluations sent again before the first job ran
    When both jobs run
    Then they run one after the other, and the second one adds nothing

  @integration
  Scenario: An evaluation named twice in one import counts once
    Given an import that holds the same evaluation id twice, with two results
    When its job runs
    Then the first result is stored, and counted once

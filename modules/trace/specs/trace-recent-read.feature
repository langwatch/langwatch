@traces
Feature: The evaluations of one trace share one read of it
  Each online evaluation reads the whole trace it judges, so a project with ten
  evaluations read every trace ten times within a second. A process now reads the
  trace once for all of them and keeps that copy for a minute, within a fixed
  number of bytes. The copy is kept under the version of the trace and the content
  rules it was read with, so it never stands in for a trace that changed.

  @unit
  Scenario: Evaluations that start together share one read
    Given ten evaluations ask for the same trace at the same time
    When the trace is read
    Then the store is read once
    And each evaluation has its own copy, so a change in one is not seen by another

  @unit
  Scenario: A late span is read
    Given a copy of a trace with two spans is held
    When a third span has been counted on the trace
    Then the next evaluation reads the trace again

  @unit
  Scenario: A trace that changed without a new span is read again
    Given a copy of a trace is held
    When the trace is updated
    Then the next evaluation reads the trace again

  @unit
  Scenario: A read that missed part of the trace is not kept
    Given the trace counts three spans and only two of them are stored so far
    When an evaluation reads the trace
    Then no copy is kept, and the next evaluation reads the trace again

  @unit
  Scenario: A read that answered a preview is neither shared nor kept
    Given a large value of the trace is stored apart and could not be read, so its preview stands in
    When other evaluations wait for that read, or ask after it
    Then each of them reads the trace for itself

  @unit
  Scenario: The trace read of an evaluation uses the copies
    Given two evaluations ask the trace module for the same trace, one after the other
    When both allow a recent copy
    Then the store is read once
    And a reader who asks for the edited view reads for itself

  @unit
  Scenario: Two projects with the same trace id each get their own trace
    Given two projects hold a trace with the same id, span count and time of change
    When an evaluation of each asks for it
    Then each gets the trace of its own project

  @unit
  Scenario: A trace over eight megabytes is not kept
    Given a trace whose copy would take more than eight megabytes
    When two evaluations ask for it, one after the other
    Then each reads the store, and no copy is held

  @unit
  Scenario: A copy is only answered to readers with the same content rules
    Given a copy read with the trace's input hidden is held
    When a reader who may see the input asks for the trace
    Then the trace is read again for that reader

  @unit
  Scenario: A deleted or archived trace is never answered from a copy
    Given a copy of a trace is held
    When the trace is deleted or archived
    Then the next evaluation asks the store, which hides it

  @unit
  Scenario: The copies of a process stay within a fixed number of bytes
    Given the copies held fill the limit
    When another trace is read
    Then the oldest copy is dropped first
    And every copy is dropped after a minute

  @unit
  Scenario: A trace is read where its summary says it is filed
    Given the summary holds the time of the trace
    When an evaluation reads the trace
    Then the read is bounded by that time
    And a trace not found there is read again without a time

  @integration
  Scenario: Ten evaluations of one trace read ClickHouse as often as one
    Given a trace stored in ClickHouse, and its summary in the fold cache
    When ten evaluations ask for it at the same time
    Then the trace is selected from ClickHouse once
    And a deleted trace is no longer answered

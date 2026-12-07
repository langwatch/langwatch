Feature: The eventing member holds one process store in every role
  The producer role holds the process store too, so every role reads and
  writes one process store (Alex, 2026-09-27).

  @unit
  Scenario: The producer role holds the process store too
    Given a process that states the producer role
    When its eventing member is built
    Then the member supplies a process store beside its producer-only event store

  @unit
  Scenario: A registry is handed the role's event read seat like any store
    Given a process whose eventing reads the event log
    When a repository registry reads the event read seat member
    Then it is handed eventing's one-event read seat

  @unit
  Scenario: A role that reads no event log hands a seat that refuses by name
    Given a process whose eventing has no event log, or no eventing at all
    When a repository reads one event through the event read seat member
    Then the read is refused naming the event read seat, and building the member never fails

  @unit
  Scenario: The consuming role stamps each event_log row with its retention class
    Given the consuming role built with the worker's event-log retention classifier
    When it appends a control-plane fact and a trace event
    Then the fact is stamped to keep forever and the trace event ages with the retention default

  @unit
  Scenario: An event-log read declared a full scan reaches the ClickHouse member declared
    Given the consuming role over the routed ClickHouse member
    When eventing reads a long-lived aggregate's whole history with no time bound
    Then the member receives the read declared as a full scan, so it logs no cold-scan warning

  @unit
  Scenario: An event-log read's own ClickHouse settings reach the ClickHouse member
    Given the consuming role over the routed ClickHouse member
    When eventing reads a page of an aggregate's history with settings of its own
    Then the member receives the read with those settings

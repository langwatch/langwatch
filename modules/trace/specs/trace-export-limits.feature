@trace @export
Feature: Trace export limits
  As a project owner
  I want trace exports bounded by rate and by concurrency
  So that one project cannot spend the whole database on scans

  @unit
  Scenario: A refused export tells the caller how long to wait
    Given a project that has used its exports for the minute
    When it starts another export
    Then the answer is 429 trace_export_rate_limited
    And the answer carries a Retry-After header in whole seconds

  @unit
  Scenario: A long selection is split over several query parameters
    Given more selected traces than one query parameter takes
    When their ids are bound to a query
    Then every id is bound once, over as many parameters as it takes

  @integration
  Scenario: An export of the most traces a request may name reads them all
    Given 10,000 selected traces
    When they are exported page by page
    Then every selected trace that is stored is read once
    And no other trace is read

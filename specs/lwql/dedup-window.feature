Feature: A pass over the traces of a period reads only the traces of that period
  The traces view picks each trace's newest version before a statement's dates apply, so counting
  or listing one day of traces read every trace of the project. The view has a windowed twin that
  takes the two dates inside that step: it reads every version of each trace that has any version
  between them, picks the newest, and the statement's own WHERE still decides on it. A batch-level
  online evaluation and the cost estimate count and list traces this way.
  Why: modules/analytics/adrs/006-stock-widget-views-latest-in-order.md, amendment 2026-12-23.

  @unit
  Scenario: The traces view gets a windowed twin
    Given the shipped catalogue
    When its views are provisioned
    Then traces gets a twin named traces__window, and no other view does
    And the twin is its view, whose dedup reads the versions of each trace with any version between {lwql_window_from} and {lwql_window_to}
    And the restricted identity may SELECT from it

  @unit
  Scenario: A read of traces bounded on both sides goes to the windowed twin
    Given a statement whose WHERE bounds OccurredAt below and above with values that hold for the whole query
    When a pass sends it
    Then traces is read through its twin between those dates, under the name the statement gave it
    And the statement keeps its own WHERE
    And with several bounds on one side the twin takes the tightest

  @unit
  Scenario: A read of traces that is not bounded on both sides is sent as written
    Given a statement with one bound, none, a bound under OR, a bound that may be NULL, a bound on another column, or a WITH named traces
    Or one with traces on the right of an ASOF JOIN, which picks the nearest trace before the WHERE applies
    When a pass sends it
    Then traces is read as written

  @unit
  Scenario: Count, key and sample passes read the windowed twin
    Given a statement over the traces of one day
    When a count, a key pass of the ids alone, a sample, or the first step of a two-step pass runs
    Then each reads traces__window
    And a page pass still reads traces__ids, cut by its own traces

  @unit
  Scenario: A probe reads the statement as written
    Given a statement over the traces of one day
    When a probe asks for its columns, which returns no row
    Then it is one read of the statement as written, since the twin would read the period's traces to plan it

  @unit
  Scenario: A period with too many traces for the memory limit is read as written
    Given a period with so many traces that the twin's list of them passes the memory limit
    When a count, a key or a sample pass over it is refused for memory
    Then the pass reads the statement as written and returns its rows
    And a pass whose statement as written is refused for memory too, or a page pass, is refused

  @unit
  Scenario: A period refused for memory is read as written for ten minutes
    Given a pass over a period that the twin was refused for memory on
    When the next page of that period is asked for within ten minutes
    Then it reads the statement as written at once
    And another project's period, and the same one after ten minutes, reads the twin

  @unit
  Scenario: A pass reads traces as written while the windowed twin is not readable
    Given a deployment where the twin is not provisioned yet, or its grant has not landed
    When the twin read is refused as an unknown table function
    Then the pass reads the statement as written and returns its rows

  @integration
  Scenario: An upgraded deployment without the windowed twin still answers
    Given a ClickHouse where traces__window is not granted yet, or does not exist
    When a count, key or sample pass over traces between two dates runs as the restricted user
    Then it answers the same rows as with the twin, from the statement as written

  @unit
  Scenario: A caller cannot read the windowed twin directly
    Given a statement that names traces__window, or supplies lwql_window_from or lwql_window_to
    When it is validated
    Then it is refused

  @integration
  Scenario: A trace whose start time moved across the period's edge is counted by its newest version
    Given a trace whose newest version starts outside the period and an older one inside it
    And a trace whose newest version starts inside the period and an older one outside it
    And a trace with the same newest version written twice
    When a count, a key and a sample pass run over the period
    Then the first is in none of them, and the second and the third are in each once
    And each pass returns exactly the rows the read as written returns

  @integration
  Scenario: A period that ends in a repeated local hour keeps that hour's traces
    Given a server in Europe/Amsterdam, where 02:30 on 25 October 2026 is both 00:30 and 01:30 UTC
    And traces that start at 00:15, 01:15 and 01:45 UTC
    When a count and a key pass read up to 01:30 UTC
    Then both hold the first two traces, as the read as written does

  @integration
  Scenario: The windowed twin returns only the calling tenant's rows
    Given two tenants with traces in the same period
    When one reads traces__window over that period
    Then it gets its own traces and none of the other's

  @integration
  Scenario: Counting and listing one day of a long history reads that day alone
    Given a project with 12,600 traces over nine weeks
    When a count and a key pass read one day with a condition on an attribute
    Then each reads a small share of what the read as written reads
    And each uses less than half the memory of the read as written

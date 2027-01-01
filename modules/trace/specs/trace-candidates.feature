Feature: The stored traces of a project are listed page by page for a background job
  A job over stored traces, such as an online evaluation's backfill (ADR-277), needs the ids and
  times of a project's traces over a range without reading the project's history. The listing reads
  trace_analytics, which is ordered by project, time and trace, newest first, and goes on after the
  last trace of the page before. It lists the traces the evaluation trigger would judge: with an
  origin, not made by an evaluation's own run, and not removed.

  @integration
  Scenario: A page of stored traces lists the newest first and the next page goes on after it
    Given five traces of a project over two days and a trace of another project
    When the traces are listed in pages of two
    Then the pages hold each of the five traces once, newest first
    And the other project's trace is in none

  @integration
  Scenario: A trace with several stored versions is read at its newest
    Given a trace stored twice at the same time, the later version with a conversation
    When it is listed and sampled
    Then both reads name its conversation

  @integration
  Scenario: A listed trace says when a guardrail blocked it without an output
    Given traces a guardrail blocked, with an output, without one, and with one that came later
    When they are listed and sampled
    Then only the blocked ones that have no output now are marked

  @integration
  Scenario: The listing leaves out what the evaluation trigger does not judge
    Given a trace with no origin, a trace an evaluation's own run made and a removed trace
    When the project's traces are listed, counted and sampled
    Then none of the three is read

  @unit
  Scenario: A trace an agent judge left its spans in stays listed
    Given a customer's trace with the spans of an agent judge under it
    When the project's traces are listed
    Then the trace is among them

  @integration
  Scenario: A page reads its own day, not the project's history
    Given a project with traces over 20 weeks
    When a page of the last day is listed
    Then the read touches a small part of the project's rows

  @integration
  Scenario: A sample is spread over the range and is the same on every read
    Given 400 traces over 20 days
    When one in ten is sampled twice
    Then both samples hold the same traces, from the first and the second half of the range

  @integration
  Scenario: The traces with a thumbs down are listed by their latest vote
    Given traces with a thumbs down, a thumbs up, a down changed to an up or to half a vote, and an older thumbs down
    When the thumbs down of a range are listed
    Then only the first is listed
    And a removed trace is never listed

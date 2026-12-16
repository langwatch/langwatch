Feature: LangWatch SQL leaves out archived and deleted traces, whatever column names the trace
  A trace a person archived or deleted forever is hidden from every LangWatch SQL view, not only
  from those whose table has a TraceId column. A log record names its trace in two columns, a
  simulation run and a coding session list several, and an annotation lives in PostgreSQL.
  Decision: dev/docs/adr/217-archive-traces-and-erase-them-on-request.md.

  @unit
  Scenario: No view exposes a trace id the removals do not reach
    Given every view of the shipped catalogue
    When its exposed columns that name a trace are listed
    Then the view leaves removed traces out by that column, or blanks it and keeps the row

  @integration
  Scenario: The logs view leaves out a removed trace's log records
    Given log records correlated to a kept, an archived and a deleted trace, one that carries only the archived trace's own id, and one with no trace
    When a person queries the logs view
    Then it answers the kept trace's record and the one with no trace

  @integration
  Scenario: The simulations view leaves out a run of a removed trace
    Given a run of two kept traces, a run of a kept and an archived trace, and a run with no trace
    When a person queries the simulations view
    Then the run of the archived trace is left out, its transcript with it
    And the other two runs are answered

  @integration
  Scenario: A coding session stays and stops naming its removed traces
    Given a coding session of a kept and an archived trace
    When a person queries the coding sessions view
    Then the session is answered with the kept trace alone in its TraceIds

  @integration
  Scenario: A view over PostgreSQL leaves out a removed trace's rows
    Given annotations on a kept and an archived trace
    When a person queries the annotations view
    Then only the kept trace's annotation is answered

  @integration
  Scenario: Governance spend keeps a deleted trace's cost without naming the trace
    Given hourly governance KPIs of a kept trace that cost 0.25 USD and a deleted one that cost 0.40 USD
    When a person sums the spend of the governance hourly KPIs view
    Then it is 0.65 USD
    And no row names the deleted trace

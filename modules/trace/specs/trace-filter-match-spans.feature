Feature: A trace filter is matched in memory with the trace's own span names
  An online evaluation's match plan checks span-name conditions on one settled trace. Trace reads
  the trace's span names, types and statuses for that tenant and trace only, and
  TraceApi.matchesFilterQuery takes them beside the summary. ADR-239
  (dev/docs/adr/239-online-evaluation-trace-matching.md).

  @unit
  Scenario: A span-name filter matches a trace that has a span of that name
    Given a trace with spans named "plan" and "issue_refund"
    When the filter "spanName:\"issue_refund\"" is matched with those spans
    Then it matches

  @unit
  Scenario: A negated span-name filter matches a trace with no span of that name
    Given a trace with a span named "plan"
    When the filter "NOT (spanName:\"issue_refund\")" is matched with those spans
    Then it matches

  @unit
  Scenario: A span-name filter fails closed when no spans were read
    Given a trace whose spans were not read
    When the filter "spanName:\"issue_refund\"" is matched
    Then it does not match

  @integration
  Scenario: The span read returns names, types and statuses of one trace only
    Given two traces of one project and a trace of another project, each with spans
    When the match spans of the first trace are read
    Then each of its spans comes back with its name, its span type and its status
    And no span of the other traces is returned

  @integration
  Scenario: A span read past its row cap says it is not the whole trace
    Given a trace with more spans than the span read's row cap
    When the match spans of that trace are read
    Then the read says it is not the whole trace

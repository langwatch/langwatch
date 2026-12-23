Feature: Another module reads the names and durations of named traces
  TraceApi.findTraceHeadlines answers, for up to 50 named traces of one project,
  each trace's latest name and duration from its summary, and never its input,
  output or cost. A trace with no name reads no name. An unknown or removed trace
  is absent from the answer. The online evaluation Results tab titles its latest
  results with them.

  @integration
  Scenario: Trace answers each named trace's latest name and duration
    Given a trace renamed from "Draft" to "Reschedule" that took 192 seconds
    And a trace with no name that took 840 milliseconds
    And a trace that was archived
    When a module asks for the headlines of those traces and an unknown one
    Then "Reschedule" reads 192000 milliseconds and the nameless one reads no name and 840 milliseconds
    And the archived and the unknown traces are absent

  @unit
  Scenario: A headline lookup naming more than 50 traces is refused
    When a module asks for the headlines of 51 traces
    Then the lookup is refused before any read

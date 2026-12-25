Feature: The full span read behind the trace views returns the whole trace

  The raw JSON, prompts, terminal, conversation steps, edit diff and
  LLM-optimised views read every span of a trace through one full span read.
  It used to share the 512-span ceiling of the read-time derivations, so a
  larger trace lost its later spans in those views with no sign, while the
  waterfall showed them. The read now has its own ceiling, sized from a
  measurement (langwatch/tasks#325), and still stays bounded so a looping
  trace id cannot load the read without limit.

  @unit
  Scenario: A trace larger than the derivation ceiling is read whole
    Given a trace holding more spans than the read-time derivation ceiling
    When its spans are read through the span read service
    And its normalised spans are read from span storage
    Then both reads return every span of the trace

  @unit
  Scenario: A trace larger than the full span read ceiling is cut at that ceiling
    Given a trace holding more spans than the full span read ceiling
    When its spans are read through the span read service
    Then the read asks ClickHouse for no more rows than the ceiling
    And it returns exactly that many spans, earliest first

  @unit
  Scenario: A caller's own limit can lower the ceiling but never raise it
    Given a trace holding more spans than the full span read ceiling
    When a caller reads it with a limit below the ceiling
    Then the read asks ClickHouse for that limit
    When a caller reads it with a limit above the ceiling
    Then the read asks ClickHouse for the ceiling

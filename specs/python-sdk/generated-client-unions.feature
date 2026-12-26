Feature: The generated Python client reads every answer its types allow
  As a Python SDK user who calls the generated REST client
  I want an answer the API may give to be read, not refused
  So that reading a trace, an evaluation or a trigger does not raise

  @unit
  Scenario: A field that takes a list of constants reads each of them
    Given a field published as a list of constants, such as a span type, an evaluation status or an alert's time period
    When an answer or a request carries any one of them
    Then the generated model reads it, and writes the same JSON back

  @unit
  Scenario: A constant the API does not publish is refused by name
    When an answer carries a value outside the list
    Then the error names the field, the values it takes and the value it got

  @unit
  Scenario: A trace is read whatever its spans and evaluations hold
    Given a trace whose spans have any type and any kind of input
    When the trace is read with the generated client
    Then every span and evaluation is read, and nothing of the answer is lost

  @unit
  Scenario: A graph alert still reads as the dict it was
    Given code that reads a trigger's graph alert by key, since it came back as a plain dict
    When the graph alert is read as its model
    Then reading it by key, with get, with in, in a loop, by its values or length and into a dict still works
    And it equals a dict with the same fields

  @unit
  Scenario: A request with a constant is sent as written
    When a request body is built with any constant its type names
    Then the JSON sent carries that constant unchanged

  @unit
  Scenario: Generating the client fails when a parser cannot do what its type says
    Given a generated parser that stops at the first constant, or a model whose import was not generated
    When the generated client is checked
    Then the check fails and names the file and the line

  @unit
  Scenario: Generating the client fails when there is no client to check
    Given a folder that is missing or holds no generated client
    When the generated client is checked
    Then the check fails, and the client in the SDK is left as it was

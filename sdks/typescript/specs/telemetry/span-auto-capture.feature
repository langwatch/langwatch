Feature: withActiveSpan captures span input and output automatically
  As a developer instrumenting code with the TypeScript SDK
  I want withActiveSpan to record what went into and came out of a span
  So that my traces show inputs and outputs without a setInput or setOutput call on every span

  Background:
    Given the SDK records spans to an in-memory exporter

  @unit
  Scenario: A span records the returned value as its output
    When a withActiveSpan callback returns "Hello, Alice!"
    Then the span output is the text "Hello, Alice!"
    And the span has no input

  @unit
  Scenario: Arguments passed after the callback are the span input
    When withActiveSpan is called with the argument { name: "Alice" } after its callback
    Then the callback receives the argument
    And the span input is the json value { name: "Alice" }

  @unit
  Scenario: The global data capture setting limits what is recorded
    Given setupObservability sets dataCapture to "none", "input", "output" or "all"
    When a withActiveSpan callback takes an argument and returns a value
    Then the span records only what that setting allows

  @unit
  Scenario: A span's own dataCapture overrides the global setting
    Given the global dataCapture is "none"
    When withActiveSpan is called with the option dataCapture "all"
    Then the span records its input and output

  @unit
  Scenario: Input and output set by the callback are kept
    When the callback calls setInput and setOutput and returns another value
    Then the span keeps the input and output the callback set

  @unit
  Scenario: A callback that throws records the error and no output
    When a withActiveSpan callback throws
    Then the span status is ERROR
    And the span has no output
    And the error reaches the caller

  @unit
  Scenario: A value that cannot be serialised never breaks the caller
    When a withActiveSpan callback returns a circular object, or takes a BigInt or an object whose toJSON throws
    Then the caller gets its value back
    And the span ends with status OK

  @unit
  Scenario: A result whose values come later records no output
    When a withActiveSpan callback returns a generator, an async iterator, a stream or a fetch Response
    Then the span records no output
    And a plain object, an array or a string is still recorded as the output

  @unit
  Scenario: startActiveSpan does not capture the return value
    When a startActiveSpan callback ends its span and returns a value
    Then the span has no output

  @integration
  Scenario: setupObservability's dataCapture reaches withActiveSpan spans
    Given setupObservability is called with dataCapture "all"
    When a withActiveSpan callback greets the argument { name: "Alice" }
    Then the exported span carries the input {"type":"json","value":{"name":"Alice"}}
    And the exported span carries the output {"type":"text","value":"Hello, Alice!"}

  @unit
  Scenario: The experiment errors load from the root langwatch entry
    When ExperimentNotFoundError, ExperimentTimeoutError and ExperimentRunFailedError are imported from "langwatch"
    Then each is the class the experiments API throws

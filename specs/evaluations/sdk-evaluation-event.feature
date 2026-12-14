Feature: Our SDKs send evaluations as OpenTelemetry's gen_ai.evaluation.result
  The Python, TypeScript and Go SDKs record a manual evaluation as a `gen_ai.evaluation.result`
  span event on the span it evaluates: the convention's attributes, plus the
  `langwatch.evaluation.*` extension for what the convention lacks (ADR-231). Their public calls
  (`add_evaluation`, `addEvaluation`, `RecordEvaluation`) keep their signatures. LangWatch reads
  the event as described in modules/evaluation/specs/otel-evaluation-result.feature.

  @unit
  Scenario: The Python SDK sends add_evaluation as a gen_ai.evaluation.result span event
    Given a span inside a trace
    When add_evaluation is called with a name, a score, a label, details, a pass and a type
    Then the span carries one gen_ai.evaluation.result event with those values
    And the event carries a generated evaluation id and the status "processed"
    And no attribute the caller left out is on the event

  @unit
  Scenario: The Python SDK sends a cost and an error on the event
    Given a span inside a trace
    When add_evaluation is called with a cost in US dollars and an exception
    Then the event carries the cost amount and currency
    And it carries the exception's class, its message and its stack trace

  @unit
  Scenario: The TypeScript SDK sends addEvaluation as a gen_ai.evaluation.result span event
    Given a LangWatch span
    When addEvaluation is called with a name, a score, a label, details, a pass and a type
    Then the span carries one gen_ai.evaluation.result event with those values
    And the event carries a generated evaluation id and the status "processed"

  @unit
  Scenario: The TypeScript SDK sends an error's class, message and stack trace
    Given a LangWatch span
    When addEvaluation is called with an Error
    Then the event carries the error's class, its message and its stack trace

  @unit
  Scenario: The Go SDK sends RecordEvaluation as a gen_ai.evaluation.result span event
    Given a LangWatch span
    When RecordEvaluation is called with a name, a score, a label, details and a pass
    Then the span carries one gen_ai.evaluation.result event with those values
    And the event carries the status "processed"

  @unit
  Scenario: The Go SDK sends a cost and an error on the event
    Given a LangWatch span
    When RecordEvaluation is called with a cost and an error
    Then the event carries the cost amount and currency, the error message and its stack trace

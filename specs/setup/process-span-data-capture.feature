Feature: What a platform process's spans record on their own
  As the team running LangWatch
  I want our own processes' spans to carry only what our code sets on them
  So that values our services return, which can hold customer data, stay out of our traces

  # The TypeScript SDK records a withActiveSpan callback's return value as the span output
  # unless dataCapture says otherwise. Every platform process composes its observability in
  # one place, so the default is set there.

  @unit
  Scenario: A process's spans record no input or output on their own
    Given a process that composes its observability with no dataCapture setting
    When it composes its observability
    Then the SDK is set up with dataCapture "none"

  @unit
  Scenario: A process configuration can choose what its spans record
    Given a process configuration that sets dataCapture to "output"
    When it composes its observability
    Then the SDK is set up with dataCapture "output"

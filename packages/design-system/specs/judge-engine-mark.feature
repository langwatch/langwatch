Feature: An evaluator's engine has one mark
  The engine picker and the evaluator cards draw an engine with the same icon and colour.

  @integration
  Scenario: Every engine draws its own mark
    When the mark of each engine renders
    Then each one is a different icon, hidden from assistive technology

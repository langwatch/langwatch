Feature: A spinner stays round
  A spinner drawn in a row beside long text keeps its own width, so it never turns into an oval.

  @unit
  Scenario: A spinner beside text that wraps keeps its width
    Given a row with a small spinner and a sentence long enough to wrap
    Then the spinner does not shrink to make room for the text

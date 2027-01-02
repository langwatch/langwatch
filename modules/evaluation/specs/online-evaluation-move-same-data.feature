Feature: A judge is asked the same after the upgrade gave its online evaluation a query
  The upgrade gives every online evaluation a query and keeps its mappings, so what a judge is
  asked, whether it runs and what the evaluation reports stay the same. This holds for every name
  a person gives a field, names a query or an evaluator treats in its own way among them.
  ADR-246, ADR-274.

  @unit
  Scenario: A moved judge is asked the same and ends the same
    Given online evaluations on an LLM judge and on a decision judge, on traces and conversations
    And a question that reads a field of any name, holding text, no value, a list or a number
    When the upgrade moves them and the new editor is on
    Then the judge gets the same question and the same texts as before the move
    And the evaluation ends the same, also where it skips

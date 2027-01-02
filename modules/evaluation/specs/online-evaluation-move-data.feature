Feature: Code and workflow evaluations get the same data from a query as from their mappings
  An online evaluation that runs code or a workflow passes its data through as it is, under the
  names a person chose. The upgrade gives the evaluation a query and keeps its mappings, so its
  data stays the same. A query that selects the same fields hands them over under the same names,
  also when a name is one a built-in evaluator treats in its own way, such as conversation.
  ADR-246, ADR-274.

  @unit
  Scenario: A moved code or workflow evaluation gets the data its mappings gave it before
    Given a code or a workflow evaluation that judges a trace or a conversation on its mappings
    And a field called conversation, or any other name, mapped to any source
    When the upgrade gives the evaluation its query
    Then the evaluator gets every field with the value it had before the move

  @unit
  Scenario: A query that selects the mapped fields gives code and a workflow the same data
    Given a code or a workflow evaluation with a text field mapped as conversation
    When a query selects the same text as conversation
    Then the evaluator gets the same data as from the mapping

  @unit
  Scenario: Code and a workflow read every value a query selects as selected
    Given a query that selects text, empty text, null, a number, a list or an object under any name
    When the data of a code evaluator or a workflow evaluator is built from the query's variables
    Then every variable reaches it under its name with the value the query gave

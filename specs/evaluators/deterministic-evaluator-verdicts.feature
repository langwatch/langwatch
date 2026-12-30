Feature: Verdicts of the evaluators that call no model
  As someone checking agent output with Exact Match or Valid Format
  I want the verdict to follow the value, not how it is written
  So that a wrong refund total fails and empty or comment-only code is never passed

  # Bindings: services/langevals/tests/deterministic/test_deterministic_evaluator_verdicts.py

  @integration
  Scenario: Exact Match compares JSON objects and arrays by value
    Given an output and an expected output that are JSON objects or arrays
    When Exact Match evaluates them through the evaluate route
    Then {"refund_total": 499.5} against {"refund_total": 49.95} fails
    And an indented object against the same compact object passes
    And objects with the same keys in another order pass
    And true never equals 1 inside an object
    And arrays in another order fail
    And an object against an array fails
    And string values follow the default case, trim and punctuation settings

  @integration
  Scenario: Exact Match follows its case setting inside JSON values
    Given {"status": "Approved"} and {"status": "approved"}
    When Exact Match evaluates them with case_sensitive on
    Then it fails

  @integration
  Scenario: Exact Match leaves text that is not JSON on both sides to its text comparison
    Given a JSON object against the same object written as a Python dict
    And two identical texts holding NaN, which is not JSON
    When Exact Match evaluates them with its default settings
    Then it passes, as it did before JSON was compared by value

  @integration
  Scenario: Exact Match compares JSON numbers exactly and survives deep nesting
    Given two JSON objects whose integers differ past floating point precision
    And two identical arrays nested 600 levels deep
    When Exact Match evaluates each pair
    Then the integers do not match
    And the nested arrays match instead of failing with an error

  @integration
  Scenario: Exact Match still compares plain text with its text settings
    Given the output "  Hello!  " and the expected output "hello"
    When Exact Match evaluates them with its default settings
    Then it passes

  # Valid Format is a guardrail, and a guardrail reads a skip as a pass.
  @integration
  Scenario: Valid Format fails output that is only whitespace
    Given an output holding only spaces and line breaks
    When Valid Format evaluates it for json, markdown, python or sql
    Then it fails with score 0

  # An empty string is how a trace with no output arrives.
  @integration
  Scenario: Valid Format skips an empty output
    Given an empty output
    When Valid Format evaluates it
    Then the result is skipped, as for any evaluator missing its input

  @integration
  Scenario: Valid Format fails Python or SQL that holds only comments
    Given a Python output holding only comments, or a SQL output holding only comments
    When Valid Format evaluates it
    Then it fails with score 0 and says there is no code, only comments

  @integration
  Scenario: Valid Format still passes real Python and SQL
    Given Python or SQL code that starts with a comment
    When Valid Format evaluates it
    Then it passes

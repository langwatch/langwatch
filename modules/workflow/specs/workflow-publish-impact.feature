@workflow
Feature: The Publish dialog says what a new workflow version changes
  A workflow evaluator follows the latest published workflow version unless it is pinned
  (ADR-267). Before a person publishes, the Publish dialog lists the online evaluations and
  guardrails that run the workflow's evaluators: those that follow it change with the publish,
  pinned ones stay on their version.

  Background:
    Given a project with a workflow that backs an evaluator

  @integration
  Scenario: The Publish dialog lists the online evaluations and guardrails the new version changes
    Given an enabled online evaluation, a guardrail monitor and a gateway guardrail run the evaluator
    And the evaluator follows the latest published workflow version
    When the person opens the Publish dialog
    Then it lists all three under "Publishing changes these online evaluations and guardrails"

  @integration
  Scenario: The Publish dialog lists pinned online evaluations and guardrails as not affected
    Given an online evaluation and a gateway guardrail run the evaluator
    And the evaluator stays on workflow version 1
    When the person opens the Publish dialog
    Then it lists both under "Not affected", each with "Stays on version 1"

  @integration
  Scenario: A guardrail read the person may not make leaves guardrails out of the Publish dialog
    Given an online evaluation runs the evaluator
    And the person may not read the project's gateway guardrails
    When the person opens the Publish dialog
    Then it lists the online evaluation and no gateway guardrail, with no error

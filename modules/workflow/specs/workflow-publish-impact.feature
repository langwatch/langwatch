@workflow
Feature: The Publish dialog says what a new workflow version changes
  A workflow evaluator follows the latest published workflow version unless it is pinned
  (ADR-269). Before a person publishes, the Publish dialog lists the online evaluations and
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

  @integration
  Scenario: A guardrail read refused after an earlier answer drops the guardrails it showed
    Given the Publish dialog listed a gateway guardrail
    And reading the gateway guardrails again is refused because the person may no longer read them
    When the dialog shows what publishing changes
    Then it lists no gateway guardrail, with no error

  @unit
  Scenario: A monitor at an evaluator label still on this workflow is listed by the version it runs
    Given an online evaluation runs the evaluator at the label "production"
    And the version carrying "production" is on this workflow and stays on workflow version 2
    And the evaluator itself has since moved to another workflow
    When the person opens the Publish dialog
    Then it lists the online evaluation under "Not affected" with "Stays on version 2"

  @unit
  Scenario: A gateway guardrail is listed by the evaluator version its guardrail monitor runs
    Given a gateway guardrail runs the evaluator through a guardrail monitor at a label
    And the version carrying that label stays on workflow version 2
    When the person opens the Publish dialog
    Then it lists the gateway guardrail under "Not affected" with "Stays on version 2"

  @unit
  Scenario: A gateway guardrail with guardrail monitors on different labels lists each one
    Given a gateway guardrail runs the evaluator through two enabled guardrail monitors
    And one monitor's label follows the latest version and the other's stays on workflow version 1
    When the person opens the Publish dialog
    Then it lists the guardrail once under changes and once under "Not affected", each named with its monitor

  @integration
  Scenario: The Publish dialog says it is checking while it reads the online evaluations
    Given the online evaluations are still being read
    When the person opens the Publish dialog
    Then it says "Checking online evaluations and guardrails"

  @integration
  Scenario: The Publish dialog offers a retry when it cannot read the gateway guardrails
    Given the gateway guardrails cannot be read for a reason other than the person's permissions
    When the person opens the Publish dialog
    Then it says it could not check what the publish changes and offers "Retry"
    And clicking "Retry" reads the gateway guardrails again

  @integration
  Scenario: The Publish dialog offers a retry when it cannot read the online evaluations
    Given the online evaluations cannot be read
    When the person opens the Publish dialog
    Then it says it could not check what the publish changes and offers "Retry"
    And clicking "Retry" reads the online evaluations again

  @unit
  Scenario: A publish that would stop a guardrail is refused and publishes nothing
    Given evaluator refuses the version, as a gateway guardrail could not run it
    When the person publishes that version
    Then the publish is refused with "evaluator_guardrails_stopped" and the workflow publishes nothing new
    And the version is published once evaluator no longer refuses it
    And evaluator is not asked about the first version a workflow publishes

  @unit
  Scenario: Unpublishing a workflow a guardrail runs is refused and it stays published
    Given a published workflow, and evaluator refuses as a gateway guardrail runs an evaluator on it
    When the person unpublishes the workflow
    Then it is refused with "evaluator_guardrails_stopped" and the version stays published
    And it is unpublished once evaluator no longer refuses it
    And evaluator is not asked about a workflow that publishes nothing, and nothing is written

  @unit
  Scenario: No guardrail is saved between the check of a publish and the publish
    Given a published workflow, and a gateway that may save a guardrail at any moment
    When another version is published, or the workflow is unpublished
    Then no guardrail is saved in the project from the check until the workflow is written

  @integration
  Scenario: A guardrail made while its workflow is published can run the version, or is refused
    Given a publish of a version that asks for more than the one before, with no guardrail on it
    When a guardrail the version could not run is created before the publish is written
    Then the guardrail waits for the publish, and is refused for the new version

  @integration
  Scenario: A publish made while a guardrail is moved to its evaluator is refused
    Given a guardrail being moved to the evaluator of a workflow, whose published version it can run
    When a version it could not run is published before the move is written
    Then the publish waits for the move, and is refused with "evaluator_guardrails_stopped"

Feature: A save of an evaluator keeps the gateway guardrails that run it
  A gateway guardrail runs an evaluator's latest version, or the version at a label, and gives it
  parts of the call (modules/gateway/specs/gateway-guardrail-evaluators.feature). A built-in check
  takes what it is given; code requires every variable it declares, a decision model needs every
  name in its prompt, and an LLM judge does not run on the gateway. So each save that changes an
  evaluator's type, config or workflow asks the gateway first, and is refused when a guardrail on
  the latest version could no longer run it. The gateway answers through a channel bound to its
  API, so it keeps depending on evaluator without a cycle.

  Background:
    Given a project whose gateway guardrails run its evaluators

  Rule: The save is refused, naming the guardrails

    @unit
    Scenario Outline: A save that stops a guardrail is refused
      Given a gateway guardrail that runs the latest version of "<before>"
      When the evaluator is saved as "<after>", which the guardrail could not run
      Then the save is refused with "evaluator_guardrails_stopped" and the guardrail's name
      And the evaluator and its versions are as they were

      Examples:
        | before                 | after                 |
        | langevals/basic        | code                  |
        | presidio/pii_detection | code                  |
        | langevals/basic        | langevals/exact_match |
        | code                   | code                  |
        | a decision model       | an LLM judge          |
        | a decision model       | one with a new name in its prompt |

    @unit
    Scenario: A save can be asked about before anything is written
      Given a gateway guardrail that could not run the evaluator as code
      When a save of it as code is only checked
      Then the check is refused with "evaluator_guardrails_stopped" and the guardrail's name
      And a check of a save the guardrail can run passes, and neither writes a version

    @unit
    Scenario: The refusal names a guardrail however long its name is
      Given a guardrail whose name has 128 characters, the longest the gateway saves
      When a save is refused for it
      Then the message holds the whole name
      And a refusal that names no guardrail still says that one runs the evaluator

    @unit
    Scenario: A save the guardrails can run goes through
      Given a gateway guardrail that runs the latest version of a check
      When the evaluator is saved as code the guardrail can run
      Then the evaluator is saved, with a new version

    @unit
    Scenario: A save that changes nothing a guardrail runs asks nothing of the gateway
      When an evaluator is renamed, or saved with the type and config it has
      Then the gateway is not asked and the evaluator is saved

    @unit
    Scenario: A push to copies that stops one guardrail writes none of them
      Given an evaluator changed into code, with two copies in other projects
      And a gateway guardrail that runs the second copy and could not run the code
      When the evaluator is pushed to its copies, or the second copy is synced
      Then the write is refused and both copies are as they were

    @unit
    Scenario: A restore that stops a guardrail is refused
      Given an evaluator whose first version is code, and a built-in check since
      And a gateway guardrail that runs its latest version and could not run the code
      When the first version is restored
      Then the restore is refused and the evaluator keeps its latest version

    @unit
    Scenario: A card is not shown for a change that would stop a guardrail
      Given an evaluator whose first version is code, and a built-in check since
      And a gateway guardrail that runs its latest version and could not run the code
      When Langy asks what a save as code, or a restore of the first version, would cost
      Then it is refused with "evaluator_guardrails_stopped", so no card is shown
      And both are answered once the guardrail can run the code

    @unit
    Scenario: A restore asks about the workflow version it brings back
      Given a workflow evaluator pinned to a version of its workflow, then unpinned
      When the pinned version is restored
      Then the gateway is asked about the evaluator at the pinned workflow version

    @unit
    Scenario: A copy becomes code when its source did
      Given an evaluator changed into code, with a copy
      When it is pushed to the copy
      Then the copy is code, with the same program

    @unit
    Scenario: A copy with no workflow does not become a workflow evaluator
      Given an evaluator changed into a workflow evaluator, with a copy made before that
      When it is pushed to the copy, or the copy is synced
      Then the write is refused for its missing workflow and the copy is as it was

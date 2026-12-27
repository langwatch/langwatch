Feature: A save of an evaluator keeps the gateway guardrails that run it
  A gateway guardrail runs an evaluator's latest version, or the version at a label, and gives it
  parts of the call (modules/gateway/specs/gateway-guardrail-evaluators.feature). A built-in check
  takes what it is given; code requires every variable it declares. So each save that leaves an
  evaluator as code, or as another check, asks the gateway first, and is refused when a guardrail
  on the latest version could no longer run it. The gateway answers through a channel bound to its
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

    @unit
    Scenario: A save the guardrails can run goes through
      Given a gateway guardrail that runs the latest version of a check
      When the evaluator is saved as code the guardrail can run
      Then the evaluator is saved, with a new version

    @unit
    Scenario: A save of the same check asks nothing of the gateway
      When the settings of a built-in check change, or an evaluator is renamed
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
    Scenario: A copy becomes code when its source did
      Given an evaluator changed into code, with a copy
      When it is pushed to the copy
      Then the copy is code, with the same program

Feature: A write of an evaluator keeps the gateway guardrails that run it
  A gateway guardrail runs an evaluator's latest version, or the version at a label, and gives it
  parts of the call (modules/gateway/specs/gateway-guardrail-evaluators.feature). A built-in check
  takes what it is given; code requires every variable it declares, a decision model needs every
  name in its prompt, and an LLM judge does not run on the gateway. So each save that changes an
  evaluator's type, config or workflow asks the gateway first, and is refused when a guardrail on
  the latest version could no longer run it. A label that is moved or removed, and a workflow that is
  published or unpublished, ask the same about the guardrails that run what they change. The gateway
  answers through a channel bound to its API, so it keeps depending on evaluator without a cycle.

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
    Scenario: No guardrail is saved on an evaluator between the check of a write and the write
      Given an evaluator, a copy of it and a workflow evaluator
      When one is saved, restored, pushed or synced, labelled, or pinned to a workflow version
      Then the gateway saves no guardrail on it from the check of the write until it is written

    @integration
    Scenario: Writes that hold the same evaluator's guardrails run one after the other
      Given a push to two copies that holds both of them
      When another write holds the same copies in the other order
      Then it waits for the push to end, and neither waits for the other for ever

    @integration
    Scenario: A write that fails while it holds the guardrails changes nothing
      Given a write that holds the guardrails of an evaluator
      When it has written a new version and the hold is then lost
      Then the evaluator and its versions are as they were

    @integration
    Scenario: A guardrail made while its evaluator is saved can run it, or is refused
      Given a save of an evaluator as code that no guardrail stands against
      When a guardrail the code could not run is created before the save is written
      Then the guardrail waits for the save, and is refused for the code

    @integration
    Scenario: A save made while a guardrail is moved to its evaluator keeps the guardrail running
      Given a guardrail being moved to an evaluator it can run
      When the evaluator is saved as code it could not run before the move is written
      Then the save waits for the move, and is refused with "evaluator_guardrails_stopped"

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
    Scenario: Pinning a workflow version that stops a guardrail is refused
      Given a workflow evaluator that follows its workflow
      And a gateway guardrail that runs it and could not run the version to pin
      When the published version is pinned
      Then the pin is refused with "evaluator_guardrails_stopped" and it still follows its workflow
      And it is pinned once the guardrail can run that version

    @unit
    Scenario: Following the latest workflow version is refused when it stops a guardrail
      Given a workflow evaluator pinned to a version of its workflow
      And a gateway guardrail that runs it and could not run it unpinned
      When it is set to follow the latest version
      Then the change is refused the same way and the pin stays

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

  Rule: A workflow version is published only when the guardrails on its evaluators keep running

    @unit
    Scenario: Publishing a workflow version that stops a guardrail is refused
      Given a workflow evaluator that follows its workflow, and a gateway guardrail that runs it
      And a new workflow version that requires an input the guardrail does not map
      When workflow asks whether that version can be published
      Then it is refused with "evaluator_guardrails_stopped", the workflow and the guardrail's name
      And a version the guardrail can run is not refused

    @unit
    Scenario: A publish asks about each label whose version follows the workflow
      Given an evaluator pinned to a workflow version, and "production" on a version that follows
      When workflow asks about a version a guardrail at "production" could not run
      Then the gateway is asked about "production" alone and the publish is refused
      And the refusal names "production"

    @unit
    Scenario: A publish that changes no evaluator asks nothing of the gateway
      Given an evaluator pinned to a workflow version, or one on another workflow
      When workflow asks whether a new version can be published
      Then the gateway is not asked and the publish goes on

    @unit
    Scenario: The refusal of a publish says how to keep the guardrail running
      When publishing a workflow version is refused for a guardrail
      Then the message names the guardrail and says to keep the evaluator on the version it runs
      And for a guardrail at a label it says to move that label to the new evaluator version too

    @unit
    Scenario: Unpublishing a workflow that a guardrail runs is refused, pinned or not
      Given a workflow evaluator that a gateway guardrail runs, following its workflow or pinned
      When workflow asks whether the workflow can be unpublished
      Then it is refused with "evaluator_guardrails_stopped", the workflow and the guardrail's name
      And it is not refused when no guardrail runs an evaluator on that workflow

    @unit
    Scenario: The refusal of an unpublish says what to change in the gateway
      When unpublishing a workflow is refused for a guardrail
      Then the message names the guardrail and says to choose another evaluator for it or remove it

  Rule: A label is moved or removed only when the guardrails on it keep running

    @unit
    Scenario: Moving a label that stops a guardrail is refused
      Given a check with "production" on its first version, and a second version that is code
      And a gateway guardrail at "production" that could not run the code
      When "production" is moved to the second version
      Then the move is refused with "evaluator_guardrails_stopped", the label and the guardrail's name
      And "production" is still on the first version

    @unit
    Scenario: Removing a label that stops a guardrail is refused
      Given a check with "production" on its first version, and a second version that is code
      And a gateway guardrail at "production" that could not run the code
      When "production" is removed, so the guardrail would run the latest version
      Then the removal is refused the same way and the label stays

    @unit
    Scenario: A card is not shown for a label that would stop a guardrail
      Given a check with "production" on its first version, and a second version that is code
      And a gateway guardrail at "production" that could not run the code
      When Langy asks what moving "production" to the second version would cost
      Then it is refused, so no card is shown, and it is answered once the guardrail can run the code

    @unit
    Scenario: A label the guardrails keep running at is moved and removed
      Given a gateway guardrail at "production" that can run both versions
      When "production" is moved to the second version, then removed
      Then both writes go through

    @unit
    Scenario: A label that changes nothing a guardrail runs asks nothing of the gateway
      Given a check whose second version has only a new name
      When "production" is moved from the first version to the second
      Then the gateway is not asked and the label moves

    @unit
    Scenario: The refusal says which label the guardrail runs at
      When moving "production" is refused for a guardrail
      Then the message names the guardrail and "production", and says to choose another label for it

    @integration
    Scenario: The deploy dialog says which guardrail a label move would stop
      Given a check with "production" on its first version
      When a member moves "production" to a version a guardrail could not run
      Then the dialog stays open and names the guardrail and the label

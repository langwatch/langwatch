Feature: An online evaluation runs an evaluator the project already has
  As a LangWatch user with evaluators in my library
  I want an online evaluation to run one of them as it is
  So that a workflow or shared evaluator needs no second copy

  Workflow in How to judge lists the project's workflow evaluators, and shows only where it has one.
  Picking one points the online evaluation at it: saving writes the evaluation, never the evaluator.
  An evaluator the form can write starts a new evaluation from Your evaluators on the start page
  (online-evaluation-templates.feature). An evaluation whose evaluator the form does not write opens
  with it already picked. Behind release_online_evaluations_editor.

  Background:
    Given a project with release_online_evaluations_editor on

  @integration
  Scenario: Workflow is offered only where the project has a workflow evaluator
    Given a project whose evaluators are all LLM judges, code or ready-made checks
    When the editor opens
    Then How to judge has no tile to pick one of the project's evaluators, and nothing to search or create one
    Given a project with a workflow evaluator too
    Then Workflow is offered and lists only the workflow evaluators
    And where the evaluators could not be read, it says so and offers Retry

  @unit
  Scenario: An evaluator shows as the engine it runs
    Given evaluators that run an LLM judge, a decision model, code, PII detection, a workflow and a ready-made check
    When an evaluation runs each as it is
    Then the tile picked is that engine's own
    And only the ready-made check, which no engine here writes, shows as Ready-made check

  @integration
  Scenario: A judge the form cannot show is kept, and can be written again
    Given a saved evaluation on a decision judge whose reasons on fail have descriptions
    When the member opens it
    Then Decision model is picked, over the evaluator it runs
    When the member picks another engine and comes back
    Then the evaluator is still there
    When the member picks Change
    Then a decision judge of the evaluation's own is written in its place

  @integration
  Scenario: An older evaluation keeps its ready-made check
    Given a saved evaluation on a ready-made content safety check
    When the member opens it
    Then Ready-made check is picked and names it, with nothing else to pick there
    And that holds in a project with workflow evaluators too
    And How to judge offers it to no new evaluation

  @integration
  Scenario: A new evaluation runs an evaluator from the project
    Given a project with a workflow evaluator
    When the member picks Workflow, then that evaluator, and turns the evaluation on
    Then the online evaluation is created on that evaluator with the evaluator's own check type
    And no evaluator is created or changed

  @integration
  Scenario: Save asks for an evaluator while none is picked
    Given Workflow with no evaluator picked
    When the member turns the evaluation on
    Then How to judge asks to pick an evaluator, and nothing is saved

  @unit
  Scenario: An evaluator that reads a field the query does not select cannot be saved
    Given an evaluator that needs contexts and a query selecting input and output
    When the evaluation is checked
    Then it names the evaluator and the missing field, and where to add it
    And an optional field that is missing holds nothing back, while an evaluator given none of its fields is held

  @integration
  Scenario: A picked evaluator says at once what the query does not give it
    Given an evaluator that needs a field the query does not select
    When the member picks it
    Then How to judge names the missing field before any save, and Test it stays blocked

  @integration
  Scenario: A picked evaluator with labels lets the member pick the version
    Given an evaluator with a deploy label on an earlier version
    When the member picks it and that label
    Then the evaluation is saved on that label
    And Test it says it would run another version until the changes are saved

  @integration
  Scenario: An existing evaluation is moved to another evaluator
    Given a saved evaluation with an LLM judge of its own
    When the member picks an evaluator of the project and saves
    Then the evaluation points at the picked evaluator on its latest version
    And its earlier evaluator gets no new version

  @integration
  Scenario: Saving with the code unchanged leaves a shared code evaluator alone
    Given a code evaluator that reads only the output and an evaluation on it whose query selects more
    When the member renames the evaluation and saves
    Then the evaluator gets no new version, so its other evaluations run as before

  @integration
  Scenario: Changing a shared evaluator names the evaluations that run it
    Given an evaluator that another online evaluation runs too
    When the member changes How to judge
    Then the form names that evaluation before any save, and says the change can reach it

  @integration
  Scenario: A workflow evaluation shows its evaluator and leaves it alone
    Given a saved evaluation whose evaluator is a workflow
    When the member opens its edit address
    Then Workflow is picked and names the evaluator, its kind and a link to its workflow
    And saving writes the query and keeps the evaluator, its check type and its settings

  @integration
  Scenario: A workflow evaluation is given a judge written in the editor
    Given a saved evaluation whose evaluator is a workflow
    When the member picks LLM judge, writes a prompt and saves
    Then a new evaluator is created and the evaluation points at it
    And the workflow evaluator gets no new version

  @integration
  Scenario: Test it runs the evaluator picked
    Given an evaluation on a workflow evaluator and one on a ready-made check
    When the member runs the test of each
    Then the test names that evaluator's type, its settings and its workflow

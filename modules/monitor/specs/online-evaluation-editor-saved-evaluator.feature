Feature: An online evaluation runs an evaluator the project already has
  As a LangWatch user with evaluators in my library
  I want an online evaluation to run one of them as it is
  So that a specialised, workflow or shared evaluator needs no second copy

  Specialised model in How to judge lists the project's evaluators. Picking one points the online
  evaluation at it: saving writes the evaluation, never the evaluator. An evaluation whose
  evaluator this form does not write, such as a workflow, opens with it already picked. Behind
  release_online_evaluations_editor.

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: The list holds the evaluators that can judge one trace
    Given a project with built-in, code and workflow evaluators, and one that compares two outputs
    When its evaluators are offered
    Then each is named with its kind
    And the one that compares two outputs is left out
    And a search narrows the list by name or by kind

  @integration
  Scenario: A new evaluation runs an evaluator from the project
    Given a project with a specialised evaluator
    When the member picks Specialised model, then that evaluator, and turns the evaluation on
    Then the online evaluation is created on that evaluator with the evaluator's own check type
    And no evaluator is created or changed

  @integration
  Scenario: Save asks for an evaluator while none is picked
    Given Specialised model with no evaluator picked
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
  Scenario: An evaluator created from the editor comes back picked
    Given Specialised model with no evaluator picked
    When the member picks Create an evaluator and saves one
    Then the editor shows it picked, with the rest of the form as it was
    And a new evaluator that cannot be read, or is gone, is said to have failed to load

  @integration
  Scenario: A workflow evaluator created from the editor does not leave it
    Given the steps to create an evaluator opened from the editor
    When the member creates a workflow evaluator
    Then the steps close and the editor picks it, without opening the studio

  @integration
  Scenario: A new workflow evaluator reads what the query selects
    Given the steps to create an evaluator opened from an evaluation whose query selects input and output
    When the member creates a workflow evaluator
    Then its workflow starts on input and output instead of a question, and its sample judge reads the output

  @integration
  Scenario: What the member changes while a new evaluator is read stays
    Given an evaluator just created from the editor and still being read
    When the member picks another way to judge
    Then the evaluator read afterwards does not replace it

  @integration
  Scenario: The list says when it is empty or could not be read
    Given a project with no evaluator, and one whose evaluators fail to load
    When the member picks Specialised model
    Then the first says there is no evaluator to pick yet
    And the second says the evaluators could not be loaded and offers Retry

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
    Then Specialised model is picked and names the evaluator, its kind and a link to its workflow
    And saving writes the query and keeps the evaluator, its check type and its settings

  @integration
  Scenario: A workflow evaluation is given a judge written in the editor
    Given a saved evaluation whose evaluator is a workflow
    When the member picks LLM judge, writes a prompt and saves
    Then a new evaluator is created and the evaluation points at it
    And the workflow evaluator gets no new version

  @integration
  Scenario: Test it runs the evaluator picked
    Given a workflow evaluator and a specialised one
    When the member picks each and runs the test
    Then the test names that evaluator's type, its settings and its workflow

Feature: The evaluator page
  With release_online_evaluations_editor on, an evaluator opens as a full page: /:project/evaluators/new
  for a new one and /:project/evaluators/:evaluatorId for a saved one. The page is the online
  evaluation editor's own How to judge and query, lent by monitor (monitor/specs/evaluator-editor.feature).
  Evaluators the page cannot write, such as ready-made langevals checks and workflows, keep opening
  in the drawer.

  Background:
    Given a member who manages evaluations opens the evaluators list

  @integration
  Scenario: New evaluator opens the page
    Given release_online_evaluations_editor is on
    When the member presses New Evaluator
    Then the browser goes to /:project/evaluators/new and no drawer opens

  @integration
  Scenario: A judge, code or PII evaluator opens its page
    Given release_online_evaluations_editor is on
    When the member opens an LLM judge, a code evaluator or a PII detection evaluator
    Then the browser goes to that evaluator's page and no drawer opens

  @integration
  Scenario: A ready-made evaluator opens in the drawer
    Given release_online_evaluations_editor is on
    When the member opens a ragas evaluator or a workflow evaluator
    Then the evaluator drawer opens

  @integration
  Scenario: Every evaluator opens in the drawer while the editor is off
    Given release_online_evaluations_editor is off
    When the member presses New Evaluator, then opens an LLM judge
    Then the drawers open as before

  @integration
  Scenario: A member who only views evaluations gets the drawer
    Given release_online_evaluations_editor is on
    And the member cannot manage evaluations
    When the member opens an LLM judge
    Then the evaluator drawer opens, since the page asks for evaluations:manage

  @integration
  Scenario: The page hands the address to the lent editor
    When /:project/evaluators/new?template=ID opens
    Then the lent editor is given the project and the template
    And /:project/evaluators/:evaluatorId gives it the project and the evaluator

  @unit
  Scenario: The evaluator pages ask to manage evaluations and sit behind the editor flag
    Then both pages ask for evaluations:manage and release_online_evaluations_editor

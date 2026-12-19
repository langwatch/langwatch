Feature: Online evaluations map every input a workflow or code evaluator reads
  A workflow or code evaluator reads its inputs under its own names, such as
  user_question or tools_usage. Nothing maps those names to trace fields on
  its own, so an online evaluation that leaves one unmapped used to run the
  evaluator on an empty value and store a score of zero.

  @unit
  Scenario: Saving an online evaluation with an empty mapping on a custom evaluator is refused
    Given a code evaluator whose inputs are user_question and tools_usage
    When an online evaluation is saved on it with an empty mapping and no statement
    Then the save is refused with "monitor_evaluator_inputs_unmapped"
    And the refusal names user_question and tools_usage
    And no online evaluation is stored

  @unit
  Scenario: Updating an online evaluation to an empty mapping is refused the same way
    Given an online evaluation that maps every input of a code evaluator
    When it is updated with an empty mapping
    Then the update is refused with "monitor_evaluator_inputs_unmapped"

  @unit
  Scenario: An online evaluation that maps every custom input is saved
    Given a code evaluator whose inputs are user_question and tools_usage
    When an online evaluation is saved mapping user_question to the trace input and tools_usage to the trace output
    Then it is saved with that mapping

  @unit
  Scenario: A mapping that names some inputs is saved
    Given a code evaluator whose inputs are user_question and tools_usage
    When an online evaluation is saved mapping only user_question
    Then it is saved, since the version the online evaluation runs may read other inputs than the latest

  @unit
  Scenario: A statement-based online evaluation is not asked for a mapping
    Given a code evaluator whose inputs are user_question and tools_usage
    When an online evaluation is saved on it with a statement and an empty mapping
    Then it is saved

  @unit
  Scenario: A workflow evaluator with an empty mapping fails visibly instead of scoring zero
    Given an online evaluation saved before this check, on a workflow evaluator, with an empty mapping
    When a trace is evaluated
    Then the run is refused with "evaluator_config_error" naming the empty mapping
    And no result with empty inputs and a zero score is stored
    And a mapped workflow evaluator receives each mapped input under its own name

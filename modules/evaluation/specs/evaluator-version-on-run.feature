Feature: An online evaluation runs and records the evaluator version its monitor resolves

  A monitor follows its evaluator at a deploy label (`production`, `staging`) or at the
  latest version. Each run resolves that version once, runs the engine that version names
  and records the version number on the result, so a label moved to another version takes
  effect from the next trace and every result can be split by the version that judged it.

  @unit
  Scenario: The engine comes from the resolved version, not from the monitor row
    Given a monitor whose row names the engine "openai/moderation"
    And its label points at a version whose config names "langevals/exact_match"
    When an evaluation runs for a trace
    Then the evaluator is called with "langevals/exact_match"
    And the reported result names "langevals/exact_match" as its evaluator type

  @unit
  Scenario: A version without an engine in its config keeps the monitor's engine
    Given a monitor whose row names the engine "custom/workflow-eval"
    And its evaluator version config names no engine
    When an evaluation runs for a trace
    Then the evaluator is called with "custom/workflow-eval"

  @unit
  Scenario: A run at a deploy label records the version the label points at
    Given a monitor that follows its evaluator at the label "production"
    And "production" points at version 3
    When an evaluation runs for a trace
    Then the reported result records evaluator version 3

  @unit
  Scenario: A run with no label records the latest evaluator version
    Given a monitor that follows its evaluator at the latest version
    And the evaluator's latest version is 2
    When the monitor is read to run an evaluation
    Then its evaluator reads as version 2
    And the reported result records evaluator version 2

  @unit
  Scenario: A label that points nowhere runs and records the latest version
    Given a monitor that follows its evaluator at the label "staging"
    And the evaluator holds no "staging" label
    And the evaluator's latest version is 2
    When the monitor is read to run an evaluation
    Then its evaluator reads as version 2

  @unit
  Scenario: An evaluator with no versions records no version
    Given an evaluator that has no version rows
    When a monitor that follows it is read to run an evaluation
    Then its evaluator reads with no version

  @integration
  Scenario: The evaluator version is stored on the run and read back
    Given a reported evaluation event that names evaluator version 4
    When the run is folded and written to ClickHouse
    Then the stored run reads back with evaluator version 4

  @integration
  Scenario: A run reported without an evaluator version still folds
    Given a reported evaluation event written before runs carried an evaluator version
    When the run is folded and written to ClickHouse
    Then the stored run reads back with no evaluator version

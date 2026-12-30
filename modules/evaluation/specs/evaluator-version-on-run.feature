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
  Scenario: The run records the engine of the version it resolved
    Given a project with release_online_evaluations_editor on
    And a monitor whose label points at a version of "langevals/llm_boolean" on a decision model
    When an evaluation runs for a trace
    Then the reported result records engine "decision"

  @unit
  Scenario: The run records the judge engine of the settings it hands the judge
    Given a project with release_online_evaluations_editor on
    And a monitor whose label points at a version of "langevals/llm_boolean" with empty settings
    And the monitor's own parameters name a decision model
    When an evaluation runs for a trace
    Then the reported result records engine "decision"

  @unit
  Scenario: A version whose engine has no legacy type keeps the monitor's engine
    Given a monitor whose row names the engine "custom/test"
    And its evaluator version stores the query engine and names no evaluator type
    When an evaluation runs for a trace
    Then the evaluator is called with "custom/test"

  @unit
  Scenario: A workflow version runs as the workflow it names
    Given a monitor whose row names the engine "custom/workflow_1"
    And its label points at a workflow evaluator version on "workflow_2"
    When an evaluation runs for a trace
    Then the evaluator is called with "custom/workflow_2"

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

  @unit
  Scenario: A run that fails records the engine and version it resolved
    Given a monitor whose label points at version 3, whose engine is "langevals/exact_match"
    When the evaluator call fails, is skipped as customer-fixable, or waits on a service that is not up
    Then the reported result or the failed attempt names "langevals/exact_match"
    And a reported result records evaluator version 3

  @unit
  Scenario: A skipped run records the engine and version it resolved
    Given a monitor whose label points at version 3
    When the run is skipped after the monitor was read, for missing Azure credentials or a dropped retry
    Then the reported skip names the version's engine and records evaluator version 3

  @unit
  Scenario: A labelled code evaluator runs the code of the version it records
    Given a monitor on a code evaluator whose label points at version 3
    And the evaluator's latest version holds other code
    When an evaluation runs for a trace
    Then the code of version 3 runs
    And the reported result records evaluator version 3

  @unit
  Scenario: A workflow evaluator runs the workflow version its evaluator version records
    Given a monitor on a workflow evaluator whose version records workflow version 1
    And the workflow has since published version 2
    When an evaluation runs for a trace
    Then the workflow runs at version 1, not the published version 2

  @integration
  Scenario: A guardrail called by monitor slug records the evaluator version it ran
    Given a monitor whose evaluator resolves to version 4
    When a guardrail call names that monitor by slug
    Then the reported result records evaluator version 4

  @integration
  Scenario: A saved code evaluator called at a label runs the code of that version
    Given a code evaluator with two versions of its code, its "production" label on version 1
    When the evaluate door names it as "evaluators/<slug>:production", as an evaluation or a guardrail
    Then the code of version 1 runs, not the latest
    And named with no label or version, the latest code runs

  @integration
  Scenario: A saved evaluator called through the evaluate door records the version it ran
    Given a saved evaluator whose address resolves to version 2
    When the evaluate door runs it
    Then the reported result records evaluator version 2

  @integration
  Scenario: A gateway guardrail runs the code of the version its monitor resolves
    Given a code evaluator with two versions of its code, its "production" label on version 1
    And a gateway guardrail monitor on it, pinned to "production" or following the latest
    When the gateway lists the guardrail's monitor and checks the guardrail
    Then the monitor carries the version it resolved
    And the code of that version runs

  @integration
  Scenario: The monitor and evaluator modules together run and record the labelled version
    Given an evaluator with version 1 on "langevals/exact_match" and version 2 on "langevals/toxicity"
    And a monitor on it, pinned to a label on version 1 or following the latest
    When an evaluation runs for a trace
    Then the engine and settings of that version run
    And the reported result names that engine and records that version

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

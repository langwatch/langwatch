Feature: An online evaluation's LLM judge runs in TypeScript
  As a LangWatch user
  I want one LLM judge that answers pass/fail, a score or a category, and that fails a run on
  the answers I mark as bad
  So that a judge's verdict follows what I mean, and each run records what it cost

  While a project has release_online_evaluations_editor on, an online evaluation whose
  evaluator version resolves to the LLM judge engine is judged in the evaluation module through
  `ModelProviderApi.judgeStructured` (ADR-236), not by the langevals service (ADR-238). The
  variables are the trace data the monitor maps today. Off, every judge runs on langevals.

  # --- Routing ---

  @unit
  Scenario: An LLM judge engine runs in TypeScript while the flag is on
    Given a project with release_online_evaluations_editor on
    And a monitor whose evaluator version is the LLM judge engine with a pass/fail result
    When an evaluation runs for a trace
    Then the judge is asked through judgeStructured with the evaluator's model
    And langevals is never called

  @unit
  Scenario: The flag off keeps the LLM judge on langevals
    Given a project with release_online_evaluations_editor off
    When an LLM judge evaluation runs for a trace
    Then langevals answers it as before and judgeStructured is never called

  @unit
  Scenario: A flag that cannot be read keeps the LLM judge on langevals
    Given a project whose release_online_evaluations_editor flag read fails
    When an LLM judge evaluation runs for a trace
    Then langevals answers it and the run is not held up

  @unit
  Scenario: Only the LLM judge engine moves; a decision model and other engines do not
    Given a project with release_online_evaluations_editor on
    When a judge on a decision model, a specialised check or a run with no engine evaluates a trace
    Then each runs on the path it ran on before

  @unit
  Scenario: The online run hands the execution the engine of the version it resolved
    Given a monitor whose label points at an LLM judge version
    When an evaluation runs for a trace
    Then the execution is handed that version's engine on the monitor it runs for

  # --- The judge call ---

  @unit
  Scenario: The judge reads the prompt as instructions and the mapped trace data as content
    Given an LLM judge whose prompt names {{output}}
    When it judges a trace with an input and an output
    Then the user turn carries the input and output sections and the task
    And {{output}} in the prompt is filled with the trace's output

  @unit
  Scenario: A category judge lists its categories and may only answer one of them
    Given a category judge with the categories "solved" and "unsolved"
    When it judges a trace
    Then the prompt lists both categories with their descriptions
    And the verdict schema only accepts "solved" or "unsolved"

  @unit
  Scenario: A judge with nothing to read is skipped without a call
    Given a trace whose mapped input, output and contexts are all empty
    When the LLM judge runs
    Then the run is skipped with "No content to evaluate" and no model is called

  @unit
  Scenario: A category judge with no categories is skipped without a call
    Given a category judge whose saved settings list no categories
    When it runs
    Then the run is skipped and no model is called
    And the catalogue default categories are read only when the setting is unset

  @unit
  Scenario: Content over the judge's max tokens is cut keeping both ends
    Given a judge whose max tokens is far below the length of a trace's output
    When it judges the trace
    Then the output is cut keeping its opening and its ending
    And the run's details say how many tokens were left out

  @unit
  Scenario: A prompt that leaves no room within the max tokens skips the run
    Given a judge whose prompt alone fills its max tokens
    When it runs
    Then the run is skipped saying the prompt leaves no room, and no model is called

  # --- The verdict ---

  @unit
  Scenario: A pass/fail judge fails on false unless the evaluator marks another answer
    Given a pass/fail judge with no failing answers marked
    Then a true answer passes with score 1 and a false answer fails with score 0
    And a judge whose failOn is "true" fails a true answer and passes a false one

  @unit
  Scenario: A category answer marked as failing fails the run
    Given a category judge whose failOn is "unsolved"
    Then an "unsolved" answer records that label and fails
    And a "solved" answer records that label and passes

  @unit
  Scenario: A category judge with no failing answers records its label with no verdict
    Given a category judge with no failOn
    When it answers "solved"
    Then the run records the label and no pass or fail

  @unit
  Scenario: A decision model's answer reads the judge's failing answers too
    Given a decision model judge whose failOn is "unsolved", or "true" for pass/fail
    When the decision model answers "unsolved", or true
    Then the run is reported as failed, with the answer kept as its label
    And applying the failing answers again to that result changes nothing

  @unit
  Scenario: A score judge records its score with no verdict
    Given a score judge
    When it answers 0.7
    Then the run records the score 0.7 and no pass or fail

  @unit
  Scenario: The judge's justification and cost are recorded on the run
    Given a judge call that answered with a justification and cost 0.0004 USD
    Then the run's details carry the justification
    And the run carries a cost of 0.0004 USD, the cost its CostUsd column reads
    And an unpriced call records no cost, not zero

  @unit
  Scenario: The verdict goes through the shared result augmenter
    Given a trace whose ingestion dropped a PII category
    When the LLM judge answers
    Then the result passes through the same augmenter as every other evaluator

  # --- Errors ---

  @unit
  Scenario: A provider failure records an error result, not an unknown failure
    Given a judge call that fails at the provider after its retries
    When the LLM judge runs
    Then the run records an error with a reference to the logged provider message
    And the provider's own text, which can echo a key, is not stored on the run

  @unit
  Scenario: A refusal the customer can fix is thrown to be reported as a skip
    Given no provider serves the evaluator's model
    When the LLM judge runs
    Then the model provider's refusal is thrown, and the online run reports it as skipped

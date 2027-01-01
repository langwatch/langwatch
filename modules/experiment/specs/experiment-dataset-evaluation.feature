Feature: Experiment runs the SDK's dataset evaluation
  `POST /api/dataset/evaluate` answers under experiment, path, body limit,
  statuses, bodies, permission and operation id unchanged. Experiment resolves
  the experiment slug itself and asks evaluation for the evaluator, the dataset,
  the run, the cost and the row, so evaluation holds no experiment dependency
  (peer cut EV, step 2b).

  @unit
  Scenario: The dataset evaluation door keeps its wire after the move
    Given the dataset evaluation REST family mounted by experiment
    When the declaration is read
    Then it answers POST /api/dataset/evaluate at its literal address and its /api/v1 twin, in dataset's namespace
    And it keeps the operation id postApiDatasetEvaluate, asks evaluations:manage and caps the body at 30MB

  @unit
  Scenario: A dataset evaluation's experiment slug resolves through the experiment owner
    Given a dataset evaluation names an experiment by slug
    When the evaluator has run over the entry
    Then its cost and its batch-evaluation row are recorded against that experiment's id
    And a slug the project does not hold is refused as not found after the run

  @unit
  Scenario: A dataset evaluation names the saved PII evaluator it runs, so its age is known
    Given a monitor with a saved evaluator
    When a dataset evaluation runs it
    Then a run of PII detection names that evaluator
    And a run of any other check does not

  @unit
  Scenario: A dataset evaluation refuses what it cannot run with main's status and body
    Given the dataset evaluation door
    When the body is not JSON, names no evaluator, lacks a required field, carries invalid data or names no dataset
    Then each answers the status and body it answered while evaluation served it
    And a run that throws is answered as an errored result, not a refusal

  @integration
  Scenario: A dataset evaluation's error answers a kind and hint, never our own cause
    Given an evaluator whose error carries the cause its run stores
    When the dataset evaluation door answers
    Then the answer names the published kind and hint
    And the cause is left out of it

  @integration
  Scenario: A dataset evaluation's skip keeps its internal reason out of the answer
    Given an LLM judge that skips an entry with no content and stores why
    When the dataset evaluation door answers
    Then the answer holds the skipped status and its details, and not the stored reason

  @unit
  Scenario: A dataset evaluation with no score or verdict stores both as empty
    Given an evaluator that answers a category with no score and no verdict
    When a dataset evaluation records its row
    Then the row stores no score and no verdict, never 0 or failed
    And an errored evaluation stores no score and no verdict either

  @unit
  Scenario: The legacy dataset evaluation page shows an absent score or verdict as empty
    Given rows of one evaluator where some carry no score or no verdict
    When the page averages and renders them
    Then the average counts only the rows that have a value
    And a row with no value reads "-" in a muted colour, and an empty cell in the CSV
    And a genuine score of 0 still counts as a score

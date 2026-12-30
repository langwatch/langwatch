Feature: Batch-evaluation rows keep what the evaluator gave
  The legacy dataset evaluation (`POST /api/dataset/evaluate`) writes one
  BatchEvaluation row per call. A row stores what the evaluator answered: a
  missing score or verdict stays empty, never 0 or failed, and data fields the
  evaluator left undefined are left out instead of failing the write.

  @integration
  Scenario: A batch-evaluation row stores data fields the evaluator left undefined
    Given a built-in evaluator's data with fields it left undefined
    When the batch-evaluation row is written to Postgres
    Then the row is stored with those fields absent instead of being refused

  @integration
  Scenario: A batch-evaluation row with no score or verdict reads back empty
    Given a batch-evaluation row written with no score and no verdict
    When the experiment's rows and its summary are read
    Then the row reads back with no score and no verdict
    And the summary's average score leaves that row out

  @integration
  Scenario: An experiment's batch-evaluation rows read back over a dataset with a stored size
    Given a dataset whose stored size is recorded
    When the experiment's batch-evaluation rows are read
    Then they carry only the dataset's id, name and slug, so the page can be served

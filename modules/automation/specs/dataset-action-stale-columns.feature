Feature: An automation's dataset action against a dataset whose columns changed

  An "add to dataset" automation saves its column mapping when it is created.
  The dataset can lose a column afterwards, and the dataset module refuses any
  row that names a column it does not define. The automation keeps writing the
  columns the dataset still has, and a refusal no redelivery can change ends
  the dispatch instead of retrying it.

  @unit
  Scenario: A stale mapping column is dropped and the row is still written
    Given an automation whose mapping names the columns "question" and "input"
    And its dataset now defines only "question"
    When a confirmed match is written to the dataset
    Then the row is written with "question" only
    And one warning names the trigger, the dataset and the dropped column "input"
    And the warning carries no record values

  @unit
  Scenario: A selected column lands in the dataset column of the same name written another way
    Given a dataset trigger whose query selects "TraceId" and "Score"
    And its dataset defines "trace_id" and "score"
    When a confirmed match is written to the dataset
    Then the row holds the trace id under "trace_id" and the score under "score"
    And a column of the exact name wins over one written another way

  @unit
  Scenario: A selected column written another way is matched only when one column answers it
    Given a dataset that defines "答案", "Trace ID", "trace_id" and "toString"
    When a match with "问题", "TraceId" and "ToString" is written to it
    Then "ToString" lands in "toString"
    And "TraceId" is dropped, since "Trace ID" and "trace_id" both answer it
    And "问题" is dropped rather than written into "答案"

  @unit
  Scenario: A saved mapping only writes the columns it names exactly
    Given an Add to dataset trigger with a saved mapping naming "質問", "TraceId" and "answer"
    And its dataset now defines "名前", "trace_id" and "answer"
    When a match is written to the dataset
    Then the row holds only "answer"
    And "質問" and "TraceId" are dropped with a warning, never written into a look-alike column

  @unit
  Scenario: A column removed while the rows are written is retried
    Given an automation that appends matched traces to a dataset
    And the rows were trimmed to the dataset's columns
    When the dataset refuses them for a column removed in the meantime
    Then the dispatch stays retryable, so the redelivery reads the columns again
    And a failure the dataset did not name stays retryable

  @unit
  Scenario: A dataset that is gone or archived is not retried
    Given an automation that appends matched traces to a dataset
    When the dataset is gone or archived
    Then the refusal carries the code "automation_dataset_unavailable" with customer fault
    And the dispatch fails as terminal and is not redelivered

  @unit
  Scenario: A row left with no dataset column is not written
    Given an automation whose mapping names only columns the dataset no longer has
    When a confirmed match is written to the dataset
    Then no row is written
    And the dropped columns are warned about
    And the dispatch fails as terminal and is not redelivered

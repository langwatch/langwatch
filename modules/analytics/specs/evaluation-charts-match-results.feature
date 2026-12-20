Feature: Evaluation charts agree with the evaluation results lists
  The analytics Evaluators tab and custom charts read evaluation_runs. A monitor's cards count
  the same results its online evaluation results list counts, every evaluator with results gets
  a card, and every result state keeps a bucket of its own when a chart groups by verdict.
  Charts place each result on its trace's day, while the results list orders by when the result
  was scheduled: a backfill run today over last month's traces shows on last month's days.

  @integration
  Scenario: A monitor's charts count only its online evaluation's processed results
    Given a monitor with 3 processed online results of which 2 passed
    And 1 errored online result and 1 failed guardrail call filed under the monitor's id
    When the monitor's result count and pass rate are read for online results only
    Then the count is 3 and the pass rate is 2/3, as the results list shows
    And grouped by verdict the monitor shows 2 passed and 1 failed, with no errored bucket

  @integration
  Scenario: An online evaluation's chart leaves out evaluate and guardrail calls under its id
    Given an online evaluation with 2 passed online results
    And a failed guardrail call and a failed evaluate call filed under the same evaluator id
    When the Online Evaluations table reads that evaluation's pass rate trend
    Then the pass rate is 100%, as its results list shows

  @unit
  Scenario: An online evaluation's chart still loads when the column list cannot be read
    Given a ClickHouse target that has no Origin column yet
    And its column list could not be read, so the read names Origin
    When the online results are charted and ClickHouse refuses the missing Origin column
    Then the read is retried once with Origin as NULL, falling back to the guardrail flag
    And any other failure is raised as it was, with no retry

  @integration
  Scenario: Grouping one evaluator by verdict keeps errored, processing and skipped results apart
    Given an evaluator with a score-only, an errored, a still-processing and a skipped result
    When its results are counted grouped by verdict
    Then each lands in its own bucket: no verdict, errored, processing and skipped

  @integration
  Scenario: A processed result with an empty label is counted under no label
    Given a category evaluator with one result labelled "positive" and one with an empty label
    When its traces are counted grouped by label
    Then the empty label is counted in the no label bucket, not dropped

  @integration
  Scenario: An empty label is counted under no label on a chart that picks no evaluator
    Given results with a "positive" label, an empty label, no label, and results not yet processed
    When traces are counted grouped by label with no evaluator picked
    Then every result without a usable label is counted in the no label bucket, as the slim table counts it

  @unit
  Scenario: Grouping by verdict on the evaluation slim table keeps result states apart
    Given a chart over every evaluator grouped by verdict, served by the slim table
    When its query is built
    Then errored, processing and skipped results each get their own bucket before any verdict

  @unit
  Scenario: A chart narrowed to one evaluator or to online results is read from evaluation_runs
    Given an unkeyed evaluation series grouped by verdict with a groupByKey
    Or a read of online results only
    When the read is routed
    Then it is served by evaluation_runs, the only table carrying the evaluator id and origin

  @integration
  Scenario: The Evaluators tab shows a card for every evaluator with results
    Given a project with one monitor and results from an SDK evaluator that is no monitor
    When the Evaluators tab is opened
    Then the overall cards show, and each evaluator has its own card
    And the monitor's card asks for its online results only, the SDK evaluator's card for all

  @integration
  Scenario: The Evaluators tab shows the overall cards for a project with results but no monitors
    Given a project with SDK evaluation results and no monitors
    When the Evaluators tab is opened
    Then the overall cards and the SDK evaluator's card show

  @unit
  Scenario: An evaluator that is no monitor draws the chart its results carry
    Given evaluators with verdicts, with scores, and with only labels such as "failed"
    When their cards are built
    Then they draw a verdict chart, a score chart and a label chart, in that order of preference

  @unit
  Scenario: A click on an evaluator card opens the traces it counted
    Given an evaluator card that draws labels, verdicts or scores
    When a data point on it is clicked
    Then the trace explorer narrows to the clicked label or verdict, whatever the evaluator type

  @unit
  Scenario: A click on a result state bucket opens the traces in that state
    Given an evaluator card that draws verdicts
    When its errored, skipped or processing bucket is clicked
    Then the trace explorer opens the evaluator's results in that state, with no verdict filter

  @unit
  Scenario: A click on the No label bucket opens the evaluator's processed results
    Given an evaluator card that draws labels
    When its No label bucket is clicked
    Then the trace explorer opens the evaluator's processed results, not the literal label "unknown"

  @unit
  Scenario: Verdict and label buckets are named for what they hold
    Given a chart grouped by verdict or by label
    Then the errored, processing and skipped buckets read "Errored", "Processing" and "Skipped"
    And a result with no label reads "No label"

  @unit
  Scenario: A monitor headline summarises every series it charts
    Given a monitor chart with two series
    When its headline is summarised
    Then each series gets its own value, maximum and colour
    And a group label never changes which series or metric a value belongs to

  @unit
  Scenario: A chart series keeps a group name that holds the key delimiter
    Given a chart grouped by a value such as "score > 0.5"
    When a row key is matched to its series for the headline and legend name
    Then the series is found by its configured key and the group keeps its whole name

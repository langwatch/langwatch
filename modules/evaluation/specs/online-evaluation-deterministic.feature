Feature: A deterministic online evaluation reads its result from a column of its own query
  An evaluator version on the query engine names a column the online evaluation's query selects,
  and reads it as Matched or No match, or as a score. Its runs always go through the one-minute
  micro-batch, take the column from the variables the page pass selected, call no model, record a
  cost of zero and hold none of the daily cap. ADR-247
  (dev/docs/adr/247-online-deterministic-engine.md), on the runner of ADR-246.

  Background:
    Given a project with release_online_evaluations_editor and release_online_evaluations_microbatch on
    And a trace-level online evaluation whose query selects TraceId and "max_tool_repeats(TraceId) >= 5 AS matched"
    And its evaluator runs the query engine on the column "matched", where a match fails

  # The engine

  @unit
  Scenario: The engine is read from the evaluator's config
    Given an evaluator of type "evaluator" whose config names "langwatch/query" with the column "repeats" as a score
    When its engine is read
    Then it is the query engine with the result type score on the column "repeats"

  @unit
  Scenario: A stored query engine with no fields reads as Matched on the column matched
    When a stored engine of kind query with no other fields is read
    Then it reads the column "matched" as Matched or No match, and a match fails

  @unit
  Scenario: The query engine's legacy type is langwatch/query
    When the legacy type of a query engine is asked
    Then it is "langwatch/query"

  # Arrival

  @unit
  Scenario: The match count is exact when older labels push Matched into the grouped tail
    Given an evaluation that ran as a category judge with six labels of ten runs each
    And it then ran as Deterministic, with one Matched run and two No match runs
    When the list and the Results tab read the window
    Then Matched sits in the grouped labels
    And both reads count exactly one match, not the failed category runs

  @unit
  Scenario: A deterministic evaluation saves with the check type langwatch/query
    Given an online evaluation whose evaluator is the query engine
    When it is saved with the check type langwatch/query
    Then the check is accepted on its type, as code and workflow checks are

  @unit
  Scenario: A settled trace is queued even when the plan could match on arrival
    Given the evaluation's plan streams
    When a trace settles and its evaluation is prepared
    Then the trace is queued for the micro-batch
    And no run and no result are recorded for it yet

  @unit
  Scenario: Without the micro-batch flag a deterministic evaluation judges nothing
    Given release_online_evaluations_microbatch is off for the project
    When a trace settles and its evaluation is prepared
    Then nothing is queued
    And the run is dropped because the query engine runs only in the micro-batch

  @unit
  Scenario: A deterministic evaluation without a query judges nothing
    Given the online evaluation has no query
    When a trace settles and its evaluation is prepared
    Then the run is dropped because the query engine needs a query at trace level

  @unit
  Scenario: A deterministic evaluation is dropped with the reason that stopped it
    Given a deterministic evaluation with a query at trace level
    When its match plan is from an earlier release
    Then the run is dropped because the query has no current match plan
    And with release_online_evaluations_editor off it is dropped because online evaluation queries are off

  @unit
  Scenario: The micro-batch keeps a deterministic evaluation whose plan streams
    Given the evaluation's plan streams
    Then the micro-batch runs it

  # The result

  @unit
  Scenario: A true column is Matched and fails
    When the micro-batch hands the run "matched" as 1
    Then the result is the label "Matched" and it fails

  @unit
  Scenario: A false column is No match and passes
    When the micro-batch hands the run "matched" as false
    Then the result is the label "No match" and it passes

  @unit
  Scenario: A match that passes when the evaluator says so
    Given the evaluator says a match passes
    When the micro-batch hands the run "matched" as "true"
    Then the result is the label "Matched" and it passes

  @unit
  Scenario: A numeric column is the score
    Given the evaluator reads the column "tokens" as a score
    When the micro-batch hands the run "tokens" as the text "48213"
    Then the result is the score 48213 with no verdict

  @unit
  Scenario: A null column is a skipped run
    When the micro-batch hands the run "matched" as null
    Then the run is skipped because the query computed nothing for this trace

  @unit
  Scenario: A column the query does not select is an error naming it
    When the micro-batch hands the run no "matched" variable
    Then the run is an error QueryResultColumnMissing naming "matched"

  @unit
  Scenario: A value of another shape is an error naming it
    When the micro-batch hands the run "matched" as "maybe"
    Then the run is an error QueryResultUnreadable naming "matched" and "maybe"

  @unit
  Scenario: A score that is not a number is an error
    Given the evaluator reads the column "tokens" as a score
    When the micro-batch hands the run "tokens" as "many"
    Then the run is an error QueryResultUnreadable naming "tokens"

  @unit
  Scenario: A run without variables says the engine runs only in the micro-batch
    When a run of the deterministic evaluation is prepared with no variables
    Then the run is skipped because the query engine runs only in the micro-batch

  # Cost

  @unit
  Scenario: A deterministic run calls no model, holds no cap and costs zero
    Given the evaluation has a daily cap of 1 USD that is already spent
    When the micro-batch hands the run "matched" as 1
    Then no judge is called and no cost row is written
    And the daily cap is not held
    And the reported result records the engine query and a cost of 0 USD

  @integration
  Scenario: A matched trace's deterministic result is reported from the page pass
    Given a deterministic evaluation on a streaming plan whose query flags inputs that mention a refund
    And two queued traces, one mentioning a refund and one not
    When the project's micro-batch runs
    Then each trace's run is sent with "matched" as the page pass computed it, 1 and 0

  @unit
  Scenario: The cost estimate counts no model calls for the query engine
    When the cost strip estimates a draft on the query engine that matches 2,000 traces a day
    Then it shows 2,000 matched, no model calls and 0 USD a day

  # Test it

  @unit
  Scenario: Test it reads the result from the page pass without calling an evaluator
    When the member tests a deterministic draft on 5 traces
    Then each trace reads Matched or No match from its row
    And no evaluator is called and no test cost is written

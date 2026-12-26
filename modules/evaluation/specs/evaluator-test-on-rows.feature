Feature: Test an unsaved evaluator on rows
  A member writing an evaluator runs it on rows before saving it: rows picked from a dataset or
  from traces, edited, or typed by hand. Each row holds the evaluator's variables and, when the
  member has one, the expected answer. The run takes the path a backtest takes, with the same
  deadline, concurrency and 50 row limit. Nothing is reported, no cap counts it, and each priced
  call is a Cost row of type EVALUATION_TEST. The route asks `evaluations:manage` and
  `traces:view`. ADR-244.

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: The unsaved evaluator runs on each row's own variables
    Given two rows the member typed, each with an input and an output
    When the member tests the evaluator
    Then it runs once on each row with that row's input and output
    And each row in the answer carries its id, its variables and its verdict
    And no dataset is read

  @unit
  Scenario: Each verdict is compared with the row's expected answer
    Given a row that expects yes, a row that expects no and a row that expects nothing
    When the evaluator passes all three
    Then the first agrees, the second does not and the third is not compared
    And the answer counts 1 of 2 agreeing

  @unit
  Scenario: Code runs before it is saved
    Given code no evaluator holds yet
    When the member tests it on a row
    Then that code runs in the sandbox saved code runs in, with the same time limit
    And no saved evaluator is read

  @unit
  Scenario: Edited code is tested as edited
    Given a saved code evaluator whose code the member changed and did not save
    When the member tests it
    Then the changed code runs, not the saved version's

  @unit
  Scenario: Unsaved code missing a variable fails the row before the code starts
    Given code that reads answer and expected
    When the member tests it on a row that gives only answer
    Then the row answers as an error naming expected and no code starts

  @unit
  Scenario: A test reads the edited code on traces too
    Given an online evaluation on a code evaluator whose code the member changed
    When the member tests it on the traces its query matches
    Then the changed code runs on each trace

  @unit
  Scenario: A row read from a trace is judged with the trace's files
    Given a row naming a trace whose input holds an image
    When the member tests an LLM judge on it
    Then the judge gets the image beside the row's text, read with the member's permissions
    And a row that names no trace, or another engine, reads none

  @unit
  Scenario: A changed cell keeps the files of the text it had
    Given a row naming a trace whose input holds an image, with its input changed since
    When the member tests an LLM judge on it
    Then the judge gets the changed text with the image beside it
    And a text typed over an input that was an image alone gets that image too

  @unit
  Scenario: A trace whose files cannot be read fails its own row
    Given a row naming a trace that cannot be read, and a typed row
    When the member tests an LLM judge on both
    Then the first answers as an error and is not judged, and the second keeps its verdict

  @unit
  Scenario: A test on rows is refused once a budget of the project is spent
    Given a blocking budget named "Company AI" over the project is spent
    When the member tests the evaluator on rows
    Then the test is refused with online_evaluation_test_budget_spent naming "Company AI"
    And no evaluator runs and no Cost row is written

  @unit
  Scenario: A priced call on a typed row writes a test cost row
    When the member tests the evaluator and a call costs money
    Then a Cost row of type EVALUATION_TEST is written with the row's id and no dataset

  @unit
  Scenario: A member without cost view sees no cost when testing rows
    Given the member does not hold cost:view
    When the member tests the evaluator on rows
    Then every row's cost and the total cost are empty

  @unit
  Scenario: A failing row does not fail the others
    Given the evaluator call fails on one row
    When the member tests the evaluator
    Then that row answers as an error and the other rows keep their verdicts

  @unit
  Scenario: A test on rows takes between 1 and 50 rows
    Then a test with no rows, or with 51, is refused before any call

  @unit
  Scenario: A topic clustering evaluator cannot be tested on rows
    When the member tests a topic clustering evaluator on rows
    Then the test is refused with online_evaluation_backtest_topics_unsupported

  @unit
  Scenario: A test on rows is refused while the editor is off for the project
    Given release_online_evaluations_editor is off
    When the member tests the evaluator on rows
    Then the test is refused with online_evaluation_test_unavailable
    And no evaluator runs

  @unit
  Scenario: Testing an evaluator on rows needs managing evaluations and viewing traces
    Then the route asks evaluations:manage and traces:view before it runs
    And it is marked as spending and running code
    And a member without either is refused and nothing runs

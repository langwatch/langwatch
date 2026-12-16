Feature: LangEvals exports mixed evaluation results without losing row alignment
  As a user exporting a batch of evaluation results
  I want every input row and its evaluation state to stay aligned
  So that skipped or failed entries do not prevent me from inspecting the batch

  @regression @integration
  Scenario: Export preserves rows when a skipped entry precedes a scored entry
    Given a JSON format evaluation containing an empty output and a valid JSON output
    When I evaluate the batch and export it to a DataFrame in either input order
    Then the exported rows keep the input order
    And the empty output carries its skipped status instead of a zero score
    And the valid JSON output retains its successful score and verdict

  @regression @unit
  Scenario: Export aligns verdict fields that first appear after another result
    Given a skipped, errored or verdict-less processed result before a scored result
    When I export the results to a DataFrame
    Then every verdict column has a value for each row
    And skipped and errored rows retain their status
    And missing processed verdicts stay missing
    And zero scores, false verdicts and empty labels stay present

  @unit
  Scenario: Export omits verdict columns when no result has a verdict
    Given evaluation results with no score, passed flag or label
    When I export the results to a DataFrame
    Then the input rows remain present without fabricated verdict columns

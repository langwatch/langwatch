Feature: Dataset column value conversion
  @unit
  Scenario: Dataset conversion preserves zero and distinguishes blank inputs
    Given a number column containing the number zero, the string "0", and a blank string
    When the values are converted to the dataset column type
    Then both zero values are saved as numbers
    And the blank value is saved as null

  @unit
  Scenario: Impossible calendar dates retain the input
    Given a date column with February 29 in a non-leap year
    When the value is converted to a date
    Then the original input is retained

  @unit
  Scenario: Autosave preserves stored types in edited records
    Given a saved record with number, boolean, date, and JSON columns
    When an edit to one cell triggers a full-record save
    Then the edited cell is converted to its declared type
    And the untouched values retain their stored representations

  @integration
  Scenario: Success for an older save leaves a newer row edit queued
    Given an edit to a saved dataset row is in flight
    When the user edits the same row before the request completes
    Then the newer row is saved after the first request completes
    And the editor marks the row saved only after the newer request completes

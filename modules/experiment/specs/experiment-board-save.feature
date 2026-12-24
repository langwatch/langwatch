Feature: A save cannot overwrite stored results with incomplete ones
  An experiment's board is saved whole, its results included. A page or a script can hold an
  incomplete copy of those results: a cell without its cost, or with "[REDACTED]" where its text
  was. Saving such a copy keeps the stored cell. A cell that differs, or that was cleared, is saved
  as sent. The server settles this on every save, whatever sent it.

  Results are matched to rows by position. When rows were deleted, inserted or reordered, an
  incomplete row takes its output, metadata, error and verdicts from the one stored row of its
  column it is a copy of. A placeholder for which no such row, or more than one, is found refuses
  the save: a result is never lost silently.

  A run's own results are recorded whole and are never compared. An output that really reads
  "[REDACTED]" is stored by its run, and a later save of the same cell keeps it.

  @unit
  Scenario: An incomplete copy of a stored cell keeps the stored cell
    Given a stored board with outputs, costs, errors and verdicts
    When a save carries them without texts, without costs, or without both
    Then the stored outputs, costs, errors and verdicts are unchanged

  @unit
  Scenario: A cell that differs is saved as sent
    Given a stored board with results
    When a save carries another output, cost, error and verdict for a cell
    Then the cell holds what was sent

  @unit
  Scenario: A cleared cell is saved as cleared
    Given a stored board with results
    When a save clears one cell, or sends no results
    Then what was cleared is no longer stored

  @unit
  Scenario: A cell run again does not take the earlier run's details
    Given a stored cell that failed with a code
    When a save carries a new output for it and no failure
    Then the cell holds the new output and no failure

  @unit
  Scenario: Incomplete rows that moved keep their own stored results
    Given a stored board with results
    When a save carries incomplete copies of its rows after rows were deleted, inserted or reordered
    Then each row keeps its own stored output, cost, error and verdicts

  @unit
  Scenario: A placeholder that cannot be placed refuses the save
    Given a stored board with results
    When a save holds "[REDACTED]" where it stands for no stored result, or for one of several
    Then the save is refused, says to reload the page, and the stored board is unchanged

  @unit
  Scenario: A cell without a cost that matches no one stored row is saved as sent
    Given a stored board with results
    When rows moved and a cell without a cost matches no stored row, or several that differ
    Then the cell is saved as sent

  @unit
  Scenario: An output that reads as a placeholder is kept
    Given a run that recorded "[REDACTED]" as its output
    When the board is saved again with that cell
    Then the cell still reads "[REDACTED]"

  @unit
  Scenario: An output that reads as a placeholder is kept when rows move
    Given a run that recorded "[REDACTED]" as one of its outputs
    When a save that holds the whole results deletes or reorders rows
    Then every row is saved as sent

  @unit
  Scenario: A new board stores no placeholder
    Given no saved board, or one without results
    When a board is saved with "[REDACTED]" in its cells
    Then it is saved with those cells empty

  @unit
  Scenario: A save over a board that moved reads the stored results again
    Given a board that another writer saves while this save is prepared
    When this save names no version
    Then it keeps the results the other writer stored

  @unit
  Scenario: A save gives up when the board keeps moving
    Given a board that another writer saves every time this save is prepared
    When this save names no version
    Then it is refused after five attempts and says to reload the page

  @unit
  Scenario: A save made over an older version says to reload
    Given a save that names a version older than the stored one
    When it is refused
    Then its message says to reload the page and nothing changes

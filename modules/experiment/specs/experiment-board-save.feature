Feature: A board saved over a stored one keeps its complete results
  An experiment's board is saved whole, its results included. A save can hold incomplete
  results: a cell without its cost, or with "[REDACTED]" where a text was, at any depth. When a board
  is saved over a stored one, each result cell is compared with the stored cell at its own place,
  the same column and the same row.

  An incomplete copy of the stored cell keeps the stored cell. A placeholder in a newer result, one
  of another run or with a trace of its own, keeps the stored row whole until the run writes its
  result. So does a placeholder of the stored run where that run's cell is still empty, or its
  verdict still running. Any other placeholder refuses the save, and so does an incomplete row that
  is stored at another place: another row, or another column. A row lacks some of its result when a
  text in it, a cost or an explanation is left out. A cost or an explanation is known to be left out
  only while the row keeps its trace id and duration, and a placeholder that is stored itself at the
  same place in the cell is no text left out. Everything else is saved as sent. A refused save
  changes nothing: read the board again and save from that copy.

  Results stay at their places when dataset rows are added, deleted or reordered. A save that
  moves a run's incomplete results to other rows is refused each time.

  A run's own results are recorded whole and are never compared.

  @unit
  Scenario: An unchanged board keeps every stored cell
    Given a stored board of 1,000 rows by 20 columns with results
    When it is saved again unchanged
    Then every cell is the stored one

  @unit
  Scenario: An incomplete copy of a stored cell keeps the stored cell
    Given a stored board with outputs, costs, errors and verdicts
    When a save carries them without some or all of their texts, without costs, or without both
    Then the stored outputs, costs, errors and verdicts are unchanged
    And so is a verdict sent without its cost when only the error beside its output changes
    And so is one when only its output is cleared

  @unit
  Scenario: A page action saves over complete and incomplete results
    Given a complete or an incomplete copy of a stored board's results
    When rows or columns are edited, or a cell, a column or the board is run again
    Then the save is accepted and no stored result is replaced by an incomplete one

  @unit
  Scenario: A cell that differs is saved as sent
    Given a stored board with results
    When a save carries another output, cost, error and verdict for a cell
    Then the cell holds what was sent

  @unit
  Scenario: A cleared cell is saved as cleared
    Given a stored board with results
    When a save clears one cell, removes one of two evaluators, or sends no results
    Then what was cleared is no longer stored

  @unit
  Scenario: Complete results that move are saved as sent
    Given a stored board with results
    When a save that holds the whole results deletes or reorders rows or columns
    Then every cell holds what was sent
    And no verdict takes the cost or the message of the row that was at its place when their outputs differ
    And neither does one that moves without an output

  @unit
  Scenario: A cell run again does not take the earlier run's details
    Given a stored cell that failed with a code
    When a save carries a new output for it and no failure, or another error without a code
    Then the cell holds what was sent, and not the earlier failure's code

  @unit
  Scenario: A run's placeholder keeps the stored result until the run writes its own
    Given a stored board with results
    When a save holds "[REDACTED]" in a row of another run, or in one whose trace is at no other row
    Then the save is accepted and that row keeps its stored output, details, error and verdicts

  @unit
  Scenario: A run's placeholder over an empty cell is saved empty
    Given a stored board with a row that holds no result
    When a save holds "[REDACTED]" in that row for another run
    Then the save is accepted with the placeholders of that row empty
    And a cell that shows other values beside the placeholder is saved as sent
    But a placeholder of the stored run leaves the row empty, whatever values are beside it

  @unit
  Scenario: A board is saved each time while a run's result is awaited
    Given a save that kept a stored row, or emptied a new one, for a run still to write its result
    When the same board is saved again before the run writes
    Then the save is accepted and stores the same results

  @unit
  Scenario: A failure in a cell saved empty waits for the run to write it
    Given a cell that is run again, and a board saved with that cell empty for that run
    When the cell fails and a save of that run holds "[REDACTED]" as its error, without a trace
    Then the save is accepted and the cell stays empty until the run writes its result

  @unit
  Scenario: A verdict saved as running waits for the run to write it
    Given an evaluator that is run again, and a board saved with that verdict running
    When the evaluator answers and a save of that run holds "[REDACTED]" in the verdict
    Then the save is accepted and the verdict stays running until the run writes its result

  @unit
  Scenario: A run that answers with a placeholder ends with its own result
    Given a stored result whose cell is run again and answers "[REDACTED]"
    When the board is saved before the run writes its results, and again after
    Then the first save keeps the earlier result
    And the cell reads "[REDACTED]" once the run has written it

  @unit
  Scenario: A placeholder that may stand for another result refuses the save
    Given a stored board with results
    When a save holds "[REDACTED]", alone or beside other values, that is no copy of the stored cell
    And its trace is stored at another row, or it has no trace and the save names no other run
    And it is no answer to an empty cell or a running verdict of the run the save names
    Or it is in an empty cell while a stored trace is no longer in the save
    Then the save is refused, says to reload or read the board again, and changes nothing

  @unit
  Scenario: A placeholder that could be one of several rows refuses the save
    Given stored rows that differ and carry nothing that identifies them
    When a save holds a placeholder that fits two of them and one of the two is changed or gone
    Or it holds one at an empty place, or in another column, that fits a row now gone
    Then the save is refused

  @unit
  Scenario: An incomplete row that many stored rows look like refuses the save
    Given a stored board without trace ids, whose rows share each of their values with many others
    When a save changes many rows and holds the rest without a text
    Then the save is refused without comparing each row with all that look like it

  @unit
  Scenario: A save that needs too many comparisons is refused
    Given a stored board without trace ids and with many columns
    When a save holds incomplete rows that each look like a few changed ones, too many in total
    Then the save is refused before all of them are compared
    And so is one that compares large stored rows again and again, by a trace id or by their values
    And every time that a pair of rows is read counts, so a few wide results may be too many
    And so does what is read to look rows up, which stops as soon as the limit is passed

  @unit
  Scenario: A complete row is saved however many stored rows look like it
    Given a stored board without trace ids, with few different outputs and a verdict in each row
    When a save holds the whole results with one evaluator's verdicts cleared
    Then the save is accepted
    And so it is with thousands of rows told apart only by nine pass or fail evaluators

  @unit
  Scenario: A complete save of a large old board is accepted
    Given a stored board of five columns and three evaluators without trace ids
    When a save of the same run replaces every result, or empties or fills one column to run it again
    Or it adds, clears, removes or runs again one evaluator on every row
    Or it deletes the top row
    Then the save is accepted and each cell holds what was sent
    And each result is read only a few times

  @unit
  Scenario: A complete save is accepted wherever its costs are
    Given a stored board of many rows with few different outputs, all of them passed
    And whose verdicts hold costs in some rows only, or inside what each of them used
    When a save holds the whole results without the top row and without one evaluator
    Or it holds other costs in the same places
    Then the save is accepted and each result is read only a few times

  @unit
  Scenario: An incomplete row among uneven ones refuses the save
    Given stored rows without trace ids, of which only some hold a cost, an explanation or a code
    When a save moves one of them without one of these, whatever else it still holds
    Then the save is refused
    And so is one that holds such a row in a board that is otherwise run again

  @unit
  Scenario: A small save cannot hold up the server
    Given a save under 100 KB with thousands of rows
    When it names thousands of evaluators without a verdict, or a very long field or evaluator
    Then it is settled without work for each row and evaluator, or for the long name in each value
    And a column with one evaluator does not read all the verdicts of each stored row
    And an evaluator with a number as its name takes one entry in each row
    And a long text in many nested lists is read once, not once for each list

  @unit
  Scenario: An incomplete row that is stored at another place refuses the save
    Given stored rows of one column, with or without trace ids
    When a save deletes or reorders them, and its rows lack a text, a cost or an explanation
    Then the save is refused
    And so is one whose rows have more fields than are looked up, in any order
    And so is one that holds such a row twice, with empty metadata and with none

  @unit
  Scenario: An incomplete column that is stored under another name refuses the save
    Given a stored column with results, with or without trace ids
    When a save holds its incomplete rows under another name, new or of another stored column
    Then the save is refused

  @unit
  Scenario: A large board is settled without comparing every row with every other
    Given a stored board of 1,000 distinct rows by 20 columns that carries no trace ids or durations
    And whose rows may be told apart only by a value inside their outputs
    And whose columns may each have an evaluator of their own
    When a save holds new results in half of each column and incomplete copies in the rest
    Then the save is accepted after reading each stored output only a few times

  @unit
  Scenario: A new result without a cost is saved as sent
    Given a stored board with results
    When a save holds a row without a cost whose trace is not stored in the column
    Then the row holds what was sent

  @unit
  Scenario: An evaluator error keeps its stored message
    Given a stored verdict that failed with a code and a message
    When a save of the same run words that failure itself, with or without the code
    Then the stored verdict is unchanged

  @unit
  Scenario: A newer verdict replaces a stored evaluator error
    Given a stored verdict that failed with a code and a message
    When a save carries a result, or a failure with another code
    Then the verdict holds what was sent

  @unit
  Scenario: An output that reads as a placeholder is kept
    Given a run that recorded "[REDACTED]" as its output
    When the board is saved again with that cell
    Then the cell still reads "[REDACTED]"

  @unit
  Scenario: A new board stores no placeholder
    Given no saved board, or one without results
    When a board is saved with "[REDACTED]" in its cells
    Then it is saved with those cells empty

  @unit
  Scenario: A save over a board that moved reads the stored results again
    Given a board that another writer saves while this save is prepared
    When this save names no version
    Then each result it holds as it was first read, complete or not, is the one now stored
    And each result it changed or cleared is stored as this save holds it

  @unit
  Scenario: A save over a board that moved keeps a newer result over an incomplete one
    Given a stored result that another writer replaces while this save is prepared
    When this save names no version and holds the earlier result with another error
    And that result lacks a text or its cost
    Then the newer result stays

  @unit
  Scenario: A save gives up when the board keeps moving
    Given a board that another writer saves every time this save is prepared
    When this save names no version
    Then it is refused after five attempts and says to reload the page

  @unit
  Scenario: A save made over an older version says to reload
    Given a save that names a version older than the stored one
    When it is refused
    Then its message says to reload the page or read the board again, and nothing changes

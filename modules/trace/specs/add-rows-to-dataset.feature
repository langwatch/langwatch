Feature: Adding rows another screen holds to a dataset
  "Add to Dataset" adds traces, or rows another screen already holds as values by name, such as a
  row tested on an evaluator's page. The rows are not in the address: the screen that opens the
  drawer keeps them while the member picks or makes a dataset.

  @unit
  Scenario: A value fills the column named like it
    Given rows holding input, output and expected_output
    Then the columns input and Output are filled with the values named like them
    And expected_answer and label are filled with expected_output
    And with expected_answer, when expected_output is one of the row's variables
    And a column with no value named like it stays empty
    And of the values Input and input, each fills the column with its own name

  @unit
  Scenario: A value named like a field every row has gets a column of its own
    Given rows holding values named id and selected
    When a dataset is made for them
    Then its columns are id_ and selected_, filled with those values

  @integration
  Scenario: Handed rows are added to the picked dataset
    Given the drawer was opened with a row
    When the member adds it
    Then the dataset gets one row with each value in its column

  @integration
  Scenario: Another value is picked for a column
    Given the drawer was opened with a row and the dataset has a column question
    When the member picks input for question
    Then the row is added with the input as its question

  @integration
  Scenario: Picking a value keeps the other cells and the deselected rows
    Given the drawer was opened with two rows and the second is deselected
    When the member picks input for question
    Then only the first row is added, with a cell changed before still changed

  @integration
  Scenario: Editing the columns keeps what was mapped
    Given the member picked input for question and deselected a row
    When they open Edit Columns and come back
    Then question is still filled with input and the row is still deselected

  @integration
  Scenario: A new dataset for handed rows starts with their columns
    Given the drawer was opened with a row
    When the member asks for a new dataset
    Then the dataset editor opens with one column per value

  @integration
  Scenario: Create New makes a dataset while another one is picked
    Given a dataset is picked in the drawer
    When the member asks for a new dataset
    Then the dataset editor opens on a new dataset, not on the picked one

  @integration
  Scenario: Rows that are gone after a reload
    Given the address names handed rows and the page no longer holds them
    Then the drawer says the rows are gone and nothing can be added

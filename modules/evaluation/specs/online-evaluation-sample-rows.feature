Feature: Sample data for an unsaved online evaluation
  A member who builds an online evaluation before any trace matches it still wants to see it judge
  something. The project's fast model makes a few rows with only the variables the evaluation reads.
  They run through the same test as typed rows and are never stored as traces.

  @unit
  Scenario: Sample rows hold only the variables the evaluation reads
    Given an evaluation that reads input and output
    When the member asks for sample data
    Then the project's fast model is asked once for 5 rows
    And each row has a value for input and for output and nothing else

  @unit
  Scenario: The model is told what the evaluation judges and where each variable comes from
    When the member asks for sample data
    Then the request carries what the evaluation judges on, its query and its level
    And it asks for rows that should pass and rows that should fail

  @unit
  Scenario: The model is told the shape of its answer
    When the member asks for sample data
    Then the request asks for only a JSON object with the field rows
    And each row's values are named by the key of their variable

  @unit
  Scenario: A variable that holds a list comes back as the list
    Given the model writes one variable as JSON and another as text that only starts like it
    When the rows are answered
    Then the first holds the list and the second its text

  @unit
  Scenario: A project without a working fast model is told so
    Given the project has no model for the request
    When the member asks for sample data
    Then the refusal names the missing model, as every other feature on it does
    And an answer without rows is refused as a failed call that may not be asked again

  @unit
  Scenario: Sample data is refused while the editor is off for the project
    Given release_online_evaluations_editor is off
    When the member asks for sample data
    Then the request is refused with online_evaluation_test_unavailable
    And no model is called

  @unit
  Scenario: Making sample data needs managing evaluations and counts as spending
    Then the route asks evaluations:manage before it runs
    And it is marked as spending
    And a member without it is refused and no model is called

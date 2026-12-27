Feature: Saving edits to an evaluation dataset

  @integration @regression
  Scenario: A slow save cannot overwrite a later edit of the same row
    Given the workbench is saving the first cell edit of a dataset row
    When I edit another cell in the same row and the save delay passes
    Then the second save waits for the first to finish
    And the stored row contains both edits
    And the workbench reports the row saved only after both edits are stored

  @integration @regression
  Scenario: An edit stays pending when a save finishes before the next debounce
    Given the workbench is saving a dataset row
    When I edit that row again just before the first save finishes
    Then the first save does not clear the pending edit
    And the next save stores the latest row

  @integration @regression
  Scenario: Saving one row does not block another row
    Given the workbench is saving two different dataset rows
    When the second row finishes first
    Then only that row is cleared
    And the workbench waits for both rows before reporting saved

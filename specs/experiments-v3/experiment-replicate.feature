Feature: Replicating an experiment creates an independent copy
  As a user replicating an experiment
  I want the copy to save to itself
  So that editing the copy's experiment state never changes the original

  @integration
  Scenario: A replicated experiment does not carry the original's identity
    Given an experiment whose saved state holds its own id, slug and results
    When the experiment is replicated
    Then the copy's saved state has no experiment id or slug
    And the copy's saved state has no results
    And the copy is named "<name> (copy)"

  @integration
  Scenario: Saving a replicated experiment leaves the original untouched
    Given a replicated experiment
    When the copy is opened in the editor and saved with edits
    Then the original's saved state and update time are unchanged
    And the copy's saved state has the edits

  @integration
  Scenario: Opening a copy made before the fix edits the copy
    Given a copy whose saved state still holds the original's id and slug
    When the copy is opened in the editor and saved with edits
    Then the original's saved state and update time are unchanged
    And the copy's saved state has the edits

  @integration
  Scenario: A replicated experiment in another project can be saved
    Given an experiment replicated into another project
    When the copy is opened in the editor and saved in that project
    Then the save succeeds

  @integration
  Scenario: A copy into another project with its dataset copied can be saved
    Given an experiment using a saved dataset
    And the experiment is replicated into another project with its datasets copied
    When the copy is opened in the editor and saved in that project
    Then the save succeeds
    And the copy uses a dataset in the other project
    And the original's saved state and update time are unchanged

  @integration
  Scenario: Saving a copy in another project that still uses a source-project prompt is refused
    Given an experiment whose target uses a prompt
    And the experiment is replicated into another project
    When the copy is opened in the editor and saved in that project
    Then the save is refused because the prompt does not exist there
    And the original's saved state and update time are unchanged

  @unit
  Scenario: Loading a copy made before the fix keeps the loaded row's identity
    Given an editor opened on an experiment row with its own id and slug
    When a saved state carrying another experiment's id and slug is loaded
    Then the editor keeps the row's id and slug

  @unit
  Scenario: The replicate dialog says prompts, evaluators and agents are shared within the same project
    Given the replicate dialog target is the current project
    When the note is shown
    Then it says editing prompts, evaluators and agents in the copy also changes the original

  @unit
  Scenario: The replicate dialog says prompts, evaluators and agents are not copied to another project
    Given the replicate dialog target is another project
    When the note is shown
    Then it says prompts, evaluators and agents are not copied

  @unit
  Scenario: The note is not shown for a workflow-based experiment
    Given the replicate dialog is opened on a workflow-based experiment
    When a target project is picked
    Then no note about prompts, evaluators and agents is shown

  @integration
  Scenario: Opening a copy in the editor saves to the copy
    Given a copy, saved by the fixed server or made before the fix
    When it is opened in the editor, edited and autosaved
    Then every save is addressed to the copy's id

  @integration
  Scenario: Opening another experiment starts from a clean editor
    Given the editor holds an experiment with run results
    When another experiment without results is opened in the same editor
    Then the editor holds no results and none of its started runs
    And its saves are addressed to the other experiment

  @integration
  Scenario: Opening an experiment with no saved state does not keep the previous one's content
    Given the editor holds an experiment with content
    When an experiment with no saved state is opened in the same editor
    Then the editor shows the default content and undo does not bring the first back
    And nothing of the first experiment is saved into it

  @integration
  Scenario: A view-only reader stays view-only after opening another experiment
    Given a reader whose save was refused on one experiment
    When another experiment is opened in the same editor
    Then the reader still cannot save and no save is sent

  @integration
  Scenario: Reloading the same experiment keeps the runs started here
    Given the editor holds an experiment with runs started on this page
    When the same experiment is reloaded from the server
    Then the editor shows the fresh content and still recognises those runs

  @integration
  Scenario: The table hides the previous experiment while the next one loads
    Given the editor shows an experiment with a scored target
    When another experiment is opened and has not loaded yet
    Then the column headers are placeholders, with no name or score of the first

  @integration
  Scenario: A run started on one experiment does not write into the next
    Given a run is streaming on an experiment in the editor
    When another experiment is opened in the same editor
    Then the rest of the run's events leave the other experiment's results and runs untouched
    And the other experiment is not saved with the run's results
    And they leave the first experiment's results untouched once it is opened again

  @integration
  Scenario: A save of the previous experiment that lands after the next one loads is not taken in
    Given a save of an experiment is still in flight
    When another experiment is opened and the save is acknowledged afterwards
    Then the editor keeps the other experiment's id, slug and version
    And the next save is addressed to the other experiment

  @integration
  Scenario: A refused save of the previous experiment leaves the next one clean
    Given a save of an experiment is still in flight
    When another experiment is opened and the save is refused as out of date
    Then the other experiment shows no out-of-date notice

  @integration
  Scenario: Edits made just before opening another experiment are saved to the first
    Given an experiment was edited and its autosave has not fired yet
    When another experiment is opened
    Then the edit is saved with the first experiment's id and version
    And the other experiment is not saved with it

  @integration
  Scenario: Returning to an experiment shows what was last saved to it
    Given an experiment was edited and saved, or was saved as it was left, or is still being saved
    When another experiment is opened and the first is opened again
    Then the editor shows the first experiment with its edit once the save has landed
    And its version is the one the save was acknowledged at, so the next save is not refused

  @integration
  Scenario: Dataset changes queued when another experiment is opened are still saved
    Given a saved dataset of the editor has a cell edit or a row deletion that has not been sent yet
    When another experiment is opened within the dataset sync delay
    Then the edit or deletion reaches its own dataset, with the full record for an edit
    And nothing of it is kept for the other experiment

  @integration
  Scenario: A view-only reader sends no dataset changes when another experiment is opened
    Given a reader who cannot save has dataset changes queued
    When another experiment is opened
    Then no dataset write is sent

  @integration
  Scenario: A dataset change that cannot be sent when another experiment is opened is told
    Given a row deletion is queued
    When another experiment is opened and the deletion is refused
    Then an error is shown

  @integration
  Scenario: A saved experiment opened again waits for the saves queued for it
    Given an experiment was left with edits while an earlier save was still in flight
    When it is opened again before that queue has run
    Then it opens with its edits at the version they were saved at, and they are not saved over

  @integration
  Scenario: Edits of a failed save are sent again when the experiment is left
    Given an autosave of an experiment failed
    When another experiment is opened
    Then the edits are sent to the first experiment

  @integration
  Scenario: A plan-refused save is not sent again when the experiment is left
    Given an autosave of an experiment was refused by the plan limit
    When another experiment is opened
    Then no second save is sent and no second error is shown

  @integration
  Scenario: Coming back to an experiment shows the dataset rows as last saved
    Given a cell of a saved dataset was edited, or a row deleted, and the experiment is left
    When the experiment, or another one sharing the dataset, is opened
    Then the rows shown are the ones last saved, after the writes sent on leaving have settled
    And editing another cell of a row sends a record holding both edits

  @integration
  Scenario: A dataset write that fails on leaving is told and the server's rows are shown
    Given a dataset edit is queued and the write sent on leaving is refused
    When the experiment is opened again
    Then an error is shown and the rows are the server's

  @integration
  Scenario: A save that failed with a passing error is sent again when the experiment is left
    Given an autosave of an experiment failed with an error that may clear, such as a 503
    When another experiment is opened
    Then the edits are sent to the first experiment

  @unit
  Scenario: What the editor remembers about leaving is not saved and not undoable
    Given the editor has counted a load, held a dataset and been handed the dataset writes
    Then the saved workbench state is unchanged
    And no undo step was taken

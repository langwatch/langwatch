Feature: A suspension stops and resumes the workflow runners of its projects
  Account suspension (ADR-209) asks workflow to stop each project's runner by setting its reserved
  concurrency to 0, and an unsuspend clears only the stops it made.

  @unit
  Scenario: A suspension stops each existing runner of the named projects
    Given the suspended projects' runners, one project without a runner, and another project's
    When the runners are stopped
    Then each existing runner is set to 0, the absent one is skipped and the other is untouched
    And stopping them again answers 0 and writes nothing

  @unit
  Scenario: An unsuspend clears only the stops a suspension made
    Given stopped runners and a runner reserved at a non-zero value nobody stopped
    When the runners are resumed twice
    Then each stop is cleared once, the rerun answers 0, and the other reservation is untouched

  @unit
  Scenario: A deployment without a runner fleet answers not configured
    Given a deployment with no runner fleet
    When the runners are stopped or resumed
    Then it answers not configured without an error

  @unit
  Scenario: The runner fleet reads and writes reserved concurrency
    Given a function with no reservation, one stopped at 0, and one that does not exist
    Then it reads each, sets 0, clears a stop, and answers a missing function as absent

  @unit
  Scenario: A suspension learns which runners are running before it stops them
    Given a running runner, one already stopped at 0 by someone else and a project without a runner
    When the running runners are listed
    Then only the running one is named, so an unsuspend never restarts the one stopped before

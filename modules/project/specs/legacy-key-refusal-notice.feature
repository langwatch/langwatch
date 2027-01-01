Feature: The owner of a personal project is told once that its old key was refused
  A personal project's own old project key only sends traces, logs, metrics and tracked events.
  The first time it is refused for anything else, the project remembers it, and its owner sees one
  notice with what stopped working and a way to make a personal key, until they close it or revoke
  the old key (ADR-002, modules/project/adrs).

  @unit
  Scenario: The first refusal is remembered once
    Given a personal project whose old key was never refused
    When its old key is refused twice
    Then the project remembers the time of the first refusal only

  @integration
  Scenario: The project still reads back once it carries a refusal
    Given a project whose old key was refused and whose notice was closed
    When the project is read
    Then it reads as before, without the refusal or closing times

  @unit
  Scenario: A refusal is remembered once per project in a process
    Given api-key already passed on a refusal for a project
    When the same project's old key is refused again in that process
    Then api-key does not ask the project module again

  @unit
  Scenario: The refusal is unchanged when remembering it fails
    Given remembering a refusal fails
    When a personal project's old key asks for something beyond ingestion
    Then the request is refused with the same error as before
    And the failure is only logged

  @unit
  Scenario: Only the refusal of a personal project's own old key is remembered
    Given a shared project whose old key is refused because its scope is enforced
    When its old key asks for something beyond ingestion
    Then no refusal is remembered

  @unit
  Scenario: The hosted MCP remembers the refusal of a personal project's old key
    Given a personal project's own old key
    When the hosted MCP refuses it
    Then the refusal is passed on to be remembered, without waiting for it
    And when remembering fails, the MCP refuses the same way and only logs the failure

  @unit
  Scenario: A refusal of a route that names its project is remembered too
    Given a personal project's own old key
    When a route that names the project refuses it
    Then the refusal is passed on to be remembered
    And asking only which projects the key reaches remembers nothing

  @unit
  Scenario: The owner sees the notice after a refusal and not before
    Given a personal project owned by Ada
    Then Ada is not shown the notice
    When its old key is refused
    Then Ada is shown the notice

  @unit
  Scenario: Nobody else sees the notice
    Given a personal project owned by Ada whose old key was refused
    Then another member of the organisation is not shown the notice
    And a shared project with a refusal shows nobody the notice

  @unit
  Scenario: Closing the notice ends it for good
    Given Ada is shown the notice
    When Ada closes it
    Then Ada is not shown the notice
    And a later refusal does not bring it back

  @unit
  Scenario: Closing before any refusal does not hide a later notice
    Given a personal project owned by Ada whose old key was never refused
    When Ada closes the notice
    And its old key is refused later
    Then Ada is shown the notice

  @unit
  Scenario: Another member cannot close the owner's notice
    Given Ada is shown the notice
    When another member of the organisation closes it
    Then Ada is still shown the notice

  @unit
  Scenario: Revoking the old key ends the notice
    Given Ada is shown the notice
    When the old key is revoked
    Then Ada is not shown the notice

  @integration
  Scenario: The API keys page asks the notice only for personal projects whose old key it lists
    Given an admin sees the old keys of many shared projects and one personal project
    Then the notice is asked for the personal project alone
    And no call is made for the shared projects

  @integration
  Scenario: The notice's button opens a personal key for its own project
    Given the API keys page shows the notice of a personal project that is not the one in view
    When the owner presses "Create a personal key"
    Then the create drawer opens with that project and a personal key

  @integration
  Scenario: The home's button opens a personal key for its own project
    Given the owner sees the notice on their personal project's home
    When they press "Create a personal key"
    Then the API keys page opens with the create drawer on that project and a personal key

  @integration
  Scenario: The home asks for the notice only when its project may be personal
    Given the home knows its project is shared
    Then it does not ask for the notice
    And on a personal project, or one whose kind is not read yet, it asks

  @integration
  Scenario: The notice says what stopped working and how to replace the key
    Given Ada is shown the notice on her project's home
    Then it says that anything else sent with the old key, such as scenario runs, experiments and prompts, is refused
    And it does not say that anything was lost
    And it offers to create a personal key on the API keys page
    When Ada closes it
    Then the notice is gone

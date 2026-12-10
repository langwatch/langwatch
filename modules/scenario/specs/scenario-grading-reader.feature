Feature: Grading a scenario run reads its traces as the run's reporter sees them

  After a run finishes, the platform grades it against the evaluators attached
  to its scenario, reading the spans of the traces the run's messages name.
  Grading reads as the reporter sees: the credential the door authenticated
  when the run's messages arrived, or the member who reported the run from the
  app. Restricted content, costs, inputs and outputs follow that reporter's
  view. A run whose reporter is not known is graded as the public sees it,
  never with everything visible. No trace id or run id in a payload widens
  what grading reads.

  # scenario-event.rest.ts (scenarioEventReporter), scenario-event.service.ts,
  # voice-session.service.ts, grading-reader.rules.ts,
  # scenario-grading-spans.service.ts, scenario-evaluations.intent.ts
  # Grading hides the whole conversation while system or tool turns are hidden
  # (turn-safe-trace-view.rules.ts); the trace read applies the placeholder.

  @unit
  Scenario: A run's messages record the credential that reported them, never the payload's claim
    Given a credential that reports a run's messages with trace ids
    And the payload names a different reporter
    When the scenario-events door accepts the event
    Then the stored messages record the door's credential as their reporter
    And the payload's reporter is ignored

  @unit
  Scenario: A member's call reported from the app records that member as its reporter
    Given a member who finishes a scenario call in the app
    When the call is written as a run
    Then the run's messages record that member as their reporter

  @unit
  Scenario: A run whose messages all name one reporter is graded as that reporter
    Given every message event of a run names the same reporter
    When grading picks whose view it reads through
    Then it reads through that reporter's view

  @unit
  Scenario: Grading a run reported with an API key reads its traces as that key sees them
    Given a run reported with an API key, a platform run key included
    When the run is graded
    Then its traces are read through that key's view
    And Restricted content is hidden unless a privacy rule's audience names that key
    And costs are shown only if that key may view costs

  @unit
  Scenario: Grading a run reported with a legacy project key reads its traces as that key sees them
    Given a run reported with a legacy project key
    When the run is graded
    Then its traces are read through the legacy key's view

  @unit
  Scenario: Grading a run a member reported from the app reads its traces as that member sees them
    Given a run a member reported from the app
    When the run is graded
    Then its traces are read through that member's view

  @unit
  Scenario: Grading a run whose reporter is not known reads its traces as the public
    Given a run whose messages were recorded before reporters were
    When the run is graded
    Then its traces are read as the public sees them
    And Restricted content stays hidden
    And a warning names the run and why it reads as the public, with no content
    And a run where only some messages named a reporter gives its reason as partially reported

  @unit
  Scenario: Messages from a second credential make the run grade as the public
    Given a run reported by a credential whose view includes Restricted content
    And another credential reports messages to the same run id naming other trace ids
    When the run is graded
    Then its traces are read as the public sees them
    And the second credential's trace ids are not read through the first credential's view

  @unit
  Scenario: Grading keeps no plan window, as before
    Given a reporter whose view carries a plan's visibility window
    When the run is graded
    Then only the reporter's content and cost visibility apply to the spans grading reads

  @unit
  Scenario: A trace id the reporter's own events did not name is read as the public
    Given a run whose messages all name one reporter
    And grading finds a trace id those messages did not name, from the run's state or its finish
    When the run is graded
    Then the traces its messages named are read through the reporter's view
    And the other trace id is read as the public sees it

  @unit
  Scenario: Grading waits while the reporter's privacy policy cannot be resolved
    Given the privacy policy behind the reader's view cannot be resolved
    When the run is graded
    Then grading reads no spans and fails, so it is retried
    And it never grades through the fail-closed view
    And on the last attempt it records a failed result for each evaluator, naming the privacy policy

  @unit
  Scenario: An evaluator that does not read the trace is graded while the privacy policy cannot be resolved
    Given the privacy policy behind the reader's view cannot be resolved
    And no evaluator of the run reads the trace
    When the run is graded
    Then the evaluators are graded without resolving the reader's view

  @unit
  Scenario: Grading never sees system or tool turns the reporter's view hides
    Given a reporter whose view hides system or tool content but shows the input
    When the run is graded
    Then grading reads every span's input, output and their message-carrying params as hidden
    And when the reporter's view shows system and tool content, grading reads them as given

  @unit
  Scenario: A dropped system or tool category hides the conversation from every grading reader
    Given a project whose privacy policy drops tool content
    And a reporter who could otherwise see every category, an admin included
    When the run is graded
    Then grading reads every span's input and output as hidden

Feature: Notifications follow the project's content setting
  An automation tells people about a trace by email, Slack or webhook, and a scheduled report
  lists traces. Nobody signs in to read a message, so its text is what the project shows to an
  anonymous viewer. Matching reads the stored trace, so the setting never changes what fires.

  @unit
  Scenario: Every notification channel hides the input and output the project restricts
    Given a project that restricts trace input and output
    And an automation that sends an email, a Slack message or a webhook when a trace matches
    When a matching trace settles
    Then the notification is sent
    And it reads "[REDACTED]" where the input and the output would be

  @unit
  Scenario: Every match in a digest is hidden
    Given a project that restricts trace input and output
    And an automation that sends one message for several matching traces
    When the digest is sent
    Then no match in it contains restricted input or output

  @unit
  Scenario: An alert on restricted content still fires
    Given a project that restricts trace input and output
    And an alert whose condition matches on that content
    When a matching trace settles
    Then the condition is checked against the stored content
    And the alert is sent and recorded as it is without the restriction

  @unit
  Scenario: A trace whose full record cannot be read stays hidden
    Given a project that restricts trace input and output
    And a process that cannot read the full record of a matching trace
    When the notification is sent
    Then it does not contain the restricted input or output

  @unit
  Scenario: A project that restricts nothing gets the same notification as before
    Given a project with no content restriction
    When a matching trace settles
    Then the notification contains the stored input, output and metadata unchanged

  @unit
  Scenario: A scheduled report lists the same traces without restricted text
    Given a project that restricts trace input and output
    And a scheduled report that lists traces
    When the report reads its traces
    Then it lists the same traces as without the restriction
    And each row reads "[REDACTED]" where the input and the output would be

  @unit
  Scenario: The default Slack message hides the event details the project restricts
    Given a project that restricts what its tracked events say
    And an automation that sends the default Slack message
    When a matching trace with a tracked event settles
    Then the message names the event without its restricted details

  @unit
  Scenario: A report chart hides the group names the project restricts
    Given a project that restricts the user attribute
    And a scheduled report with a pie chart grouped by user
    When the report reads its charts
    Then each slice reads "[REDACTED]" and a number instead of the user
    And the slices and their values are the same as without the restriction

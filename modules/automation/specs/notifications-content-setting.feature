Feature: Notifications follow the project's content setting
  An automation tells people about a trace by email, Slack or webhook, and a scheduled report
  lists traces. Nobody signs in to read a message, so its text is what the project shows to an
  anonymous viewer. Matching reads the stored trace, so the setting never changes what fires.
  What each limit hides in the text is in modules/trace/specs/trace-viewer-protection.feature.

  @unit
  Scenario: Every notification channel hides the input and output the project restricts
    Given a project that restricts trace input and output
    And an automation that sends an email, a Slack message or a webhook when a trace matches
    When a matching trace settles
    Then the notification is sent
    And it reads "[REDACTED]" where the input and the output would be

  # A tool result or an instruction can sit anywhere in captured text, in any format, so the text
  # is hidden whole rather than searched.
  @unit
  Scenario: Every notification channel hides the whole text when tool calls are restricted
    Given a project that restricts only its tool calls or only its system instructions
    And a matching trace whose output is a list of messages with a tool result in it
    When the matching trace settles
    Then each email, Slack message and webhook reads "[REDACTED]" for the input and the output
    And it shows neither the custom metadata nor the event details of the trace

  @integration
  Scenario: An email and a report follow the trace module's own answer on tool calls
    Given a project that restricts only its tool calls
    And a trace whose input and output are a list of messages with a tool result of several lines
    When an alert email and a scheduled report quote the trace
    Then both read "[REDACTED]" where its text would be, and neither shows the tool result
    And without the restriction both show the stored text

  @unit
  Scenario: Metadata stays in a message when only the input or the output is restricted
    Given a project that restricts trace input and output but nothing else
    And an automation whose template quotes metadata that holds none of the restricted text
    When a matching trace settles
    Then the message shows that metadata unchanged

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
    And its time, status, model, cost and duration are unchanged

  @unit
  Scenario: A scheduled report hides the whole text when tool calls are restricted
    Given a project that restricts only its tool calls or only its system instructions
    And a scheduled report that lists traces
    When the report reads its traces
    Then each row reads "[REDACTED]" for the input and the output, as an alert does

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

  @unit
  Scenario: A message is written without the trace's steps, errors and evaluations
    Given a matching trace with a step, an error and an evaluation
    When the matching trace settles
    Then what is handed over for the message holds none of the three

  @unit
  Scenario: A grouped value alert hides the group names and still alerts per group
    Given a project that restricts an attribute or a content category
    And an alert on a query's value for each group
    When two groups pass the threshold
    Then each group gets its own alert, once
    And each alert reads "[REDACTED]" where the group's value would be

  @unit
  Scenario: A value alert hides its group names when the privacy settings cannot be read
    Given an alert on a query's value for each group
    And a project whose privacy settings cannot be read
    When a group passes the threshold
    Then the alert is sent and reads "[REDACTED]" where the group's value would be

  @unit
  Scenario: A scheduled report hides the model the project restricts
    Given a project that restricts the attribute that names the model
    And a scheduled report that lists traces
    When the report reads its traces
    Then each row reads "[REDACTED]" where the model would be
    And the rest of the row is the same as without the restriction

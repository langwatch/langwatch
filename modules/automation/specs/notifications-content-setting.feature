Feature: Notifications follow the project's content setting
  An automation tells people about a trace by email, Slack or webhook, and a scheduled report
  lists traces. Nobody signs in to read a message, so its text is what the project shows to an
  anonymous viewer. Matching reads the stored trace, so the setting never changes what fires.
  What each limit hides in the text is in modules/trace/specs/trace-viewer-protection.feature.
  A message people read shows "[Hidden by this project's privacy setting]" for hidden text; a
  webhook body keeps "[REDACTED]", which its receiver may parse.

  @unit
  Scenario: Every notification channel hides the input and output the project restricts
    Given a project that restricts trace input and output
    And an automation that sends an email, a Slack message or a webhook when a trace matches
    When a matching trace settles
    Then the notification is sent
    And it shows the hidden text's marker where the input and the output would be

  @unit
  Scenario: A message people read says why its text is hidden, a webhook keeps the marker
    Given a project that restricts any part of its trace content
    When an email, a Slack message, a scheduled report and a webhook quote a trace
    Then the email, the Slack message and the report read "[Hidden by this project's privacy setting]"
    And the webhook reads "[REDACTED]"

  @unit
  Scenario: Stored text that holds a marker is sent as it is
    Given a project with no content restriction
    And a matching trace whose input holds "[REDACTED]" itself
    When the matching trace settles
    Then the Slack message shows that input unchanged

  # One part of a trace can repeat another, in any format, so the text is hidden whole.
  @unit
  Scenario: Every notification channel hides the whole text when one part is restricted
    Given a project that restricts any one part of its trace content
    And a matching trace whose output is a list of messages with a tool result in it
    When the matching trace settles
    Then no email, Slack message or webhook shows any of the input or the output
    And none shows the custom metadata or the event details of the trace

  @integration
  Scenario: An email and a report follow the trace module's own answer on tool calls
    Given a project that restricts only its tool calls
    And a trace whose input and output are a list of messages with a tool result of several lines
    When an alert email and a scheduled report quote the trace
    Then both read "[Hidden by this project's privacy setting]" where its text would be, and neither shows the tool result
    And without the restriction both show the stored text

  @unit
  Scenario: Custom metadata is hidden with the input and the output
    Given a project that restricts a part of its trace content
    And an automation whose template quotes a custom metadata field
    When a matching trace settles
    Then the message shows the hidden text's marker where that field would be

  @unit
  Scenario: A template that reads inside a hidden metadata field shows the marker
    Given a match whose custom metadata was hidden
    When a template quotes a name inside a custom metadata field, or passes one through a filter
    Then it shows the hidden text's marker and never an empty space
    And the metadata that is not hidden reads as it is

  @unit
  Scenario: A metadata field the trace does not have stays empty when nothing is hidden
    Given a match whose metadata was not hidden
    When a template quotes a metadata field the trace has and one it does not have
    Then the first shows its value and the second shows nothing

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
    And each row reads "[Hidden by this project's privacy setting]" where the input and the output would be
    And its time, status, model, cost and duration are unchanged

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
    Then each slice reads a number and the hidden text's marker instead of the user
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
    And each alert shows the hidden text's marker where the group's value would be

  @unit
  Scenario: A value alert hides its group names when the privacy settings cannot be read
    Given an alert on a query's value for each group
    And a project whose privacy settings cannot be read
    When a group passes the threshold
    Then the alert is sent and shows the hidden text's marker where the group's value would be

  @unit
  Scenario: A scheduled report hides the model the project restricts
    Given a project that restricts the attribute that names the model
    And a scheduled report that lists traces
    When the report reads its traces
    Then each row reads "[Hidden by this project's privacy setting]" where the model would be
    And the rest of the row is the same as without the restriction

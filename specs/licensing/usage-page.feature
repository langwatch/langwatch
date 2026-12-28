Feature: Usage page
  The Usage page shows what an organization used this month against what its plan
  includes: the plan and its next step, the month's events day by day and by type, each
  project's share and the seats in use. Plan & billing is where the plan is changed and paid.

  Background:
    Given I am logged in as an organization admin on the hosted product

  # Navigation names

  @unit
  Scenario: The settings menu names the two billing pages Usage and Plan & billing
    When I open the settings menu on the hosted product
    Then I see "Usage" linking to /settings/usage
    And I see "Plan & billing" linking to /settings/subscription

  # Plan strip

  @integration
  Scenario: A Free organization sees its plan and the upgrade on top
    Given the organization is on the Free plan with 50,000 events and 2 full seats a month
    When I open the Usage page
    Then the plan strip reads "Free plan" with a "Current" chip
    And it reads "€0 · 50,000 events and 2 full seats a month"
    And "Upgrade to Growth" opens the Growth seat dialog on Plan & billing

  @integration
  Scenario: A Growth organization sees its price and manages its subscription
    Given the organization is on Growth with 3 full seats billed monthly in euros
    When I open the Usage page
    Then the plan strip reads "Growth plan" and the monthly price for 3 full seats, excl. VAT
    And "Manage subscription" opens Plan & billing

  # The month

  @integration
  Scenario: Events this month are shown against the allowance, day by day
    Given the organization sent 31,800 events this month on a 50,000 allowance
    When I open the Usage page
    Then "Events this month" reads "31,800" "of 50,000 included" with a meter
    And a bar is drawn for each day of the month
    And it says when the count resets

  @integration @regression
  Scenario: The events card says what counts as an event and links the full list
    Given the organization is metered on events
    When I open the Usage page
    Then "Events this month" says spans, logs, metrics, evaluation results, experiment results and simulations count as events
    And a "What counts as an event" link opens the billable events page

  @integration
  Scenario: A Growth organization sees the overage price instead of a meter
    Given the organization is on Growth
    When I open the Usage page
    Then "Events this month" reads "200,000 included, then €5 per 100,000"
    And no meter is drawn

  @integration
  Scenario: A new organization with no events is pointed at tracing setup
    Given the organization sent no events this month
    When I open the Usage page
    Then I see "No events yet this month. Send your first trace and it shows up here."
    And a "Set up tracing" link
    And no "By project" section

  @integration
  Scenario: The page says when the month's events cannot be read
    Given the usage store cannot answer
    When I open the Usage page
    Then the events card says the count could not be loaded
    And no empty state claims the organization sent nothing

  # LangWatch models

  @integration
  Scenario: The month's spend on LangWatch models is shown in dollars
    Given the organization spent 12.5 USD on LangWatch models this month
    When I open the Usage page
    Then a "LangWatch models" card reads "Spent this month" "12.50 USD"

  @integration
  Scenario: A new organization that has spent nothing sees zero spend and the whole free allowance
    Given the organization spent nothing on LangWatch models and has a 1.00 USD free allowance
    When I open the Usage page
    Then the "LangWatch models" card reads "Spent this month" "0.00 USD"
    And it reads "One-off free allowance" "1.00 of 1.00 USD left"

  @integration
  Scenario: A used free allowance shows what is left of it
    Given the organization has used part of a 1.00 USD free allowance
    When I open the Usage page
    Then the "One-off free allowance" row reads "0.62 of 1.00 USD left"

  @integration
  Scenario: An organization with no free allowance shows no allowance row
    Given the organization is billed for usage and has no free allowance
    When I open the Usage page
    Then the "LangWatch models" card shows the spend
    And no "One-off free allowance" row is shown

  @integration
  Scenario: A spend that cannot be read is not shown as zero
    Given the models spend read fails
    When I open the Usage page
    Then the card says "Spend this month could not be read just now." with a Retry
    And no spend figure is shown
    And the free allowance is still shown

  @integration
  Scenario: A free allowance that cannot be read is said, not left out silently
    Given the free allowance read fails
    When I open the Usage page
    Then the card says "The free allowance could not be read just now." with a Retry
    And the spend is still shown

  @integration
  Scenario: A reader without access to model usage sees no card
    Given I hold neither the grant to read model usage nor the one to read the free allowance
    When I open the Usage page
    Then no "LangWatch models" card is shown

  @integration
  Scenario: A reader who sees only some projects is told the spend covers those
    Given the spend read covers only the projects I can access
    When I open the Usage page
    Then the "Spent this month" row says it is for the projects I can access

  @integration
  Scenario: An organization without the Models release sees no spend row and no error
    Given the models spend read answers "not found" because the Models release is off
    When I open the Usage page
    Then no "Spent this month" row and no error is shown
    And the free allowance is still shown when there is one

  @integration
  Scenario: A paid organization refused the spend sees no empty card
    Given the spend read is refused or not found and the organization has no free allowance
    When I open the Usage page
    Then no "LangWatch models" card is shown

  @integration
  Scenario: The free allowance is a one-off and the spend includes what it covered
    Given the organization has a free allowance
    When I open the Usage page
    Then the allowance row is "One-off free allowance" and says it is not renewed each month
    And the "Spent this month" row says it includes what the free allowance covered, not money owed

  @integration
  Scenario: The spend is called not owed only for an organization on the free allowance
    Given the free allowance cannot be read, or the organization has none
    When I open the Usage page
    Then the "Spent this month" row does not say it is not money owed

  # By project

  @integration
  Scenario: Each project's share of the month is listed, the busiest first
    Given "support-agent" sent 19,800 events, "triage" 8,200 and "content" 3,800 this month
    And "archive" sent none
    When I open the Usage page
    Then "By project" lists support-agent, triage and content in that order with their counts
    And "archive" is not listed

  @integration
  Scenario: A member who does not administer the organization sees the month without the breakdown
    Given I am a member without organization:manage
    When I open the Usage page
    Then "Events this month" shows the count and the meter
    And no daily bars and no "By project" section are shown
    And nothing says the count could not be loaded

  # By type

  @integration
  Scenario: The month's events are split by type
    Given the organization sent spans, logs, metrics, evaluations and experiments this month and no scenarios
    When I open the Usage page
    Then "By type" lists Spans, Logs, Metrics, Evaluations, Experiments and Scenarios in that order with their counts
    And Scenarios reads "0"
    And Metrics says "1 per series per hour"

  @integration
  Scenario: The page says when the split by type cannot be read
    Given the per-type read failed for an events-metered organization
    When I open the Usage page
    Then it says "The month by type could not be loaded."
    And no "By type" section is shown
    And the day and project breakdowns are still shown

  @integration
  Scenario: A trace-metered organization sees no split by type
    Given the organization is on a legacy tiered plan metered in traces
    When I open the Usage page
    Then no "By type" section is shown
    And nothing says the split by type could not be loaded

  # Seats

  @integration
  Scenario: Full seats in use are shown against the plan with a link to Users
    Given 1 of the 2 full seats on the plan is taken
    When I open the Usage page
    Then the Seats card reads "1 / 2" full seats
    And "Manage in Users" opens /settings/members

  @integration
  Scenario: Free explains Lite members instead of counting zero of zero
    Given the organization is on the Free plan
    When I open the Usage page
    Then the Lite members row reads "Lite members come with Growth, read only, free and unlimited."
    And it does not read "0 / 0"

  @integration
  Scenario: A plan without Lite seats shows no Lite row
    Given the organization is on a legacy tiered paid plan
    When I open the Usage page
    Then the Seats card has no Lite members row

  # The month breakdown read

  @unit
  Scenario: The month breakdown counts each day and each project of an events-metered organization
    Given an events-metered organization with two named projects and events on three days this month
    When the month breakdown is read
    Then every day of the month is answered, the three days with their counts and the rest with zero
    And each project with events is answered with its name and count, the busiest first
    And the reset date is the first day of next month

  @unit
  Scenario: A trace-metered organization gets no daily series
    Given an organization metered in traces
    When the month breakdown is read
    Then it answers no daily series
    And it still answers each project's count

  @unit
  Scenario: The month breakdown counts an events-metered organization's month by kind
    Given an events-metered organization that sent spans, log records, metric series, evaluations, experiment steps and scenario steps this month
    When the month breakdown is read
    Then it answers spans, logs, metrics, evaluations, experiments and scenarios in that order with their counts
    And a kind with no events this month answers zero

  @unit
  Scenario: A trace-metered organization gets no breakdown by kind
    Given an organization metered in traces
    When the month breakdown is read
    Then it answers no breakdown by kind and does not mark it unavailable

  @unit
  Scenario: The breakdown by kind is marked unavailable when its read fails
    Given an events-metered organization whose per-kind meter read fails
    When the month breakdown is read
    Then it answers no breakdown by kind and marks it unavailable
    And the daily series and the projects are still answered

  @unit
  Scenario: Every billable event type maps to one kind
    Given the event types the meter bills
    When each is mapped to the kind the usage page shows
    Then every one has a kind, experiment and scenario steps grouped under experiments and scenarios
    And an event type the meter does not bill has none

  @unit
  Scenario: Only organization administrators read the month breakdown
    When the month breakdown route is declared
    Then it asks "organization:manage" of the organization, the audience of the limit email

@ops @support
Feature: Report intake allowance per caller
  The public report intake allows each caller ten reports an hour. The count lives in Redis so
  every process spends one allowance; a caller past it is refused with a rate-limit response until
  the window closes. Same limit, window and error code as main (specs/support/bug-reports.feature).
  An IPv6 caller is counted by its /64 network, since one host can hold a whole /64. Slack alerts
  have their own cap across all callers, so a flood fills the inbox but not the channel.

  @unit
  Scenario: A caller past the hourly allowance is refused
    Given a caller has sent ten reports within the hour
    When the same caller sends another
    Then it is refused with the "agent_report_rate_limited" error
    And the refused report is not stored

  @unit
  Scenario: Another caller keeps their own allowance
    Given a caller has used up the hourly allowance
    When a different caller sends a report
    Then it is stored

  @unit
  Scenario: A shared count left without a window is given one
    Given a caller's shared count has no expiry
    When the caller sends another report
    Then the shared count expires after the window

  @unit
  Scenario: The allowance holds in this process when the shared count is unreachable
    Given the shared count cannot be reached
    When a caller sends more reports than the allowance
    Then the excess is refused by this process's own count

  @unit
  Scenario: IPv6 callers in one /64 network share one allowance
    Given a caller has sent ten reports from addresses in one IPv6 /64 network
    When another report arrives from a new address in the same /64 network
    Then it is refused with the "agent_report_rate_limited" error

  @unit
  Scenario: An IPv4-mapped IPv6 caller counts as its IPv4 address
    Given a caller has sent ten reports from an IPv4 address
    When the same caller sends another as an IPv4-mapped IPv6 address
    Then it is refused with the "agent_report_rate_limited" error

  @unit
  Scenario: Past the hourly alert cap, reports are stored without a Slack alert
    Given thirty reports from different callers were alerted on Slack within the hour
    When another report arrives
    Then it is stored
    And no Slack alert is sent for it

  @unit
  Scenario: The team is told once when the hourly alert cap is reached
    Given thirty reports were alerted on Slack within the hour
    When more reports arrive within the same hour
    Then one notice says further reports are only in the Cloud admin
    And no further notice is sent in that hour

  @unit
  Scenario: The cap notice is still sent when the count that crossed the cap answered late
    Given thirty reports were alerted on Slack within the hour
    And the shared count for the next report answers only after the response
    When more reports arrive within the same hour
    Then one notice says further reports are only in the Cloud admin

  @unit
  Scenario: Each hour that reaches the alert cap sends its own notice
    Given the alert cap was reached and noticed in one clock hour
    When the cap is reached again in the next clock hour
    Then a second notice is sent for that hour

  @unit
  Scenario: A notice claim that answers late still sends the notice
    Given the alert cap is reached
    And the shared notice claim answers only after the response
    When the claim lands
    Then the notice is sent once

  @unit
  Scenario: A failing alert cap notice never fails the intake
    Given the hourly alert cap is reached and Slack is unavailable
    When another report arrives
    Then the report is stored and the response is successful

  @unit
  Scenario: The alert cap sends no alert when the shared count is unreachable
    Given the shared alert count cannot be reached
    When a report arrives
    Then it is stored
    And no Slack alert is sent for it

  @unit
  Scenario: A stalled shared alert count never holds the response
    Given the shared alert count does not answer
    When a report arrives
    Then after half a second the report's id is returned
    And no Slack alert is sent for it

  @unit
  Scenario: The alert cap keeps the shared count when only its window cannot be set
    Given the shared alert count is raised but its expiry cannot be set
    When a report arrives
    Then the count Redis returned decides whether it is alerted

  @unit
  Scenario: The Slack alert marks reporter-supplied fields as unverified
    Given Slack notification credentials are configured
    When a report with a contact, an agent and a CLI version is stored
    Then the alert says the contact, agent and CLI are as reported and not verified

Feature: A member who reaches no team waits for one, and can ask for it
  As a member of an organization who is on no team yet, or who follows a link to a project
  I cannot open
  I want to see what I am waiting for, whom to ask, and one button that asks for me
  So that I am not dropped on a page I have no seat for, or silently sent somewhere else

  A Lite Member, or a member the directory or a first single sign-on just created, often has
  no team yet. Home (`/`) used to land them on Coding agents, which is the home of the paid
  Developer seat only. They now land on `/waiting-for-access`. The home resolver's half is in
  specs/ai-gateway/governance/persona-home-resolver.feature, the refused project link in
  specs/navigation/project-address-redirect.feature.

  Request access mails the organization's administrators and Billing members, once a day at
  most per member, and answers with a toast: the page does not change.

  @unit
  Scenario: The waiting page names the support contact first, then the administrators
    Given an organization whose support contact is "Ask #it-help on Slack"
    And whose administrators are "Ada Admin" and "Bo Boss"
    When a member on no team reads whom to ask
    Then the support contact is "Ask #it-help on Slack"
    And the administrators are "Ada Admin" then "Bo Boss", each with their address

  @unit
  Scenario: Request access mails every administrator and answers that it was sent
    Given a member on no team
    When they press Request access
    Then every administrator is mailed that the member waits for team access
    And the mail links to the Users page
    And the answer is that the request was sent

  @unit
  Scenario: A second request on the same day mails nobody again
    Given a member who pressed Request access today
    When they press it again
    Then no administrator is mailed again
    And the answer is that their admins were told today already

  @unit
  Scenario: A request no mail could carry says so
    Given a member on no team
    And no mail can be sent
    When they press Request access
    Then the answer is that the request was not delivered
    And the same member may ask again later the same day

  @unit
  Scenario: A member whose account has no email address cannot request access
    Given a member whose account has no email address
    When they press Request access
    Then the request is refused with the code "seat_request_no_email"

  @integration
  Scenario: The waiting page shows whom to ask and confirms the request with a toast
    Given a member on no team opens "/waiting-for-access"
    Then they see "Waiting for team access" with their organization's name
    And they see their organization's support contact and administrators
    When they press Request access
    Then a toast says their admins were told
    And the waiting page stays where it is

  @integration
  Scenario: A request that failed shows an error toast and keeps the button
    Given a member on no team on the waiting page
    And the request fails
    When they press Request access
    Then an error toast says the request could not be sent
    And Request access can be pressed again

  @integration
  Scenario: A project link the member cannot open explains the refusal
    Given a member opens a link to the project "billing-bot" they cannot open
    When the refusal is drawn
    Then it says they do not have access to "billing-bot", or that it does not exist
    And it shows whom to ask and offers Request access

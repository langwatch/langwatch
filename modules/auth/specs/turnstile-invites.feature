@auth
Feature: A human check before an invitation is accepted or sent
  On a deployment that sets TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, accepting an invitation
  and sending invitations from the browser both pass the same Cloudflare Turnstile check email
  sign-up and provider sign-in ask for (ADR-211, revision v5). Organization owns invitations and
  asks auth through a channel bound to `AuthApi.assertHumanCheckPassed`. The sign-up screens an
  invitation link leads to already carry the check: the emailed link and provider buttons ask
  it. With either key
  missing there is no check. The organization management API, called with an organization key,
  and the seat-request approval that invites on an administrator's behalf are not browser doors
  and are not asked.

  # Auth's operation: the same verifier, one answer per door.

  @integration
  Scenario: Auth's human check refuses a missing or failed token and passes a good one
    Given auth installed with Cloudflare's always-pass test keys
    When organization asks the human check with a token
    Then it passes
    When it asks without a token
    Then it is refused with "auth_human_check_failed"
    And with Cloudflare's always-fail test keys a token is refused with "auth_human_check_failed"

  @integration
  Scenario: Auth's human check asks nothing without both Turnstile keys
    Given auth installed with no Turnstile keys
    When organization asks the human check without a token
    Then it passes

  # Accepting: organization asks before it looks the invitation up.

  @unit
  Scenario: Accepting an invitation passes the human check first
    Given an invitation for somebody signed in
    When they accept it with a token that passes
    Then auth was asked with that token and their resolved address, for an invitation acceptance
    And they join the organization

  @unit
  Scenario: Accepting an invitation without a passed human check joins nothing
    Given an invitation for somebody signed in
    When they accept it and the human check refuses with "auth_human_check_failed"
    Then the acceptance is refused with "auth_human_check_failed"
    And they join nothing and the invitation stays pending

  @unit
  Scenario: Accepting an invitation Cloudflare cannot check fails closed
    Given an invitation for somebody signed in
    When they accept it and the human check answers "auth_human_check_unavailable"
    Then the acceptance is refused with "auth_human_check_unavailable"
    And they join nothing

  # Sending: the browser's invite form and Manage seats are asked; the management API and
  # approvals are not.

  @unit
  Scenario: Sending invitations from the browser passes the human check first
    Given an administrator on the members page
    When they send invitations with a token that passes
    Then auth was asked with that token, for invitation sending
    And the invitations are created

  @unit
  Scenario: Sending invitations without a passed human check creates nothing
    Given an administrator on the members page
    When they send invitations and the human check refuses with "auth_human_check_failed"
    Then the request is refused with "auth_human_check_failed"
    And no invitation is created

  @unit
  Scenario: Invitations sent with an organization key are not asked for a human check
    Given an administrator's organization key, or a seat request being approved
    When invitations are created without a browser's check
    Then auth is not asked and the invitations are created

  @unit
  Scenario: The invite procedures carry the browser's token and the resolved caller to organization
    When the browser accepts an invitation or sends invitations with a challenge token
    Then organization receives that token and the caller's resolved address

  # The screens: the same invisible widget, a fresh token per press.

  @integration
  Scenario: The invitation's accept button sends a fresh challenge token
    Given the page carries a Turnstile site key
    When somebody signed in presses "Accept invitation"
    Then the acceptance carries the token the challenge issued
    And a refused acceptance is explained and the next press carries a fresh token

  @integration
  Scenario: The join offer's accept button sends a challenge token
    Given the page carries a Turnstile site key
    When somebody accepts the invitation a join offer shows
    Then the acceptance carries the token the challenge issued

  @integration
  Scenario: The invite form sends a challenge token with the invitations
    Given the page carries a Turnstile site key
    When an administrator sends invitations
    Then the request carries the token the challenge issued

  @unit
  Scenario: Screens outside auth read auth's Turnstile site key from the deployment
    Given auth's browser config carries a Turnstile site key
    When the shell reads the deployment
    Then the deployment host service answers that site key, and none where auth sets none

  @integration
  Scenario: The invite form takes its token before buying a seat
    Given an invitation that needs one more paid seat, on a page that runs the check
    When the administrator sends it and confirms the seat
    Then the token is held before the seat dialog covers the widget
    And the seat is bought and the invitations carry that token

  @integration
  Scenario: The invite form buys no seat when the check gives no token
    Given an invitation that needs one more paid seat, on a page that runs the check
    When the check issues no token before the seat dialog would open
    Then no seat dialog opens, no seat is bought, no invitation is sent and the refusal is explained

  @integration
  Scenario: Buying seats with invitations takes the token before the seat is bought
    Given Manage seats on the subscription page, on a page that runs the check
    When the administrator buys a seat for somebody and confirms
    Then the seat is bought and the invitation carries the token taken before it

  @integration
  Scenario: Buying seats with invitations buys nothing when the check gives no token
    Given Manage seats on the subscription page, on a page that runs the check
    When the check issues no token
    Then no seat is bought, nobody is invited and the refusal is explained

  @integration
  Scenario: Manage seats holds the token before its confirm dialog opens
    Given Manage seats on the subscription page, on a page that runs the check
    When the confirm dialog is about to cover the drawer and its widget
    Then the token is held first, and the commit sends it without asking again

  @integration
  Scenario: Manage seats says the seats were bought when only the invitations failed
    Given Manage seats on the subscription page, on a page that runs the check
    When the seat is bought and the invitations are then refused by the human check
    Then the screen says the seats were bought and the invitations were not sent

  @integration
  Scenario: Manage seats opens no confirm dialog for a drawer closed while it waited
    Given Manage seats waiting for the human check's token before its confirm dialog
    When the drawer is closed, or closed and opened again, before the token arrives
    Then the confirm dialog does not open for the session that ended

  @integration
  Scenario: Manage seats says the seats were bought when no invitation was created
    Given Manage seats on the subscription page, on a page that runs the check
    When the seat is bought and none of the addresses could then be invited
    Then the screen says the seats were bought and the invitations were not sent

  @integration
  Scenario: Manage seats holds the seat count while it waits for the human check
    Given Manage seats on the subscription page, on a page that runs the check
    When the administrator confirms a seat change before the token has arrived
    Then the seat counts and the address cannot change until the token arrives
    And the confirm dialog then shows the plan that was pressed

  @unit
  Scenario: A held token gone stale refuses at once rather than waiting behind a dialog
    Given a token held before a confirm dialog covered the widget
    When the token's age passes its freshness by the page's clock, whether or not a timer ran
    Then spending it refuses with "auth_human_check_failed" at once

  @unit
  Scenario: Two presses waiting on the same check each send a token of their own
    Given two presses on one page waiting for the human check's token
    When the widget issues a token, and then the next
    Then the first press sends the first token and the second press the next one

  @integration
  Scenario: The invite form says the seats were bought when only the invitations failed
    Given an invitation that needs one more paid seat, on a page that runs the check
    When the seat is bought and the invitations are then refused
    Then the screen says the seats were bought and the invitations were not sent

Feature: Changing passkeys needs a recent sign-in

  A browser session lives for 30 days, so a stolen session cookie must not be
  enough to add or remove a passkey. Every passkey add, rename or removal for a
  signed-in person needs a session they opened within the last 10 minutes,
  whichever client calls the route. The account owner is emailed whenever a
  passkey is added or removed. Creating a new account with a passkey carries no
  session and is not affected.

  @integration
  Scenario: Adding a passkey on an old session is refused
    Given a person signed in more than 10 minutes ago
    When they ask for passkey registration options
    Then the request is refused with "identity_reauthentication_required"
    And no registration challenge is issued

  @integration
  Scenario: Adding a passkey within 10 minutes of signing in is allowed
    Given a person signed in less than 10 minutes ago
    When they ask for passkey registration options
    Then the registration challenge is issued

  @integration
  Scenario: The first passkey also needs a recent sign-in
    Given a person with no passkey who signed in more than 10 minutes ago
    When they finish a passkey registration
    Then the request is refused with "identity_reauthentication_required"

  @integration
  Scenario: Removing a passkey on an old session is refused
    Given a person holding a passkey who signed in more than 10 minutes ago
    When they remove the passkey
    Then the request is refused with "identity_reauthentication_required"
    And the passkey is still on the account

  @integration
  Scenario: Renaming a passkey on an old session is refused
    Given a person holding a passkey who signed in more than 10 minutes ago
    When they rename the passkey
    Then the request is refused with "identity_reauthentication_required"

  @integration
  Scenario: Removing a passkey within 10 minutes of signing in emails the owner
    Given a person holding a passkey named "Work laptop" who signed in less than 10 minutes ago
    When they remove the passkey
    Then the passkey is gone
    And the owner is emailed that the passkey "Work laptop" was removed

  @integration
  Scenario: Adding a passkey emails the owner
    Given a person who signed in less than 10 minutes ago
    When the passkey registration finishes
    Then the owner is emailed that a passkey was added

  @integration
  Scenario: Passkey sign-up without a session is not asked for a recent sign-in
    Given nobody is signed in
    When a new account asks for passkey registration options with an address proof
    Then the step-up check is not consulted
    And nobody is emailed about a passkey change

  @unit
  Scenario: A passkey change refused for an old sign-in sends the person to sign in and back
    Given a person on their Security settings whose sign-in is not recent
    When they add, rename or remove a passkey and the server asks for a recent sign-in
    Then this browser is signed out
    And the sign-in page opens with a way back to the same page
    And no failure is reported

  @integration
  Scenario: The sign-in page says why it opened after a passkey change asked for a recent sign-in
    Given the sign-in page was opened by a passkey change that needs a recent sign-in
    When the page renders
    Then the card says "Sign in again to change your passkeys"
    And the address form is still offered

  @integration
  Scenario: The sign-in page ignores a reason it does not know
    Given the sign-in page was opened with a reason it has no words for
    When the page renders
    Then the card greets the person as "Log in to LangWatch"

  @unit
  Scenario: A passkey change notice that cannot be sent leaves the change standing
    Given the mail delivery fails
    When the owner is told a passkey was added
    Then no error reaches the caller

  @unit
  Scenario: assertRecentSignIn accepts the person's own session opened within 10 minutes
    Given a session the person opened 9 minutes ago
    When assertRecentSignIn is asked for that person and session
    Then it answers without a refusal

  @unit
  Scenario: assertRecentSignIn refuses a session older than 10 minutes
    Given a session the person opened 11 minutes ago
    When assertRecentSignIn is asked for that person and session
    Then it refuses with "identity_reauthentication_required"

  @unit
  Scenario: assertRecentSignIn refuses another person's session
    Given a fresh session that belongs to someone else
    When assertRecentSignIn is asked for the person and that session
    Then it refuses with "identity_reauthentication_required"

  @unit
  Scenario: assertRecentSignIn refuses a missing or unknown session
    When assertRecentSignIn is asked with no session id, or one that names no session
    Then it refuses with "identity_reauthentication_required"

  @unit
  Scenario: assertRecentSignIn refuses a session acting as someone else
    Given a fresh session that is impersonating another person
    When assertRecentSignIn is asked for the session's own user
    Then it refuses with "identity_reauthentication_required"

  @integration
  Scenario: Passkey assertion options offer only the named credentials
    Given a person holding two passkeys
    When assertion options are asked for one of their credential ids
    Then only that passkey is offered

  @integration
  Scenario: Passkey assertion options refuse when no named credential is held
    Given a person holding a passkey
    When assertion options are asked for a credential id they do not hold
    Then it refuses with "passkey_assertion_refused" and reason "unknown_credential"

  @integration
  Scenario: A verified passkey assertion names the passkey and when it was registered
    Given a person holding a passkey named "Office key"
    When a signature by that passkey is verified
    Then the answer carries its credential id, its name and its registration time

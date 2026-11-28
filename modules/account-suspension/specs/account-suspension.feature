Feature: Suspending an abusive account
  One operation switches a person off, ends every credential they hold and stops what runs in
  the organizations only they belong to. It can be undone: unsuspend gives back sign-in, never
  the credentials. Every step calls its owner's API. ADR-209.

  Background:
    Given Olivia holds the platform-operator grant and has a passkey
    And Sam has an account, a browser session, a CLI login and an API key of his own
    And Sam is the only member of "Sam's org", which has a project with a trigger, a virtual key, an organization API key and a workflow runner

  @unit
  Scenario: A suspension switches the person off and ends every credential
    When Olivia suspends Sam with the reason "abuse report"
    Then Sam's account is retired, which ends his browser sessions and CLI logins
    And his membership of "Sam's org" is disabled
    And his own API key and the organization's API key are revoked with the cause "suspended"
    And the organization's virtual key is revoked
    And the project's trigger is turned off
    And the project's workflow runner is stopped
    And the answer counts each change

  @unit
  Scenario: A suspension writes an audit row naming everyone involved
    When Olivia suspends Sam with the reason "abuse report"
    Then the audit log holds an "accountSuspension.suspended" row on Sam
    And it names Olivia, the reason and the counts of what changed

  @unit
  Scenario: An organization with another active member is left alone and reported
    Given Sam is also a member of "Shared org", which has another enabled member, a trigger and a virtual key
    When Olivia suspends Sam
    Then Sam's membership of "Shared org" is disabled
    And no organization key, virtual key, trigger or runner of "Shared org" changes
    And the answer lists "Shared org" as needing a person, with what it holds

  @unit
  Scenario: Suspending twice gives the same end state
    Given Olivia suspended Sam
    When Olivia suspends Sam again
    Then nothing more changes and the answer counts no new change
    And Sam still has exactly one open suspension

  @unit
  Scenario: A suspension that failed part way is finished by the next run
    Given the virtual key step failed while suspending Sam
    Then the suspension stays "suspending" and names the failed step
    When Olivia suspends Sam again
    Then every step is done and the suspension is "active"

  @unit
  Scenario: Unsuspend gives back sign-in and nothing else
    Given Olivia suspended Sam
    When Olivia unsuspends Sam with the reason "appeal accepted"
    Then Sam's account is active again and his membership of "Sam's org" is enabled
    And his workflow runners are started again
    And his keys, virtual keys, sessions, CLI logins and triggers stay off, and the answer says so
    And the audit log holds an "accountSuspension.lifted" row naming Olivia and the reason

  @unit
  Scenario: Unsuspend re-enables only the memberships the suspension disabled
    Given Sam's membership of "Old org" was already disabled before the suspension
    When Olivia suspends and then unsuspends Sam
    Then his membership of "Old org" is still disabled

  @unit
  Scenario: Unsuspending a person with no open suspension is refused
    When Olivia unsuspends Sam, who is not suspended
    Then it is refused with "account_not_suspended"

  @unit
  Scenario: A platform operator cannot be suspended
    When Olivia suspends Priya, who holds the platform-operator grant
    Then it is refused with "account_suspension_operator_refused" and nothing changes

  @unit
  Scenario: Nobody suspends themself
    When Olivia suspends herself
    Then it is refused with "account_suspension_self_refused" and nothing changes

  @unit
  Scenario: An unknown person is refused by name
    When Olivia suspends a user id that names nobody
    Then it is refused with "account_suspension_user_not_found"

  @unit
  Scenario: A preview lists what a suspension would change and changes nothing
    When Olivia previews suspending Sam
    Then the answer lists "Sam's org" as his own and every shared organization as needing a person
    And nothing changes

  @unit
  Scenario: The Ops passkey signature applies once
    Given the challenge Olivia signed to suspend Sam
    When Sam is suspended
    Then the challenge for the same suspension differs, so the same signature cannot run it again
    And changing the person or the reason changes the challenge

  @integration
  Scenario: A suspension is recorded once per person in Postgres
    Given an open suspension for Sam in Postgres
    When a second open suspension for Sam is written
    Then the write is refused and the first stays

  @integration
  Scenario: Only a platform operator reaches the Ops suspension procedures
    When a signed-in person without the platform-operator grant calls the suspension procedures
    Then each is refused and nothing changes

  @integration
  Scenario: The Ops suspension needs a passkey over exactly what it does
    When Olivia suspends Sam with a passkey signature over another person or reason
    Then it is refused with "passkey_assertion_refused" and nothing changes

  @integration
  Scenario: The Ops page suspends an account with a reason and a passkey
    Given Olivia opens the suspensions page in Ops
    When she enters Sam's id and a reason, reads the preview and confirms with her passkey
    Then Sam is listed as suspended with the reason and the counts

  @integration
  Scenario: The Ops page lifts a suspension with a reason and a passkey
    Given Sam is listed as suspended
    When Olivia unsuspends him with a reason and her passkey
    Then Sam is listed as lifted and the page says which credentials stay revoked

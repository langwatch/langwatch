Feature: An agent suspends an account after its operator approves with a passkey
  An operator's agent may ask to suspend one person. The request names the person and the
  reason, the operator's passkey signs both, and the approved session runs one suspension and
  ends. ADR-209, ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key
    And Sam has an account

  @unit
  Scenario: A suspend request names one person and no organization
    Given a request body for "account:suspend" naming Sam
    Then it is a valid request
    And one without a person, with an organization, with functions or with a second scope is refused as invalid
    And a request for any other scope naming a person is refused as invalid

  @unit
  Scenario: The passkey signs the person to suspend
    Given a pending "account:suspend" request naming Sam
    When the approval hash is computed for a request naming another person
    Then the hashes differ

  @integration
  Scenario: The approval page shows the account to suspend
    Given a pending "account:suspend" request naming Sam
    Then Olivia's approval page shows Sam's email and id beside the reason

  @integration
  Scenario: A suspend approval asks for the account's email before the passkey
    Given a pending "account:suspend" request naming Sam
    When Olivia approves without typing Sam's email, or with another email
    Then nothing is signed and the request stays pending
    And once she types Sam's email the passkey signs and the email travels with the approval

  @integration
  Scenario: An unapproved agent call is refused
    Given a pending "account:suspend" request naming Sam that nobody approved
    When the agent asks to suspend Sam with its requester key
    Then it is refused and Sam is not suspended

  @integration
  Scenario: A suspend approval mints only an ops token
    When the agent redeems an approved "account:suspend" request
    Then it answers an ops token and no organization API key

  @integration
  Scenario: The door answers opsSuspend:create only for an account:suspend session
    Given redeemed "account:suspend", "ops:read" and "copy:target" sessions
    Then the door permits "opsSuspend:create" to the "account:suspend" session and refuses it to the others

  @integration
  Scenario: An approved agent suspends the person the passkey signed
    Given a redeemed "account:suspend" session naming Sam
    When the agent suspends Sam
    Then Sam is suspended, and the suspension names the agent, Olivia as approver and the request
    And the session is ended

  @integration
  Scenario: An approval suspends nobody else
    Given a redeemed "account:suspend" session naming Sam
    When the agent asks to suspend Ravi
    Then it is refused with "staff_suspend_subject_mismatch" and nobody is suspended

  @integration
  Scenario: An approval is used once
    Given the agent suspended Sam with its approved session
    When it calls the suspension again with the same ops token
    Then it is refused as revoked

  @integration
  Scenario: An expired approval is never redeemed
    Given an "account:suspend" request approved and left past its redeem window
    When the agent redeems it
    Then it is refused as expired and Sam is not suspended

  @integration
  Scenario: The agent's own keys cannot approve its request
    Given a pending "account:suspend" request naming Sam
    When the agent calls the approval with its requester key or an ops token
    Then it is refused, because approving needs the operator's signed-in session and passkey

  @integration
  Scenario: A key that is no staff key never reaches the suspension route
    When an organization API key calls the suspension route
    Then it is refused by the staff access door

  @integration
  Scenario: The agents page lists the requests waiting for your approval
    Given a pending "account:suspend" request from Olivia's agent naming Sam
    When Olivia opens Agent access
    Then the request is listed as waiting for her approval with a link to its approval page

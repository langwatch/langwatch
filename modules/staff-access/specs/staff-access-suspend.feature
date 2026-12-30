Feature: An agent suspends accounts after its operator approves with a passkey
  An operator's agent may ask to suspend one to 25 people. The request names the people and the
  reason, the operator's passkey signs all of them, and the approved session runs that one batch
  and ends. ADR-209, ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key
    And Sam has an account

  @unit
  Scenario: A suspend request names one to 25 people and no organization
    Given a request body for "account:suspend" naming Sam, and one naming Sam, Tom and Ravi
    Then each is a valid request
    And one without a person, with 26 people, with the same person twice, with an organization, with functions or with a second scope is refused as invalid
    And a request for any other scope naming a person is refused as invalid

  @unit
  Scenario: The passkey signs every person to suspend
    Given a pending "account:suspend" request naming Sam and Tom
    When the approval hash is computed for a request naming another person, or one more or one fewer
    Then the hashes differ
    And naming the same people in another order gives the same hash

  @unit
  Scenario: The passkey signs each person's suspension as it is when they sign
    Given a pending "account:suspend" request naming Sam and Tom
    When the approval hash is computed over another basis for Sam, or with a lift of Sam's still under way
    Then the hashes differ
    And the same bases in another order give the same hash

  @integration
  Scenario: The approval page shows the account to suspend
    Given a pending "account:suspend" request naming Sam
    Then Olivia's approval page shows Sam's email and id beside the reason

  @integration
  Scenario: The approval page lists every account to suspend
    Given a pending "account:suspend" request naming Sam and Tom
    Then Olivia's approval page shows both accounts, each with what suspending it would change

  @integration
  Scenario: A suspend approval asks for the account's email before the passkey
    Given a pending "account:suspend" request naming Sam
    When Olivia approves without typing Sam's email, or with another email
    Then nothing is signed and the request stays pending
    And once she types Sam's email the passkey signs and the email travels with the approval

  @integration
  Scenario: A suspend request naming an account with no email is refused when it is made
    Given Ravi's account has no email
    When the agent asks to suspend Sam and Ravi
    Then it is refused with "staff_suspend_subject_without_email" naming Ravi's user id
    And no request is created, so nobody waits on an approval that could never pass
    And it is refused the same way while a lift of Ravi is still restoring him

  @integration
  Scenario: A batch approval asks for every account's email
    Given a pending "account:suspend" request naming Sam and Tom
    When Olivia approves typing only Sam's email
    Then it is refused with "account_email_mismatch" and the request stays pending
    When she types both emails, one per line, in any order
    Then the approval is accepted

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
    And the trail row records the call's outcome

  @integration
  Scenario: An approval suspends nobody else
    Given a redeemed "account:suspend" session naming Sam
    When the agent asks to suspend Ravi
    Then it is refused with "staff_suspend_subject_mismatch" and nobody is suspended

  @integration
  Scenario: An approved agent suspends every person the passkey signed in one call
    Given a redeemed "account:suspend" session naming Sam and Tom
    When the agent suspends Tom and Sam
    Then each is suspended on their own row naming the agent, Olivia as approver and the request
    And the answer holds one result per person
    And the session is ended

  @integration
  Scenario: An approval runs exactly the signed list
    Given a redeemed "account:suspend" session naming Sam and Tom
    When the agent asks to suspend only Sam, or Sam, Tom and Ravi
    Then it is refused with "staff_suspend_subject_mismatch" and nobody is suspended

  @integration
  Scenario: An approval never runs after a signed person's suspension changed
    Given a redeemed "account:suspend" session naming Sam, signed over Sam's suspension as it was then
    When Sam's suspension is lifted, a lift under way when it was signed finishes, or Sam is suspended anew
    And the agent suspends Sam
    Then it is refused with "account_suspension_decision_changed" and nobody is suspended
    And the session is ended and the trail row records the refusal
    And a batch where only one person's suspension changed is refused whole

  @integration
  Scenario: An unchanged approval runs over the bases it signed
    Given a redeemed "account:suspend" session naming Sam, whose suspension is open, and Tom, never suspended
    When the agent suspends them and neither person's suspension changed
    Then the suspension runs with the basis the passkey signed for each person

  @integration
  Scenario: One refused person does not stop the rest of an approved batch
    Given a redeemed "account:suspend" session naming Sam and Priya, who holds the platform-operator grant
    When the agent suspends them
    Then Sam is suspended and Priya is refused with "account_suspension_operator_refused" by user id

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

  @integration
  Scenario: A request waiting for you stays listed however many sessions came after it
    Given a pending request from Olivia's agent
    And more requests came after it than the agents page lists
    When Olivia opens Agent access
    Then her request is still listed as waiting for her approval

  @integration
  Scenario: The CLI says a suspension is not complete by its exit status
    Given an approved agent suspends Sam and one step fails
    When the CLI prints the answer
    Then it exits with a non-zero status

  @integration
  Scenario: The CLI never reports a suspension a lift took back as done
    Given an approved agent suspends Sam and a lift of that suspension lands while it runs
    When the CLI prints the answer
    Then it says the suspension was lifted before it finished
    And it exits with a non-zero status

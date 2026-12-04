Feature: Ops agent access pages
  The operator's pages for agent access: /ops/agents to enrol agents, watch sessions and revoke
  them, and /ops/agents/approve/:requestId to approve one request with a passkey. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey

  @integration
  Scenario: The agents page reads as not found while the feature is off
    Given the flag "ops_agent_access_enabled" is off
    When Olivia opens "/ops/agents"
    Then she sees a not found page and no agent controls

  @unit
  Scenario: The Agent access link shows only with cloud ops, the operator grant and the flag
    Given cloud ops is on and Olivia holds the platform-operator grant
    When the flag "ops_agent_access_enabled" is off
    Then the ops menu offers no "Agent access" link
    And with the flag on it links to "/ops/agents"

  @integration
  Scenario: An operator without a passkey is sent to add one before enrolling
    Given Pedro holds the platform-operator grant and has no passkey
    When Pedro opens "/ops/agents"
    Then he reads "Add a passkey before you enrol an agent" with a link to "/settings/security"
    And no "Enrol an agent" button is offered

  @integration
  Scenario: Enrolling an agent shows its requester key and setup command once
    When Olivia enrols "desk agent" and confirms with her passkey
    Then the requester key starting "lwsr_" is shown with a copy button
    And the command "pbpaste | langwatch ops setup" is shown, which reads the key from stdin and never holds it
    And the new agent is listed under her agents

  @integration
  Scenario: The requester key stays on screen until the operator presses Done
    Given Olivia enrolled "desk agent" and its requester key is shown
    When she presses Escape or clicks outside the dialog
    Then the requester key is still shown

  @integration
  Scenario: A cancelled passkey prompt enrols nothing
    When Olivia enrols "desk agent" and closes the passkey prompt
    Then she reads that the passkey check did not finish
    And no enrolment is sent

  @integration
  Scenario: The kill switch needs the typed confirmation
    When Olivia asks to revoke all agent access and types "revoke everything"
    Then nothing is revoked and she is asked to type "revoke all" exactly
    And when she types "revoke all" every live session is revoked and the count is shown

  @integration
  Scenario: The kill switch says how many sessions failed to end
    Given one of two live sessions fails to end
    When Olivia revokes all agent access
    Then she reads that one session did not end cleanly and can run it again

  @integration
  Scenario: Revoking an agent from the agents page ends its sessions on screen
    Given Olivia's agent holds a live session
    When she revokes the agent
    Then the page reads the overview again and the session shows as revoked

  @integration
  Scenario: An operator revokes a live session from the agents page
    Given a live session on "ACME"
    When Olivia revokes it and confirms
    Then the session reads as revoked

  @integration
  Scenario: The approval page shows the request with the reason as plain text
    Given a pending request whose reason holds markup
    When Olivia opens its approval page
    Then she sees the organization name and id, each scope with its plain line, the machine, the request IP and a countdown
    And the reason shows exactly as typed, with no markup rendered

  @unit
  Scenario: The approval countdown reads in hours and minutes
    Given a pending request with 1 hour 59 minutes 44 seconds left
    Then the approval page reads "In 1 h 59 min unless you decide first"
    And under an hour it reads minutes and seconds, under a minute seconds

  @integration
  Scenario: A request the operator may not open reads as not found
    Given the request belongs to another operator's agent
    When Olivia opens its approval page
    Then she sees "Request not found" and no approve button

  @integration
  Scenario: Content access asks for the organization name before the passkey
    Given a pending request for "org:content" on "ACME"
    When Olivia approves without typing the organization name
    Then she is asked to type it and no passkey ceremony starts
    And a content warning is shown
    And when she types "ACME" the ceremony runs with the typed name

  @integration
  Scenario: Spend is off by default and ticking it asks for the organization name
    Given a pending request for "org:support" on "ACME"
    Then the spend tick is off and no organization name is asked for
    When Olivia ticks spend
    Then the organization name is asked for
    And the approval is signed with spend on

  @integration
  Scenario: A refused passkey is shown plainly with a retry
    Given a pending request
    When the server refuses the passkey assertion
    Then Olivia reads why it was refused and can try again
    And the request stays pending

  @integration
  Scenario: A decided or expired request shows its outcome and offers no approval
    Given a request that expired, was approved, lapsed unredeemed, is in use, ended its hour, or was denied
    When Olivia opens its approval page
    Then she reads that outcome and no approve button is offered

  @integration
  Scenario: The owner of a waiting request is offered Approve in the sessions list
    Given Olivia's agent has a request waiting
    When she opens "/ops/agents"
    Then its row offers "Approve", which opens "/ops/agents/approve/<request id>"
    And approving itself stays on that page, after she has read the request

  @integration
  Scenario: Another operator's waiting request offers no Approve
    Given Pedro's agent has a request waiting
    When Olivia opens "/ops/agents"
    Then its row offers no "Approve"

  @integration
  Scenario: A request that expires on screen loses its Approve
    Given Olivia's agent has a request that expires in a moment
    When it expires with the page open
    Then its row offers no "Approve" and no "Revoke"

  @integration
  Scenario: The server says which sessions are the reader's own
    Given requests from Olivia's agent and from Pedro's
    When each reads the agents overview
    Then only their own agent's request is marked as theirs

  @integration
  Scenario: A waiting request says how long is left to approve it
    Given Olivia's agent has a request waiting with 1 hour 59 minutes left
    When she opens "/ops/agents"
    Then its row reads "1 h 59 min left to approve"

  @unit
  Scenario: An approved request says how long its agent has to start
    Given an approved request with 9 minutes left
    Then its row reads "9 min left to start"
    And a live session reads when its hour ends

  @unit
  Scenario: A denied request never started
    Given a request denied before it ran out
    Then its row reads "Never started" and no time still ahead

  @integration
  Scenario: A new request shows without reloading the page
    Given Olivia has "/ops/agents" open
    When her agent asks for access
    Then her browser is hinted to read the page again, and the request shows
    And Pedro's open page is hinted too
    And the page also reads again when she returns to the tab, and never on a timer

  @integration
  Scenario: A late answer to an approval never puts a session back
    Given Olivia approves a request and its agent starts before the answer arrives
    When "/ops/agents" already shows the session as started
    Then it still shows it as started once the answer arrives

  @unit
  Scenario: The agents page goes stale when a request changes
    Given the agents page's overview is cached
    When one of its operator's requests changes
    Then the overview is stale

  @integration
  Scenario: Each step of a request is recorded once for each operator
    Given Olivia's agent asks for access
    When she approves it, the agent starts and she ends the session
    Then each step is recorded for Olivia and for Pedro, with the request's id and nothing else about it
    And a step that cannot be recorded still happens

  @unit
  Scenario: A step is recorded for its owner when the operators cannot be listed
    Given the operators cannot be listed
    When a request of Olivia's agent moves on
    Then the step is recorded for Olivia

  @integration
  Scenario: A failed refresh keeps the page
    Given Olivia has just enrolled an agent and its key is on screen
    When the next read of "/ops/agents" fails
    Then the key stays on screen and the page says it could not load

  @integration
  Scenario: A decided request leaves the waiting list at once
    Given Olivia came from "/ops/agents" to approve a request
    When she approves or denies it and goes back
    Then "/ops/agents" shows its new status, waits on her no more and reads the list again

  @integration
  Scenario: The agents page offers to mark a passkey for approvals
    Given Olivia has a passkey and marked none for approvals
    When Olivia opens the agents page
    Then she is told only a marked passkey approves staff access
    And she can mark one with her passkey

  @integration
  Scenario: The agents page shows the marked passkey and when it can approve
    Given Olivia marked a passkey added a week ago
    When Olivia opens the agents page
    Then the marked passkey shows with when it was added and when it can approve

  @integration
  Scenario: The approval page explains a refusal for an unmarked passkey
    Given a pending request from Olivia's agent on ACME
    And Olivia marked no passkey for approvals
    When Olivia approves it
    Then the page says no passkey is marked for approvals
    And it links to the agents page to mark one

  @integration
  Scenario: The approval page says when a too-new passkey can approve
    Given a pending request from Olivia's agent on ACME
    And Olivia's marked passkey is under a day old
    When Olivia approves it
    Then the page says the passkey is too new and the time it can approve from
    And it links to the agents page

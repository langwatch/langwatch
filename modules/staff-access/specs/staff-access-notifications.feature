Feature: Ops agent access notifications
  An operator hears in their browser that one of their agents asks for access, through the Web Push
  stack Langy uses (modules/notification/specs/web-push.feature). The email stays. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia and Pedro hold the platform-operator grant, and Olivia enrolled "laptop agent"

  Rule: Only the agent's owner is pushed, and only when they turned it on

    @integration
    Scenario: A request pushes to the owner alone
      Given Olivia and Pedro both turned staff access notifications on
      When Olivia's agent asks for access
      Then one push is requested, for Olivia, opening "/ops/agents/approve/<request id>"
      And no other operator is pushed

    @integration
    Scenario: An owner who has not turned notifications on is only emailed
      Given Olivia never chose, or turned staff access notifications off
      When her agent asks for access
      Then no push is requested
      And she is emailed the approval link

    @integration
    Scenario: An owner who lost the operator grant is not pushed
      Given Olivia turned staff access notifications on and her notice runs after she lost the operator grant
      When her agent's request is announced
      Then no push is requested

  Rule: A lock screen shows nothing about the customer

    @integration
    Scenario: The push names the agent and nothing the agent wrote
      Given Olivia turned staff access notifications on
      When her agent asks for access to "ACME" with a reason
      Then the push reads "laptop agent asks for access"
      And it holds no organization name, organization id, reason or machine

    @unit
    Scenario: An agent whose name cannot be read is still announced
      Given the agent's name cannot be read
      When its request is announced
      Then the push reads "Your agent asks for access"

    @unit
    Scenario: Each request has its own notification
      Given two requests from one agent
      Then each push has a tag of its own, so one never replaces the other
      And asking twice for one request queues one push

    @integration
    Scenario: A request push belongs to no customer's project
      Given an "ops:read" request that reaches every organization, or one on "ACME"
      When it is announced
      Then the push names no project

    @integration
    Scenario: The push is worth nothing once the request expires
      When Olivia's agent asks for access
      Then the push expires exactly when the request does

  Rule: A push that fails changes nothing else

    @integration
    Scenario: A push that cannot be queued leaves the request and the email standing
      Given notifications cannot be queued
      When Olivia's agent asks for access
      Then the request is created and Olivia is emailed the approval link

    @integration
    Scenario: A notification choice that cannot be read leaves the request and the email standing
      Given Olivia's notification choice cannot be read
      When her agent asks for access
      Then the request is created and Olivia is emailed the approval link

  Rule: A browser is set up from a click and stays set up

    @integration
    Scenario: The agents page offers to turn notifications on
      Given the browser was never asked, or Olivia's choice is not on
      When she opens "/ops/agents"
      Then she sees "Turn on notifications"
      And the browser is not asked until she presses it

    @integration
    Scenario: Turning notifications on stores this browser and the choice
      When Olivia presses "Turn on notifications" and the browser allows it
      Then this browser's subscription is stored and her staff access choice reads enabled
      And the page reads "Notifications are on in this browser"

    @integration
    Scenario: A choice made in another browser does not read as on here
      Given Olivia turned notifications on elsewhere and this browser was never asked
      When she opens "/ops/agents"
      Then she sees "Turn on notifications"

    @integration
    Scenario: A browser already set up is stored again when the page opens
      Given Olivia's choice is on and the browser allows notifications
      When she opens "/ops/agents"
      Then this browser's subscription is stored again without asking her

    @integration
    Scenario: A browser allowed again is stored again
      Given "/ops/agents" is open in a browser that is set up
      When Olivia blocks notifications in the browser's settings and allows them again
      Then this browser's subscription is stored again without asking her

    @integration
    Scenario: A save that outlives its permission does not count
      Given "/ops/agents" is storing this browser's subscription
      When Olivia blocks notifications, allows them again, and only then the save answers
      Then this browser's subscription is stored again before the page reads as on

    @integration
    Scenario: An operator without a passkey can still turn notifications off
      Given notifications are on in this browser and Olivia removed her last passkey
      When she opens "/ops/agents"
      Then she can turn notifications off

    @integration
    Scenario: A dismissed browser prompt leaves the button
      When Olivia presses "Turn on notifications" and dismisses the browser's prompt
      Then nothing is saved and "Turn on notifications" is still offered

    @integration
    Scenario: A browser that blocks notifications says how to allow them
      Given the browser blocks notifications for this site
      When Olivia opens "/ops/agents"
      Then she reads how to allow them and no button asks again

    @integration
    Scenario: A browser that cannot push says so in one line
      Given a browser without push
      When Olivia opens "/ops/agents"
      Then she reads that it can't show notifications and that requests still reach her by email

    @integration
    Scenario: A browser the push service refuses offers another try
      Given the browser allows notifications and cannot subscribe
      When Olivia presses "Turn on notifications"
      Then she reads that they couldn't be turned on, nothing is saved, and she can try again

    @integration
    Scenario: A choice that cannot be saved does not read as on
      Given saving the choice fails
      When Olivia presses "Turn on notifications" and the browser allows it
      Then the page does not read as on and the button is offered again

    @integration
    Scenario: Turning notifications off drops this browser
      Given notifications are on in this browser and no other feature uses them
      When Olivia presses "Turn off"
      Then her staff access choice reads declined and this browser's subscription is removed

    @integration
    Scenario: A choice read from before turning off never turns them back on
      Given Olivia's choice was being read when she pressed "Turn off"
      When that read answers after her choice was saved
      Then her choice still reads declined

    @integration
    Scenario: Notifications that fail in this browser can be turned off
      Given Olivia's choice is on and this browser cannot subscribe
      When she presses "Turn off"
      Then her staff access choice reads declined

    @integration
    Scenario: A choice that is on can be turned off in any browser
      Given Olivia's choice is on, she has no passkey, and this browser was never asked, blocks notifications or cannot push
      When she opens "/ops/agents"
      Then she can turn notifications off
      And she is not offered to turn them on

    @integration
    Scenario: Turning staff access off keeps another feature's notifications
      Given Langy notifications are on in this browser too
      When Olivia turns staff access notifications off
      Then this browser's subscription stays

    @integration
    Scenario: Enrolling an agent offers notifications after the passkey
      When Olivia enrols an agent in a browser that is not set up
      Then the dialog with the key also offers "Turn on notifications"
      And turning them on keeps the key on screen

    @integration
    Scenario: The approval page offers notifications while this browser is not set up
      Given the browser was never asked
      When Olivia opens an approval page
      Then she sees "Turn on notifications"
      And in a browser that is set up the page says nothing about notifications

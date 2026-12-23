Feature: An organization's admins ask for overseer access
  Personal projects are private to their owner. With overseer access an organization's admins can
  look inside. Looks are recorded in the audit log (ADR-272). LangWatch turns it on,
  one organization at a time. This is how an admin asks: a card under the people in Settings, Users,
  and one stored request per organization that says who asked, when and why.

  Background:
    Given the organization "Acme" with an admin "Ada Admin" and a member "Mo Member"

  Rule: One request per organization, stored first and told to LangWatch staff after

    @unit @integration
    Scenario: An admin asks for overseer access
      Given overseer access is off for Acme and nobody has asked
      When Ada asks with the reason "Our security review needs it"
      Then the request is stored with Ada, the time and the reason
      And LangWatch staff are told on their own Slack who asked, for which organization and why
      And overseer access is still off

    @integration
    Scenario: The request leaves an audit log row
      When Ada asks with the reason "Our security review needs it"
      Then the audit log names Ada, Acme, the action and the reason

    @unit
    Scenario: Asking again does not create a second request
      Given Ada has asked
      When another admin asks with another reason
      Then they are told Ada asked, and when
      And the stored request keeps Ada's name, time and reason
      And LangWatch staff are not told again

    @integration
    Scenario: Someone who is not an admin cannot ask or read the request
      When Mo asks for overseer access, or reads whether somebody has
      Then he is refused, and nothing is stored or sent

    @unit
    Scenario: Nothing is asked for while overseer access is on
      Given overseer access is on for Acme
      When Ada asks anyway
      Then she is told it is on, and nothing is stored or sent

    @unit
    Scenario: A notice that fails does not lose the request
      Given LangWatch's Slack does not answer
      When Ada asks
      Then the request is stored, and she is told it was requested and that staff do not know yet
      And the request is marked as not told to staff

    @unit
    Scenario: Asking again sends a notice that staff did not get
      Given Ada has asked, and LangWatch staff were not told
      When another admin asks
      Then staff are told of Ada's request, and no second request is stored
      And once they were told, asking again tells them nothing more

    # The request is closed when an admin's card, or a new ask, finds overseer access on.
    @unit
    Scenario: A request is answered once overseer access is on
      Given Ada has asked, and overseer access was then turned on and seen to be on
      When it is turned off again
      Then an admin is offered to ask again
      And asking stores a new request and tells staff

    @unit
    Scenario: Someone with no name is shown by their email
      Given Ada's name is empty
      When she asks
      Then the request shows her email

    @unit
    Scenario: An installation without the staff Slack keeps the request
      Given this installation has no staff Slack
      When Ada asks
      Then the request is stored, marked as not told to staff
      And she is told that this installation has no way to tell them

  Rule: The card in Settings shows an admin where the request stands

    @integration
    Scenario: An admin asks from the card
      Given overseer access is off for Acme and nobody has asked
      When Ada opens Users, reads what overseer access is, writes a reason and asks
      Then the card says who asked and when, and that LangWatch will get back to her
      And it no longer offers to ask

    @integration
    Scenario: A request that did not reach LangWatch can be sent again from the card
      Given Ada has asked, and LangWatch staff were not told
      When she reads the card
      Then it says who asked and when, that LangWatch's team was not reached, and offers to try again
      And once staff were told, it says LangWatch will get back to her and offers nothing more

    @integration
    Scenario: The card on an installation without the staff Slack says who to ask
      Given this installation has no staff Slack
      When Ada asks from the card
      Then it says who asked and when, that the request is saved, and to ask whoever runs the installation
      And it does not offer to try again

    @integration
    Scenario: The card says when overseer access is on
      Given overseer access is on for Acme
      When Ada opens Users
      Then the card says it is on for the organization's admins and links to the audit log

    @integration
    Scenario: Only admins see the card
      When Mo opens Users
      Then there is no overseer access card, and nothing about it is read

    @integration
    Scenario: A card that cannot load offers to try again
      Given the request cannot be read
      When Ada opens Users
      Then the card says so and offers to try again, and does not offer to ask

    @integration
    Scenario: A request that could not be sent keeps what was written
      Given asking fails
      When Ada writes a reason and asks
      Then she sees the error, and her reason is still there to send again

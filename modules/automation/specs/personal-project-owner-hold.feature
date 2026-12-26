Feature: Automations of a personal project are its owner's

  Only its owner sees inside a personal project, and an overseer may look while the organisation has
  overseer access (ADR-272). An automation carries what is inside to wherever it sends, so it runs
  only when whoever saved it last may look inside now. Otherwise it is held: it stays as it is and
  sends nothing until the owner saves it. Only the owner creates, changes, tests or deletes one.

  # Where no owner is clear, whoever holds a direct grant on the project counts as the owner.

  # "Closed" and "open" are overseer access off and on. "Saving" is creating or changing an
  # automation or a report; pausing one or switching it on is not.

  Background:
    Given Olive owns a personal project in the organisation "Acme", and Adam is an admin of "Acme"
    And Ben is a member of "Acme" with no right to look inside personal projects

  Rule: What the owner saved always goes out

    @unit
    Scenario: OH01 The owner's automations and reports go out wherever she sends them
      Given Olive was the last to save an e-mail, a Slack, a webhook, a dataset and an annotation automation, an alert and a report
      When "Acme" is closed
      Then each goes out to every destination she chose, other people's addresses included
      And when "Acme" is open each goes out just the same

    @unit
    Scenario: OH02 A shared project's automations go out whoever saved them
      Given an automation in the shared project "Shop"
      Then it goes out whether "Acme" is closed or open, and nobody asks who saved it
      And the answer for the project is reused for a few seconds, however many traces match

  Rule: What an overseer saved goes out only while overseer access is on, and what others saved never

    @unit
    Scenario: OH03 An admin's automations and reports are held, and go out with overseer access on
      Given Adam was the last to save an e-mail, a Slack, a webhook, a dataset and an annotation automation, an alert and a report in Olive's project
      When "Acme" is closed
      Then none of them sends or writes anything, and none is deleted, paused or counted as sent
      When "Acme" is open
      Then each goes out

    @unit
    Scenario: OH13 What anybody else saved is held in both states
      Given Ben was the last to save an automation and a report in Olive's project
      Then neither goes out, whether "Acme" is closed or open

    @unit
    Scenario: OH04 A held automation goes on once the owner saves it
      Given an automation in Olive's project that Adam was the last to save
      When Olive saves it while "Acme" is closed
      Then it goes out

    @unit
    Scenario: OH05 Every save keeps who made it
      When somebody creates an automation, saves it again, replaces its filters or updates it by REST
      Then the automation keeps who that was
      And pausing it, switching it on or a pause by the platform leaves that as it was

    @unit
    Scenario: OH06 The owner reads that an automation is held
      Given an active automation in Olive's project that is held
      When Olive opens the automations page, or asks what happens next with it
      Then she reads that it is held, and "Save this automation again to turn it back on."

  Rule: Where the automation does not say who saved it, the audit log answers

    @unit
    Scenario: OH07 The newest save in the audit log names who saved it
      Given an automation in Olive's closed project that keeps nobody as the last to save it
      Then it goes out when the audit log's newest create or update of it is Olive's
      And it is held when that is Adam's
      And a save that was refused, a pause and a test send do not count

    @unit
    Scenario: OH08 A follow-up action is known by who saves its evaluation's set
      Given a follow-up action in Olive's closed project that only saves of the whole set are on record for
      Then it goes out when every one of them is Olive's
      And it is held when somebody else made one

    @unit
    Scenario: OH09 With nobody on record, it goes out only to the owner's own address
      Given an automation in Olive's closed project that neither the automation nor the audit log names a person for
      And somebody else has a grant on the project, or a save on record names only a key
      Then an e-mail to Olive's address alone goes out
      And an e-mail to anybody else as well, and any other action, is held

    @unit
    Scenario: OH14 With nobody on record, a project only its owner was ever in counts as hers
      Given an automation in Olive's project that no save is on record for
      And every grant on the project and its team is Olive's or one of her own keys'
      And nobody else has a save of an automation there on record
      Then it goes out as one Olive saved, whether "Acme" is closed or open
      And access on the whole organisation is not considered

    @unit
    Scenario: OH15 With nobody on record, anybody else in the project keeps it held
      Given an automation in Olive's project that no save is on record for
      When another person, a group or somebody else's key has a grant on the project or its team
      Or somebody else saved any automation there, or the audit log is too long to be sure
      Then it is held

  Rule: Nothing goes out while the answer is not known

    @unit
    Scenario: OH10 An answer that cannot be read is tried again
      When whether Olive's project is closed, or who saved the automation, cannot be read
      Then nothing is sent, and the delivery is tried again as any failed one is
      And the failure is not remembered as an answer

  Rule: A held report is never said to be sent

    @unit
    Scenario: OH12 Running a held report says it is held
      Given a report in Olive's project that is held
      When an operator asks for a run now
      Then nothing is requested, and the answer is that the report is held
      And a run already on its way when it became held ends as cleared, not as sent or failed, and is not retried

  Rule: Trying one out takes what setting one up takes

    @unit
    Scenario: OH11 A test send and a preview ask for the permission to change an automation
      Then a test send and an e-mail preview in the app, and a test send by REST, each ask for it
      And so in a closed project they are refused to everybody but the owner

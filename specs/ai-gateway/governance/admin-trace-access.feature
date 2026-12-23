Feature: What an organization admin sees of a member's personal project
  A personal project is private to its owner. This file covers the screens an admin meets: the
  governance pages, the page of a closed project, the banner inside an open one, and the view row
  the browser writes.

  Who may see inside, by which kind of key, and what is recorded on the server is
  personal-project-privacy.feature. Decision: ADR-272. "Closed" and "open" mean what they
  mean there.

  Pairs with:
    - specs/ai-gateway/governance/personal-project-privacy.feature     (the rule and the record)
    - specs/ai-gateway/governance/personal-project-readers.feature     (the other words on screens)
    - specs/ai-gateway/governance/personal-workspace-features.feature  (the owner's own screens)
    - specs/ai-gateway/governance/birds-eye-dashboard-v2.feature       (the governance tables)

  Background:
    Given an organization "Acme" with a shared team "Engineering"
    And Olive is a member of "Acme" who owns a personal project with traces in it
    And Adam has the Admin role in "Acme" and is in neither Olive's team nor "Engineering"

  Rule: Governance leads into a personal project only for someone who may look inside

    @integration
    Scenario: A person's governance page links to their traces for someone who may look inside
      Given "Acme" is open and Adam opens Olive's page in Governance
      Then it shows her spend and request counts
      And it links to the traces of her personal project
      And it says that each access is recorded

    @integration
    Scenario: A person's governance page has no link into a closed project
      Given "Acme" is closed
      When Adam opens Olive's page in Governance
      Then it shows her spend and request counts
      And it reads "Their personal project is private. Spend is still counted here."
      And nothing on the page links to her personal project

    @integration @unimplemented
    Scenario: A shared team's traces open with no admin banner
      When Adam opens the traces of "Engineering" from Governance
      Then the traces are shown and no admin banner is drawn
      # An admin belongs to every shared team, so the banner would say nothing there.

    @integration @unimplemented
    Scenario: The Org-wide row is not a link
      Given the spend by team table has an Org-wide row for sources with no team
      When Adam opens Governance
      Then the Org-wide row is plain text and cannot be opened

  Rule: A closed project's page says that it is private, and nothing else

    @integration
    Scenario: The page of a closed project says that it is private
      Given "Acme" is closed
      When Adam opens the address of Olive's personal project
      Then he reads "This project is private" and "Only its owner can see what's inside."
      And the page itself is never mounted, not even while the answer is awaited
      And no admin banner is drawn and no view row is written, because nothing was viewed
      # Evidence: a screenshot, and the network log

    @integration
    Scenario: A full-screen tool of a closed project says that it is private
      Given "Acme" is closed
      When Adam opens a full-screen tool of Olive's personal project by its address
      Then he reads "This project is private" in place of the tool

  Rule: A banner says whose project an admin is in

    @integration
    Scenario: The banner is drawn over another person's personal project
      Given "Acme" is open
      When Adam opens a page of Olive's personal project
      Then a banner names her workspace and says "This is not your data."
      And it says he can look but not change anything, and that the owner can see that he looked
      And "Exit" leads back to Governance

    @integration
    Scenario: The banner claims nothing it cannot know
      Given Adam is in a personal project that has no owner on record, or was let in by a grant while "Acme" is closed, or the server cannot say whether it is closed
      Then one line names the workspace and offers "Exit"
      And it does not say that he can change nothing, or that an owner sees his look

    @integration
    Scenario: Dismissing the banner makes it one line and never hides it
      Given Adam is in Olive's personal project
      When Adam dismisses the banner
      Then one line still names her workspace and offers "Exit"

    @integration
    Scenario: The banner stays inside the project, and off the owner's own
      When Adam opens Settings, or Olive opens her own personal project
      Then no admin banner is drawn

  Rule: The browser's own view row stays beside the server's record

    # The server's record is `personal_project.view` (personal-project-privacy.feature, PP18). This
    # row is written by the browser when the page opens, with its copy in the security feed.

    @integration
    Scenario: Opening a member's personal project writes the browser's view row
      Given "Acme" is open
      When Adam opens Olive's personal project in the app
      Then the browser records one view of her workspace, once for the visit

    @integration
    Scenario: Audit emission is idempotent within a 5-min window per (admin, target, kind)
      Given Adam's view of Olive's personal workspace has just written one row
      When the page is drawn again, refreshed or opened again within 5 minutes
      Then no new row is written
      When Adam opens it again after the 5 minutes have passed
      Then a new row is written

    @integration
    Scenario: Self-view short-circuit — no audit row for own-workspace or team-member view
      When a person's view of their own personal workspace is recorded
      Then no row is written and the answer says nothing was recorded
      And the same holds for a team workspace the person is a member of

    @integration @unimplemented
    Scenario: A change an admin makes in a personal project names the admin
      Given "Acme" is open
      When Adam changes something in Olive's personal project
      Then the audit row for the change names Adam as the one who made it, never Olive

  Rule: An admin of one organization sees nothing of another

    @integration @unimplemented
    Scenario: Admin in org A cannot drill into org B's workspaces
      Given Wendy owns a personal project in "Birch", an organization Adam is not in
      When Adam opens the address of Wendy's personal project
      Then he gets the answer an address of that form gets when no project has it
      And nothing names Wendy or "Birch"
      And no view row is written in either organization

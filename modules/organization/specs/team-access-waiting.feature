Feature: A member who reaches no team waits for one, and can ask for it
  As a member of an organization who is on no team yet, or who follows a link to a project
  I cannot open
  I want to see what I am waiting for, whom to ask, and one button that asks for me
  So that I am not dropped on a page I have no seat for, or silently sent somewhere else

  A Lite Member, or a member the directory or a first single sign-on just created, often has
  no team yet. Home (`/`) used to land them on Coding agents, which is the home of the paid
  Developer seat only. They now land on `/waiting-for-access`. The home resolver's half is in
  specs/ai-gateway/governance/persona-home-resolver.feature, the refused project link in
  specs/navigation/project-address-redirect.feature.

  Request access mails the organization's administrators, the people who can add a member to a
  team, once a day at most per member, and answers with a toast: the page does not change. A
  Billing-only member cannot add anyone to a team, so they are neither named nor mailed here.

  A project link carries only the project's address, which is unique across organizations. The
  request goes to the organization that holds the project when the member belongs to it; a
  project in an organization they are not in, or none at all, is not named, and the answer is the
  same either way, so it never tells whether the project exists.

  @unit
  Scenario: A directory arrival on no team waits for access and opens no project
    Given a person the directory or a first single sign-on admitted on a Lite Member seat
    And another admitted on a full seat
    And neither is on a team or bound to a project
    Then neither may view a project, at the organization or at any project
    And both reach the organization itself, so the waiting page can show whom to ask

  @unit
  Scenario: The waiting page names the support contact first, then the administrators
    Given an organization whose support contact is "Ask #it-help on Slack"
    And whose administrators are "Ada Admin" and "Bo Boss"
    When a member on no team reads whom to ask
    Then the support contact is "Ask #it-help on Slack"
    And the administrators are "Ada Admin" then "Bo Boss", each with their address

  @unit
  Scenario: Request access mails every administrator and answers that it was sent
    Given a member on no team
    When they press Request access
    Then every administrator is mailed that the member waits for team access
    And the mail links to the Users page
    And the answer is that the request was sent

  @unit
  Scenario: A Billing-only member is neither named nor mailed as an administrator
    Given an organization whose administrator is "Ada Admin" and whose Billing member is "Bill Payer"
    When a member on no team reads whom to ask and presses Request access
    Then "Bill Payer" is not named as an administrator
    And only "Ada Admin" is mailed

  @unit
  Scenario: An administrator with an empty display name is named by their address
    Given an administrator whose display name is empty and whose address is "ada@acme.example"
    When a member on no team reads whom to ask
    Then that administrator is named "ada@acme.example"

  @unit
  Scenario: A request from a project link names that project to the administrators
    Given a member on a team who follows a link to the project "billing-bot" they cannot open
    When they press Request access
    Then the mail to the administrators names "billing-bot"
    And it does not say the member is on no team

  @unit
  Scenario: A project link of another organization asks that organization's administrators
    Given a member of "Acme" and "Globex" with "Acme" selected
    And the project "globex-bot" belongs to "Globex"
    When they press Request access on a link to "globex-bot"
    Then only the administrators of "Globex" are mailed, and the mail names "globex-bot"

  @unit
  Scenario: A project link outside the member's organizations is not named
    Given a member of "Acme" only
    When they press Request access on a link to a project of another organization, or to none
    Then the administrators of "Acme" are mailed without naming the project
    And the answer does not tell whether the project exists

  @unit
  Scenario: A same-day repeat answers alike for a live project link and an unknown one
    Given a member of "Acme" whose admins were mailed today without naming a project
    And the project "billing-bot" belongs to "Acme"
    When they press Request access on a link to "billing-bot", and on a link to "no-such-project"
    Then no administrator is mailed again
    And both answers are that their admins were told today, but not about that project

  @unit
  Scenario: A project request after today's mail says that project was not named
    Given a member whose admins were mailed today without naming a project
    When they press Request access on a link to the project "billing-bot"
    Then no administrator is mailed again
    And the answer is that their admins were told today, but not about "billing-bot"

  @unit
  Scenario: A request that reached only some administrators is retried for the rest
    Given a member on no team
    And the mail to one administrator bounces
    When they press Request access
    Then the answer is that the request was sent
    And pressing it again the same day mails only the administrator it missed

  @unit
  Scenario: A request whose delivery could not be recorded is settled later without new mail
    Given a member whose request reached every administrator
    And recording that it was delivered failed
    When they press Request access again a few minutes later
    Then no administrator is mailed again
    And the request counts as delivered from then on

  @unit
  Scenario: A second request while the first is still sending waits for its answer
    Given a member who pressed Request access in one tab, and its mail is still sending
    When they press it in a second tab
    Then the second tab answers only once the first send settled
    And it says their admins were told only if that send reached them

  @unit
  Scenario: A second request that outwaits the first send answers that it is pending
    Given a member who pressed Request access in one tab, and its mail is still sending
    When they press it in a second tab and the first send does not settle within a few seconds
    Then the second tab answers that the request is still sending
    And it does not say the request failed

  @unit
  Scenario: A second request on the same day mails nobody again
    Given a member who pressed Request access today
    When they press it again
    Then no administrator is mailed again
    And the answer is that their admins were told today already

  @unit
  Scenario: A request no mail could carry says so
    Given a member on no team
    And no mail can be sent
    When they press Request access
    Then the answer is that the request was not delivered
    And the same member may ask again later the same day

  @unit
  Scenario: A request from a member with an empty name names them by their address
    Given a member whose display name is empty and whose address is "lena@acme.example"
    When they press Request access
    Then the mail's subject and heading name them "lena@acme.example"

  @unit
  Scenario: A member whose account has no email address cannot request access
    Given a member whose account has no email address
    When they press Request access
    Then the request is refused with the code "seat_request_no_email"

  @integration
  Scenario: The waiting page shows whom to ask and confirms the request with a toast
    Given a member on no team opens "/waiting-for-access"
    Then they see "Waiting for team access" with their organization's name
    And they see their organization's support contact and administrators
    When they press Request access
    Then a toast says their admins were told
    And the waiting page stays where it is

  @integration
  Scenario: A request that failed shows an error toast and keeps the button
    Given a member on no team on the waiting page
    And the request fails
    When they press Request access
    Then an error toast says the request could not be sent
    And Request access can be pressed again

  @integration
  Scenario: A request still sending answers that it is pending, not that it failed
    Given a member on no team on the waiting page
    And an earlier request of theirs is still sending
    When they press Request access
    Then a toast says the request is still sending
    And no error is shown

  @integration
  Scenario: A project link the member cannot open explains the refusal
    Given a member opens a link to the project "billing-bot" they cannot open
    When the refusal is drawn
    Then it says they do not have access to "billing-bot", or that it does not exist
    And it shows whom to ask and offers Request access

  # Overseer access is one switch per organization, off by default (ADR-272). Off: only the owner
  # sees inside a personal project. On: admins, and people they name, may look inside too. Nobody is
  # let in by being added to a team. The rule: specs/ai-gateway/governance/personal-project-privacy.feature.

  @integration
  Scenario: A personal project's address offers no request
    Given an organization with overseer access off
    When a member opens an address of the form every personal project gets
    Then it says only that the project is not open to them, or that it does not exist
    And it names nobody to ask, and offers no Request access
    And "Back to home" and "Sign out" lead on

  @integration
  Scenario: The refusal never tells whether a personal project exists
    Given an organization with overseer access off
    And one personal project's address that exists and one of the same form that does not
    When a member with no role or grant on it opens each
    Then the two pages differ only in the address they quote
    And what each asks the server, and is answered, is the same but for that address

  @integration
  Scenario: A reader whose role would open the project hears that it is private
    Given an organization with overseer access off
    When a member whose organization-wide role would open a personal project opens its address
    Then they read "This project is private" and "Only its owner can see what's inside."

  @integration
  Scenario: With overseer access on, a personal project's address still offers no request
    Given an organization with overseer access on
    When a member who is no overseer opens an address of the form every personal project gets
    Then it names nobody to ask, and offers no Request access

  @unit
  Scenario: Every personal project gets an address of one form
    Given a person's personal workspace is created
    Then its project's address has the form the refusal reads
    And the address of a shared project does not, such as "billing-bot" or "personal-site-Ab3dEf"

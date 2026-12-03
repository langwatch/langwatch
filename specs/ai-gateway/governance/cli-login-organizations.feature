Feature: One CLI login reaches every organization you can access
  As a person who belongs to more than one organization
  I want one `langwatch login` to reach all of them
  So that an agent on my machine can work in any organization and project I can open,
  picking where each command runs with --org, --project or `langwatch switch`

  One login holds one key per organization it reaches, grouped as one login (one device).
  The CLI sends the key of the organization that owns the target project. What a request
  can do is the smaller of the person's live role there and the login's own scope (the
  owner ceiling, ADR-092 section 9). Decisions: dev/docs/adr/212-one-cli-login-reaches-every-organization.md

  Background:
    Given "sam@langwatch.ai" is Admin in "LangWatch", Admin of "Sam Rivera Personal" and Member in "ACME"
    And in "ACME" he is in the team that owns project "support-agent", not the team that owns "billing-bot"

  # ---------------------------------------------------------------------------
  # Approval: what the login reaches
  # ---------------------------------------------------------------------------

  @integration @cli
  Scenario: The default login reaches every organization he belongs to
    When he runs "langwatch login" and approves without changing anything
    Then the exchange answers one key for each of "LangWatch", "Sam Rivera Personal" and "ACME"
    And each key is bound to its whole organization with the CLI default permissions

  @integration @cli
  Scenario: The approval page says what the login will reach
    When he opens the approval page for a code from a CLI that reaches every organization
    Then it shows "All your organizations" with a Change link
    And it says his role in each organization decides what the login can do

  @integration @cli
  Scenario: The approval page lets him narrow the login to organizations or projects
    When he clicks Change on the approval page
    Then he can pick "All your organizations", "Only some organizations" or "Only some projects"
    And approving sends what he picked

  @integration @cli
  Scenario: An older CLI gets the one-organization approval page
    When he opens the approval page for a code from a CLI that signs in to one organization
    Then the page asks him to pick one organization, as before

  @integration @cli
  Scenario: A login narrowed to organizations reaches only those
    When he approves with "Only some organizations" set to "LangWatch" and "Sam Rivera Personal"
    Then the exchange answers keys for those two organizations only
    And no key is minted in "ACME"

  @unit @ui
  Scenario: The approval page never anchors a login in an organization it no longer lists
    Given he picked "Globex" and "ACME" under "Only some organizations"
    And "Globex" is no longer in the list of organizations he belongs to
    When the page picks the organization the login is anchored in
    Then it picks "ACME"

  @integration @cli
  Scenario: A login narrowed to projects reaches only those projects
    When he approves with "Only some projects" set to "langwatch/langy" and "acme/support-agent"
    Then the exchange answers a key in "LangWatch" bound to "langy" only
    And a key in "ACME" bound to "support-agent" only

  @integration @cli
  Scenario: Approving a project he cannot open is refused
    When he approves with "Only some projects" set to "acme/billing-bot"
    Then the approval is refused as forbidden
    And nothing is stamped on the code

  @integration @cli
  Scenario: Approving an organization he is not a member of is refused
    When he approves with "Only some organizations" set to an organization he does not belong to
    Then the approval is refused as forbidden

  @integration @cli
  Scenario: An organization joined later is reached by a login for all organizations
    Given his login reaches all his organizations
    When he joins organization "Globex" as Member
    Then the next token refresh answers a new key for "Globex"
    And he did not log in again

  @integration @cli
  Scenario: A login older than a joined organization's session limit gets no key there
    Given his login for all organizations started two days ago
    And "Globex" limits sessions to one day
    When he joins "Globex" and the CLI refreshes its token
    Then no key for "Globex" is minted

  @integration @cli
  Scenario: An organization joined later is not reached by a narrowed login
    Given his login reaches only "LangWatch"
    When he joins organization "Globex"
    Then the next token refresh mints no key for "Globex"

  @integration @cli
  Scenario: Management stays opt-in and applies to organization-wide parts only
    When he runs "langwatch login --management" and approves all his organizations
    Then each organization-wide key carries only the management permissions he holds there
    And a login narrowed to projects with --management is refused

  # ---------------------------------------------------------------------------
  # Default project and organization
  # ---------------------------------------------------------------------------

  @unit @cli
  Scenario: The CLI asks for a default once when the login reaches more than one project
    Given a terminal
    When the login finishes and reaches 7 projects
    Then the CLI asks him to pick a default project
    And the pick is saved as the default

  @unit @cli
  Scenario: Without a terminal the CLI saves no default and does not wait
    Given no terminal
    When the login finishes and reaches 7 projects
    Then the login ends without asking
    And a command that needs a project fails, listing "langwatch switch" and examples with --project

  @unit @cli
  Scenario: A login that reaches one project uses it
    Given the login reaches only "sam-personal/coding-agents"
    When he runs "langwatch traces search" with no --project
    Then the search runs in "Sam Rivera Personal / coding-agents"

  @unit @cli
  Scenario Outline: The project a command runs in
    Given the default project is "langwatch/langwatch-app"
    And LANGWATCH_PROJECT_ID is "<env>"
    When he runs a project command with --project "<flag>"
    Then it runs in "<project>"

    Examples:
      | flag                           | env   | project                                 |
      | sam-personal/coding-agents | langy | Sam Rivera Personal / coding-agents |
      |                                | langy | LangWatch / langy                       |
      |                                |       | LangWatch / langwatch-app               |

  @unit @cli
  Scenario: A slug in two organizations is refused with the matches
    When he runs a command with --project "sam"
    Then it fails with "matches 2 projects: langwatch/sam, acme/sam"
    And it suggests "--project langwatch/sam"

  @unit @cli
  Scenario: A slug renamed since the last listing no longer selects the project
    Given "langwatch/langy" was renamed after the CLI last listed the projects
    When he runs a command with --project "langy"
    Then it fails instead of running in the renamed project

  @unit @cli
  Scenario: A project list that could not be loaded is never read as empty
    Given the projects in "ACME" could not be listed
    When he runs a command with --project "support-agent"
    Then it fails, saying the projects in ACME could not be listed
    And it suggests "--project <org>/<project>"

  @unit @cli
  Scenario: A login from before this change keeps its personal project as the default
    Given a login made before this change for "LangWatch" only
    When he runs a project command with no --project
    Then it runs in his personal project, as before

  # ---------------------------------------------------------------------------
  # switch and --org
  # ---------------------------------------------------------------------------

  @unit @cli
  Scenario: switch with an argument sets the default without a terminal
    When he runs "langwatch switch langwatch/langwatch-app"
    Then the default project is "LangWatch / langwatch-app"

  @unit @cli
  Scenario: switch lists only what the login reaches
    Given his login reaches only "LangWatch"
    When he runs "langwatch switch"
    Then the list holds only projects in "LangWatch"

  @unit @cli
  Scenario: switch refuses a project outside the login
    Given his login reaches only "LangWatch"
    When he runs "langwatch switch acme/support-agent"
    Then it fails with "this login does not reach acme"
    And the default is unchanged

  @unit @cli
  Scenario: switch with an organization slug sets the default organization
    Given no project the login reaches is named "acme"
    When he runs "langwatch switch acme"
    Then the default organization is "ACME"

  @unit @cli
  Scenario: --org runs an organization command in that organization
    When he runs "langwatch dashboards list --org sam-personal"
    Then the request is made with the login's key for "Sam Rivera Personal"

  @unit @cli
  Scenario: --org and a project from another organization are refused
    When he runs a command with --org "acme" and --project "langwatch/langy"
    Then it fails before any request with "langy is in LangWatch, not ACME"

  @unit @cli
  Scenario: whoami lists every organization, his role and the default
    When he runs "langwatch whoami"
    Then it lists each organization the login reaches with his role there
    And it names the default project and how to change it

  @unit @cli
  Scenario: whoami names the default organization when no project is picked
    Given the default organization is "ACME" and there is no default project
    When he runs "langwatch whoami"
    Then the default it shows is "ACME"

  # ---------------------------------------------------------------------------
  # Role and membership changes
  # ---------------------------------------------------------------------------

  @unit @cli @authz
  Scenario Outline: What a command may do is the smaller of his role and the login
    Given his role in "LangWatch" is "<role>"
    And the login has "<login>"
    When he runs a command that needs "<permission>" in "langwatch/langy"
    Then it is "<result>"

    Examples:
      | role        | login                       | permission          | result  |
      | Admin       | CLI default                 | traces:view         | allowed |
      | Lite Member | CLI default                 | evaluations:manage  | refused |
      | Admin       | CLI default                 | organization:manage | refused |
      | Admin       | CLI default plus management | organization:manage | allowed |

  @unit @cli @authz
  Scenario: A Member's whole-organization key reaches only his teams' projects, read live
    Given his login reaches all of "ACME"
    When he reads traces in "acme/support-agent" and in "acme/billing-bot"
    Then the read in "support-agent" is allowed
    And the read in "billing-bot" is refused
    And after he joins the team that owns "billing-bot" the read there is allowed without a new login

  @unit @cli @authz
  Scenario: A lower role applies on the next request
    Given he is Admin in "LangWatch"
    When an admin makes him Lite Member
    Then his next "langwatch evaluators create --project langwatch/langy" is refused
    And the error names his role and says to ask a LangWatch admin
    And it does not tell him to log in again

  @integration @cli @authz
  Scenario: Removal from an organization ends the login there only
    When an admin removes him from "ACME"
    Then the next token refresh drops "ACME" with reason "offboarded" and retires its key
    And the keys for "LangWatch" and "Sam Rivera Personal" keep working

  @unit @cli @authz
  Scenario: The CLI says when he is no longer a member of an organization
    Given the login lost "ACME" because he was removed from it
    When he runs a command in "acme/support-agent"
    Then it fails with "you are no longer a member of ACME"
    And it says the login still works in the other organizations

  @integration @cli
  Scenario: A deactivated person's login is refused everywhere
    When his account is deactivated
    Then the next token refresh is refused
    And every key of the login is retired

  # ---------------------------------------------------------------------------
  # A narrowed login can't widen itself
  # ---------------------------------------------------------------------------

  @integration @cli @security
  Scenario: A token refresh never adds reach to a narrowed login
    Given his login reaches only "LangWatch"
    When the CLI refreshes its token
    Then no key for "ACME" is minted

  @integration @cli @security
  Scenario: A login reaches only organizations with governance
    Given "ACME" has governance turned off
    When he approves a login for all his organizations
    Then the login leaves "ACME" out
    And approving a login that picks "ACME" is refused as needing governance
    And the approval page says "ACME" is left out and does not offer it
    And a refresh after he joins an organization with governance off mints no key there

  @integration @cli
  Scenario: Losing the approving organization before the exchange keeps the others
    Given he approved a login for all his organizations from "LangWatch"
    And he is removed from "LangWatch" before the CLI exchanges the code
    When the CLI exchanges the code
    Then the login reaches the organizations he still belongs to
    And no key is minted in "LangWatch"

  @integration @cli
  Scenario: A suspended organization is left out of the login
    Given "ACME" is suspended
    When he runs "langwatch login" and approves without changing anything
    Then the exchange answers keys for "LangWatch" and "Sam Rivera Personal" only
    And a refresh of that login still succeeds

  @integration @cli @security
  Scenario: A refresh for another project can't widen a login narrowed to projects
    Given his login reaches only "acme/support-agent"
    When the CLI refreshes its token for "acme/checkout"
    Then the refresh is refused
    And a refresh for "acme/support-agent" still works

  @unit @cli @security
  Scenario: A key made through a narrowed login is no wider than the login
    Given his login reaches only "langwatch/langy"
    When he creates an organization-wide API key through the login
    Then it is refused as wider than the login

  @unit @cli @security
  Scenario: A login narrowed to projects can't act at organization level
    Given his login reaches only "langwatch/langy"
    When he asks for an organization-level permission in "LangWatch" through the login
    Then it is refused

  @unit @cli
  Scenario: The fix for a narrowed login is one command
    Given his login reaches only "LangWatch"
    When a command for "acme/support-agent" is refused
    Then the error says which login it was and what it reaches
    And it suggests "langwatch login"

  # ---------------------------------------------------------------------------
  # Credentials, revoke, session limits, audit
  # ---------------------------------------------------------------------------

  @unit @cli
  Scenario: A key in the environment answers before the login
    Given LANGWATCH_API_KEY in .env is a project key for "acme/support-agent"
    When he runs "langwatch traces search"
    Then it runs with that key
    And stderr says the key came from LANGWATCH_API_KEY, not the login

  @integration @cli
  Scenario: Logging out ends the login in every organization
    When he runs "langwatch logout"
    Then the login's keys in "LangWatch", "Sam Rivera Personal" and "ACME" are revoked

  @integration @cli @security
  Scenario: A logout that cannot retire every key keeps the session to try again
    Given his login's key in "ACME" cannot be retired right now
    When he logs out
    Then the logout is refused as unfinished
    And logging out again once "ACME" answers ends the login everywhere

  @integration @cli @security
  Scenario: A logout ends what an overlapping refresh added
    Given a refresh of his login is under way and adds a key in a new organization
    When he logs out
    Then the login's keys are revoked everywhere, the new one included
    And the tokens the refresh answered no longer work

  @unit @cli
  Scenario: Revoking from devices ends the login in every organization
    When he revokes the login "box" on the devices page
    Then its keys in "LangWatch", "Sam Rivera Personal" and "ACME" are revoked

  @integration @cli
  Scenario: The devices page shows what each login reaches
    When he opens the devices page
    Then the login "box" lists the organizations it reaches

  @integration @cli
  Scenario: An organization admin revokes only their part
    When an ACME admin revokes "CLI login: box" in ACME's API keys
    Then the next token refresh drops "ACME" with reason "revoked"
    And a refresh never mints a new key for "ACME" for that login
    And the keys for "LangWatch" keep working

  @unit @cli
  Scenario: The CLI says an organization admin removed the login's access
    Given the login lost "ACME" because an ACME admin revoked it
    When he runs a command in "acme/support-agent"
    Then it fails with "an ACME admin removed this login's access to ACME"

  @integration @cli
  Scenario: Each organization's session limit applies to its part
    Given "ACME" ends sessions after 30 days
    When 31 days pass with the CLI in use
    Then the next token refresh drops "ACME" with reason "expired" and a 30-day limit
    And the keys for "LangWatch" keep working

  @unit @cli
  Scenario: The CLI says how long an organization's session lasted
    Given the login lost "ACME" because its 30-day session limit ran out
    When he runs a command in "acme/support-agent"
    Then it fails with "ACME ended this login's session there after 30 days, its session limit"
    And it suggests "langwatch login"

  @integration @cli @audit
  Scenario: Approval is in each reached organization's audit log
    When he approves a login for all his organizations
    Then the audit log of each of the three organizations has the CLI login approval at once
    And when the CLI on device "box" exchanges the code, each has the login started with device "box"

  @unit @security
  Scenario: A refresh during a revoke from devices is revoked too
    Given the CLI refreshes its token while he revokes the login from the devices page
    When the revoke finishes
    Then the token that refresh minted is revoked as well

  @integration @security
  Scenario: An expired login is kept until every key is retired
    Given his login has expired and its key in "ACME" cannot be retired right now
    When the CLI refreshes its token
    Then it is told to try again and the login stays on file
    And the next refresh retires the key and ends the login

  @integration @security
  Scenario: A project session cannot be opened from a revoked part
    Given an admin of "LangWatch" revoked the login's key there
    When the CLI refreshes its token for a project in "LangWatch"
    Then the refresh is refused

  @integration @cli @security
  Scenario: A project session ends with the login's key in its organization
    Given a project session was opened from his login
    When an admin revokes the login's key in that project's organization
    Then the next refresh of the project session is refused
    And the login itself goes on in its other organizations

  @integration @cli
  Scenario: A refused project refresh leaves the login in place
    Given he is no longer a member of "LangWatch"
    When the CLI refreshes its token for a project in "LangWatch"
    Then the refresh is refused
    And the next plain refresh drops "LangWatch" and keeps the other organizations

  @integration @cli @security
  Scenario: An expired login ends in every organization whatever the refresh names
    Given his login has expired
    When the CLI refreshes its token for a project in "LangWatch"
    Then the refresh is refused
    And the login's key in every organization is revoked

  @integration @cli @security
  Scenario: A refresh that fails leaves no key it added
    Given he joined an organization since his last refresh
    When the next refresh fails before it answers
    Then the key it added there is revoked
    And refreshing again reaches that organization

  @integration @cli
  Scenario: A login that reaches nothing leaves the device's earlier login alone
    Given his device is logged in to "LangWatch"
    And he approved a new login on it for "ACME" only, and was then removed from "ACME"
    When the CLI exchanges the new code
    Then the exchange is refused
    And the key in "LangWatch" still works

  @unit @cli
  Scenario: The home organization's AI tool keys end with it
    Given the login's home organization changes from "LangWatch" to "ACME"
    When the CLI stores the refresh
    Then it drops the personal keys and tool policies it held for "LangWatch"

  @integration @security
  Scenario: A refresh that outlasts a revoke from devices undoes itself
    Given a refresh has minted a key for an organization he joined since
    And the login is revoked from the devices page before the refresh files its tokens
    When the refresh finishes
    Then it is refused
    And the key and tokens it minted are revoked

  @unit @security
  Scenario: A failed revoke from devices keeps the device listed to try again
    Given his login's key in "ACME" cannot be retired right now
    When he revokes the login from the devices page
    Then the revoke reports that it did not finish
    And the device stays listed so he can revoke it again

  @unit @audit
  Scenario: Revoking from devices is in each organization's audit log
    When he revokes the login "box" on the devices page
    Then the audit log of "LangWatch", "Sam Rivera Personal" and "ACME" each has the login revoked with device "box"

  @unit @authz
  Scenario: A refusal names the role the person holds now
    Given he is Member in "ACME"
    When his key asks for a permission his role does not hold in "ACME"
    Then the refusal carries his role "MEMBER"

  @unit @cli
  Scenario: whoami lists only his own personal workspace
    Given an admin of "LangWatch" whose organization holds other members' personal workspaces
    When his login lists the projects of "LangWatch"
    Then only his own personal workspace is among them

  @integration @cli
  Scenario: A login from before this change keeps working
    Given a login made before this change for "LangWatch" only
    When the CLI refreshes its token
    Then the answer carries no login organizations list
    And the one key keeps working

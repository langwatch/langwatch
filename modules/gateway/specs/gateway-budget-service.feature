Feature: Gateway budget decision service

  @unit
  Scenario: A projected request reaches a hard budget limit
    Given an applicable BLOCK budget with 0.50 USD spent and a 1.00 USD limit
    When the Gateway checks a projected cost of 0.50 USD
    Then it returns decision "hard_block"
    And it includes blockedBy and scopes with the existing wire fields

  @unit
  Scenario: Provider-filtered budgets only apply to their provider
    Given an applicable budget filtered to the OpenAI provider
    When the Gateway checks a request for another provider
    Then that budget is absent from the scopes response

  @unit
  Scenario: The process owns one budget decision service
    Given the API, CLI, and Gateway routes use the application instance
    When multiple requests perform budget checks
    Then they share the same Gateway service and repository instances

  @unit
  Scenario: A cache-rule mutation refreshes the Gateway configuration atomically
    Given an active cache rule for an organization
    When the rule is created, updated, or archived
    Then its row mutation, Gateway change event, and audit record use one persistence transaction

  @unit
  Scenario: A configuration bundle includes only eligible persistence records
    Given an organization has enabled and archived cache rules and a virtual key targets a trace project
    When the Gateway materialises its configuration bundle
    Then it includes only enabled non-archived cache rules and guardrail attachments present in that project catalogue

  @unit
  Scenario: A budget's spend and recent ledger read across its organisation's projects under the tenant guard
    Given a budget whose organisation has two projects writing to the ledger
    When its detail reads the recent ledger, the spend per target and the spend per bucket
    Then each read is one statement declaring both projects as its tenant set, which the tenant guard accepts

  @unit
  Scenario: A budget whose organisation has no projects reads no ledger
    Given a budget whose organisation has no projects
    When its detail reads the recent ledger and its spend
    Then each read answers empty without sending a statement

  @integration
  Scenario: A budget listing carries each row's scope reach
    Given a page of budgets, one of which no active key can reach
    When the budget list is answered
    Then each row carries scope_reach from the same per-row reach read the detail route uses

  @integration
  Scenario: A budget read on its own carries its scope reach
    Given a budget no active key can reach
    When the budget is read by id
    Then the answer carries scope_reach "unreachable", as its row in the budget list does

  @integration
  Scenario: A budget reset answers with the row it moved, carrying no reach read
    Given a budget whose period is reset
    When the reset answers with the row it moved
    Then the answer carries no scope_reach field

  @unit
  Scenario: A per-member overview refuses a caller outside the organization
    Given a caller who is not a member of the organization
    When they ask for the per-member budget overview
    Then the answer reports no gateway access
    And the organization's keys and budgets are never read

  @unit
  Scenario: A member's overview reads only their own organization's budgets
    Given a member of the organization
    When they ask for the budget overview
    Then the answer reports access and the budget read is scoped to that organization

  @integration
  Scenario: Personal-key usage on a budget's detail is visible only to its owner and to those allowed to see other members' personal keys
    Given a budget whose recent ledger holds a row spent through a shared key and one through a member's personal key
    When the key's owner, an organization admin, another member and a viewer each open the budget
    Then the owner and the admin see both rows
    And the other member and the viewer see only the shared key's row
    And a caller whose newest rows are all another member's still sees older shared rows, at most 20
    And so does a caller when more than the 200 newest rows the detail reads are all another member's
    And virtualKeys:viewOtherPersonal is asked only when the budget or one of its rows would be hidden without it

  @integration
  Scenario: Seeing other members' personal-key usage on a budget's detail counts only when granted at the organization
    Given a budget whose recent ledger holds a row spent through a shared key and one through a member's personal key
    When a member holding virtualKeys:viewOtherPersonal through a custom role at the organization opens the budget
    Then they see both rows
    When a member holding it through a custom role on one team only opens the budget
    Then they see only the shared key's row

  @unit @integration
  Scenario: A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys
    Given a budget scoped to one member, a budget scoped to that member's personal key, and a budget capping each end user of that personal key
    When the member, an organization admin, another member and a viewer each open, edit, reset or archive it
    Then the member and the admin reach it
    And the other member and the viewer are answered exactly as for a budget that does not exist
    And over the REST API, a key acting for the member or holding that permission at the organization reads it
    And any other key is answered exactly as for a budget that does not exist
    And a budget scoped to a shared key, or capping each end user of a shared key or of a project, opens for the viewer

  @integration
  Scenario: A budget list leaves out the personal budgets its reader could not open
    Given budgets scoped to the organization, to a shared key, to a member, to that member's personal key, and capping each end user of that personal key
    When the member, an organization admin and another member each list the organization's budgets
    Then the member and the admin see every budget
    And the other member sees only the organization's and the shared key's budgets
    And over the REST API, a key acting for the member or holding virtualKeys:viewOtherPersonal at the organization lists every budget
    And any other key lists only the shared budgets, and its pages still fill to their limit and walk past the left-out budgets
    And a page that reads five pages of only left-out budgets comes back short with a cursor after them, and the walk still reaches every shared budget
    And a project's budget list holds only organization, team and project budgets, none of them one person's

  @integration
  Scenario: A budget list's cursor names no budget its reader was not served
    Given more of a member's own budgets than five page reads of one hold, then a shared budget
    When a key acting for another member lists the organization's budgets one at a time over the REST API
    Then the first page comes back empty with a cursor that names none of the member's budgets, neither their ids nor when they were made
    And that cursor still pages on to the shared budget
    And a cursor altered after it was handed out, sealed under another key, or naming a budget in the clear is refused as an invalid cursor
    And a cursor sealed under the key that seals stored credentials is refused as an invalid cursor, as cursors have a dedicated key

  @integration
  Scenario: The gateway names the personal keys and budgets whose spend analytics leaves out for a reader
    Given a shared key, a key made for a project, a member's personal key, and an unmarked key whose creator's account is gone
    And budgets on the organization, on the member, and on each key, and one capping each end user of the member's personal key
    When another member asks which keys and budgets analytics leaves out of the gateway spend datasets for them
    Then they get the member's personal key, the key whose creator is gone, and the budgets on the member and on those two keys
    And the budget capping each end user of the member's personal key is among them
    And they are told they do not see other members, so every per-member GROUP bucket but their own is left out too
    And no shared key, project key or shared budget is among them
    And every creator's account is looked up in one call
    When the personal key's owner asks
    Then only the key whose creator is gone and the budget on it are left out, and other members' GROUP buckets
    When an organization admin, or a member holding virtualKeys:viewOtherPersonal at the organization or on one team, asks
    Then they are answered as any other member: everyone, an admin included, reads shared keys and only their own personal keys
    And virtualKeys:viewOtherPersonal is never asked
    When a project key, or an API key acting for no user, with or without that permission, asks
    Then every personal key and every budget on a member or a personal key is left out
    When a creator's account cannot be looked up
    Then the answer fails rather than leaving any key in
    And the keys and budgets are read only in the organization asked about, archived budgets and revoked keys included

  @unit @integration
  Scenario: The system reader sees every key and budget and is asked no permission
    Given a member's personal key, budgets on the member and on that key, and a budget capping each end user of that key
    When the system, a job no person runs, asks which keys, budgets and members analytics leaves out
    Then nothing is left out, no permission is asked and no creator's account is looked up
    And each of those budgets opens for it, with no permission asked

  @unit @integration
  Scenario: The spend event list leaves out another member's personal-key events
    Given a project's spend events through a shared key, a key made for the project, a member's personal key, and an unmarked key whose creator's account is gone
    When another member lists the project's spend events
    Then they get only the shared key's and the project key's events, and only those keys' names
    And holding virtualKeys:viewOtherPersonal on one team only counts for nothing
    When the personal key's owner lists them
    Then they also get their own key's events
    When an organization admin lists them
    Then they get every key's events
    When the project's organization cannot be found
    Then the list is refused rather than read without leaving any key out

  @integration
  Scenario: The virtual key list's month spend leaves out another member's personal key
    Given a member's personal key on a team, with spend and a budget of its own, and a shared key with spend, this month
    When another member who can see both keys reads the list's month spend
    Then they get the shared key's spend and no entry for the personal key, neither its spend nor its budget
    And the virtual keys table shows the personal key's spend as n/a, never as $0.00
    And the key's owner, and a holder of virtualKeys:viewOtherPersonal at the organization, get both keys' spend and the personal key's budget

  @integration
  Scenario: One key's usage answers another member's personal key exactly as a key that does not exist
    Given a member's personal key on a team that another member can see
    When that other member reads the key's usage
    Then they are answered virtual_key_not_found, as for a key that does not exist, and no usage is read
    And the key's owner, and a holder of virtualKeys:viewOtherPersonal at the organization, read its usage

  @integration
  Scenario: The usage summary leaves out other members' personal keys
    Given a member's personal key and a shared key on a team, both with spend this month
    When another member who can see both keys reads the organization's usage summary
    Then its totals and its per-key breakdown count only the shared key
    And the key's owner, and a holder of virtualKeys:viewOtherPersonal at the organization, get both keys counted

  @integration
  Scenario: A key's spend over REST answers another member's personal key exactly as a key that does not exist
    Given a member's personal key with spend this month
    When a key acting for another member, a project key, or an API key acting for no user reads that key's spend over the REST API
    Then each is answered virtual_key_not_found, as for a key that does not exist, and no spend is read
    And a key acting for the member, or holding virtualKeys:viewOtherPersonal at the organization, reads its spend
    And a project-bound access token reads no other member's personal key, whatever its person holds at the organization

  @integration
  Scenario: A draft key's applicable budgets leave out another member's own budgets
    Given a draft key for one member whose applicable budgets include the organization's, a team's, that member's own and a GROUP budget
    When a manager whose virtualKeys:viewOtherPersonal grant is on one team only asks for the draft's applicable budgets
    Then they get the organization's, the team's and the GROUP budget, and none of the member's own
    And the GROUP budget's spend, which is that member's own bucket, reads 0
    And the member the draft is for, and a holder of the permission at the organization, get every budget with its spend

  @integration
  Scenario: An existing key's applicable budgets leave out its owner's own budgets for anyone else
    Given a member's personal key whose applicable budgets include the organization's, the member's own, one on the key and a GROUP budget
    When another member who can see the key asks for its applicable budgets
    Then they get the organization's and the GROUP budget, and none of the member's own or the key's
    And the GROUP budget's spend reads 0
    And the key's owner, and a holder of virtualKeys:viewOtherPersonal at the organization, get every budget with its spend

  @integration
  Scenario: A key's applicable budgets that no one person owns are read with no permission asked
    Given a draft key whose applicable budgets are the organization's, a team's and a GROUP budget, none on a member or a personal key
    When the member the draft is for asks for its applicable budgets
    Then they get every budget, the GROUP budget with its spend
    When a manager asks for a draft with no member behind it
    Then they get the organization's and the team's budgets
    And virtualKeys:viewOtherPersonal is never asked, so a check that would fail changes nothing

  @integration
  Scenario: A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys
    Given a member, that member's personal key, and a shared key
    When the member, an organization admin and another member each create a budget scoped to the member or to the personal key, or capping each end user of the personal key
    Then the member and the admin create it
    And the other member is refused exactly as for a target that does not exist: the key as virtual_key_not_found, the member and the end-user cap's anchor key as gateway_scope_org_mismatch
    And over the REST API, a key acting for the member or holding that permission at the organization creates it, and any other key is refused the same way
    And a budget scoped to the shared key, or capping each of its end users, is created for anyone allowed to create budgets

  @unit
  Scenario: The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail
    Given a budget whose recent ledger holds a row from a key with no principal, never marked personal, whose creator's account is gone
    When a member opens the budget
    Then that row is not shown
    And an organization admin still sees it
    And when the account lookup fails, the read fails rather than counting the account as gone
    And a budget scoped to that key still opens for the member, who may also create one on it

  @unit
  Scenario: A key a machine created never counts as personal on a budget's detail
    Given a budget whose recent ledger holds a row from a key with no principal, created by a project credential whose creator id starts with "svc_"
    When a member opens the budget
    Then that row is shown
    And no account is looked up for its creator
    And a key a system actor created, whose creator id starts with "system:", is shown the same way
    And a key whose creator id only resembles a machine's still turns on its creator's account

  @unit
  Scenario: A key minted for a person stays personal after its principal is cleared
    Given a virtual key created with a principal user
    Then the same write marks it minted as personal
    And a key created without a principal is not marked
    And an update of a key never writes a principal or the mark

  @unit
  Scenario: Keys minted for a person before the mark existed are marked by a background step
    Given keys that carry a principal but no mark, and a key that carries no principal
    When the background step runs
    Then each key with a principal is marked, and progress is saved after each page
    And the key without a principal is left unmarked
    And a second run marks nothing
    And a dry run marks nothing and saves no progress
    And a resumed run counts on from the total its checkpoint saved
    And marking a key leaves its last edit time as it was

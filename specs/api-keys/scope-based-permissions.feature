Feature: API Key Scope and Fine-Grained Permissions
  As a LangWatch user
  I want to separately define WHERE an API key operates (scope) and WHAT it can do (permissions)
  So that I can create keys with the exact access level needed

  Supersedes in unified-api-keys.feature:
    - "Restricted permission mode limits key to selected projects"
    - "Read only mode sets all bindings to Viewer"
    - "Restricted mode respects user ceiling per project"
    - "Edit personal API key permissions"

  Background:
    Given I am signed in as a user in an organization
    And the organization has teams and projects

  # ── Drawer layout ───────────────────────────────────────────

  @integration @unimplemented
  Scenario: Create drawer fields appear in order: Name, Description, Scope, Permissions
    When I open the create API key drawer
    Then the fields appear in order: Name, Description, Scope, Permissions
    And Scope and Permissions are separate sections

  # ── Scope selector (ScopeChipPicker with quick-pick pills) ──

  @integration
  Scenario: Scope defaults to current project via quick-pick pill
    When I open the create API key drawer
    Then the "Project" pill, with the current project's name in a badge, is selected by default
    And the key will be scoped to the current project context

  @integration
  Scenario: Scope quick-picks show Organization, Team, Project, Multiple
    When I open the create API key drawer
    Then I see pill buttons: Organization, "Team" with the current team's name in a badge, "Project" with the current project's name in a badge, Multiple
    And each pill has an icon: building for organization, users for team, folder for project

  # The shared scope picker names the current team and project, so a reader in
  # an organization with many of each can tell what a key will be bound to
  # without opening Advanced (issue #9707). The name is the platform's green
  # badge, the one the key list uses for "Active".
  @integration @regression
  Scenario: The quick picks name the current team and project
    Given the current team is "Platform" and the current project is "Checkout"
    When the scope picker shows its quick picks
    Then the team pill reads "Team" followed by "Platform" in a green badge
    And the project pill reads "Project" followed by "Checkout" in a green badge
    And a screen reader names the pills "Team Platform" and "Project Checkout"

  @integration @regression
  Scenario: A long quick-pick name is truncated with the full label on hover
    Given the current project has a name too long for its pill
    When the scope picker shows its quick picks
    Then the name truncates inside its badge
    And hovering the badge shows the full name

  @integration @regression
  Scenario: A quick pick whose name is unknown keeps its plain label
    Given a current team and project are in context
    But neither is among the teams and projects the picker was given
    When the scope picker shows its quick picks
    Then the pills read "This team" and "This project", with no badge

  @integration @regression
  Scenario: The helper under the picker names the scope it binds to
    When the picked scope is the project "Checkout"
    Then the helper reads "Only Checkout can use this configuration." with "Checkout" in a badge
    When the picked scope is the team "Platform"
    Then the helper reads "Every project in Platform inherits this configuration." with "Platform" in a badge

  @integration @regression
  Scenario: The Advanced summary names the key's scope in a badge
    When I open the create API key drawer in the project "Web App"
    Then the closed Advanced section reads "Personal key with all permissions on Web App."
    And "Web App" is in a badge

  @integration @regression
  Scenario: The helper keeps its plain wording when the scope's name is unknown
    When the picked scope is a project the picker has no name for
    Then the helper reads "Only this project can use this configuration."

  @integration @unimplemented
  Scenario: Selecting Organization pill scopes key to the organization
    When I click the "Organization" pill
    Then the key is stored with scopeType ORGANIZATION and scopeId of the current org

  @integration @unimplemented
  Scenario: Selecting Multiple pill reveals multi-select dropdown
    When I click the "Multiple" pill
    Then a dropdown appears listing all accessible teams and projects
    And I can select multiple scopes for the key

  @integration @unimplemented
  Scenario: Scope selector reuses ScopeChipPicker from model providers
    When I open the scope selector
    Then it renders the same ScopeChipPicker component as the model provider form
    And quick-pick pills match the model provider scope section exactly

  # ── Permission modes ───────────────────────────────────────

  @integration @unimplemented
  Scenario: Permission section shows "All" and "Restricted" toggle with counter
    When I open the create API key drawer
    Then the Permissions section shows an "All" and "Restricted" segment toggle
    And "All" is selected by default
    And when "Restricted" is selected a counter shows "0 selected permissions"

  @integration @unimplemented
  Scenario: "All" mode grants full permissions at the selected scope
    When "All" permission mode is selected
    Then no fine-grained permission list is shown
    And the key gets full access within the selected scope

  @integration @unimplemented
  Scenario: "Restricted" mode shows resource list with None/Read/Write selectors
    When I select "Restricted" in the permissions toggle
    Then I see a bordered list of all permission categories
    And each row shows the resource name on the left and a None/Read/Write menu on the right
    And all resources default to "None"

  # ── Fine-grained permission categories ─────────────────────

  @unit
  Scenario: Permission categories include all platform resources
    Given the permission registry
    When I list the available categories
    Then the categories include:
      | category               | access levels |
      | Traces                 | read, write   |
      | Cost                   | read          |
      | Scenarios              | read, write   |
      | Annotations            | read, write   |
      | Analytics              | read, write   |
      | Evaluations            | read, write   |
      | Langy                  | read, write   |
      | Datasets               | read, write   |
      | Triggers               | read, write   |
      | Workflows              | read, write   |
      | Experiments            | read, write   |
      | Prompts                | read, write   |
      | Playground             | read, write   |
      | Secrets                | read, write   |
      | Audit Log              | read          |
      | Team                   | read, write   |
      | Project                | read, write   |
      | Organization           | read, write   |
      | Gateway                | read, write   |
      | LangWatch models       | write         |
      | Governance             | read, write   |
      | Feature Flags          | write         |

  @unit
  Scenario: Project write carries creation and deletion, because manage implies them
    Given a category "Project" with "write" selected
    When I compute the backend permissions
    Then the result includes "project:create" and "project:delete"
    And a check for "project:create" is answered by "project:manage", so a
      category that offered project settings alone would describe a
      separation the request path does not make

  @unit
  Scenario: Every registry permission belongs to a category
    Given the permission registry
    When I list the permissions every category names
    Then every registry permission appears in exactly one category
    And the only permissions left out are the platform tier ("ops:view",
      "ops:manage"), which can never ride on an API key

  @unit
  Scenario: "read" access maps to view permission
    Given a category "Traces" with "read" selected
    When I compute the backend permissions
    Then the result includes "traces:view"

  @unit
  Scenario: "write" access includes all mutating permissions for that resource
    Given the permission registry
    When I compute "write" permissions for each category
    Then the exact backend permissions are:
      | category               | permissions                                                              |
      | Traces                 | traces:view, traces:create, traces:update, traces:share                  |
      | Cost                   | cost:view                                                                |
      | Scenarios              | scenarios:view, scenarios:create, scenarios:update, scenarios:delete, scenarios:manage |
      | Audit Log              | auditLog:view                                                            |
      | Team                   | team:view, team:manage                                                   |
      | Project                | project:view, project:create, project:update, project:delete, project:manage |

  @unit
  Scenario: Older stored keys keep reading as write via the manage hierarchy
    Given a stored key whose permissions are "datasets:view" and
      "datasets:manage", written before the expanded write lists
    When the drawer maps those permissions back to category selections
    Then the Datasets category reads as "write"

  @unit
  Scenario: Selecting no categories produces an empty permission set
    Given all categories set to "none"
    When I compute the backend permissions
    Then the result is an empty array

  @unit
  Scenario: selectionsFromPermissions round-trips with computePermissionsFromSelections
    Given a set of category selections with mixed read and write levels
    When I compute permissions and then reverse the mapping
    Then the round-tripped selections match the original

  # ── Ceiling enforcement (disabled permissions) ──────────────

  @integration @unimplemented
  Scenario: Permissions user does not hold appear disabled with lock icon
    Given my role is Member on the current project
    When I select "Restricted" in the permissions toggle
    Then resources I have access to show enabled None/Read/Write menus
    And resources beyond my role show a lock icon and disabled menu
    And hovering the lock shows a tooltip explaining the restriction

  @integration @unimplemented
  Scenario: Viewer sees only None and Read options in menus
    Given my role is Viewer on the current project
    When I select "Restricted" in the permissions toggle
    Then each resource menu offers only "None" and "Read"
    And "Write" is not available in any menu

  @integration @unimplemented
  Scenario: Admin sees None, Read, and Write options for all resources
    Given my role is Admin on the current project
    When I select "Restricted" in the permissions toggle
    Then each resource menu offers "None", "Read", and "Write"

  @unit
  Scenario: "All" mode is bounded by user ceiling
    Given my role is Member on the current project
    When I select "All" permission mode and create the key
    Then the key gets MEMBER-level access, not ADMIN
    And the key cannot perform admin-only operations

  @unit
  Scenario: An API key's ceiling cannot be dropped by its caller
    Given a personal API key has project access
    When its stored owner loses that access
    Then the key loses that access on its next permission check
    And the owner is read from storage by the key's id, never supplied by the caller

  @integration @unimplemented
  Scenario: Changing scope recalculates ceiling and resets out-of-bounds selections
    Given my role is Admin on "Project Alpha" and Viewer on "Team Beta"
    When I select "Restricted" and set Traces to "Write" on Project Alpha
    And I change the scope to "Team Beta"
    Then Traces resets to "None" because Write exceeds my Viewer ceiling on Team Beta

  @integration @unimplemented
  Scenario: A service key is offered every permission its creator's organization role holds
    Given I am an organization admin
    When I create a service key with "Restricted" permissions
    Then each resource menu offers the levels my organization role holds, and no more

  # ── Create flow ─────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Creating key with default settings produces project-scoped full-access key
    When I open the create drawer
    And I fill in only the name
    And I click "Create secret key"
    Then the key is created with scope "This Project" and permission mode "All"
    And a single ADMIN role binding is created at the current project

  @integration @unimplemented
  Scenario: Creating key with restricted permissions stores a CustomRole
    When I select "Restricted" and set Traces to "Read" and Annotations to "Write"
    And I click "Create secret key"
    Then the key is created with a CustomRole containing ["annotations:manage", "annotations:view", "traces:view"]
    And the role binding uses role CUSTOM with that CustomRole

  @integration @unimplemented
  Scenario: At least one permission must be selected for restricted keys
    When I select "Restricted" but leave all resources at "None"
    And I click "Create secret key"
    Then the Create button is disabled
    And no key is created

  # ── Edit flow ───────────────────────────────────────────────

  @integration
  Scenario: Edit drawer pre-populates scope from existing binding
    Given I have an API key scoped to a team
    When I open the edit drawer
    Then the "Team" pill, with the team's name in a badge, is selected in the scope picker

  @integration @unimplemented
  Scenario: Edit drawer pre-populates fine-grained permissions from CustomRole
    Given I have a restricted API key with permissions ["traces:view", "datasets:view", "datasets:manage"]
    When I open the edit drawer
    Then "Restricted" is selected
    And Traces shows "Read" in its menu
    And Datasets shows "Write" in its menu
    And other resources show "None"

  @integration @unimplemented
  Scenario: Changing scope on edit updates the role binding
    Given I have an API key scoped to "This Project"
    When I open the edit drawer and change scope to "This Team"
    And I click Save
    Then the role binding scope changes from PROJECT to TEAM

  @integration @unimplemented
  Scenario: Changing from All to Restricted on edit starts with all permissions at max level
    Given I have an API key with "All" permissions
    When I open the edit drawer and switch to "Restricted"
    Then all resource menus start at their maximum allowed level (Write or Read)
    And I can downgrade individual resources to None

  # ── Table display ───────────────────────────────────────────

  @integration @unimplemented
  Scenario: Table shows scope badge and permission summary
    Given I have API keys with different scopes and permissions
    When I view the API keys table
    Then each key shows a scope badge (Organization/Team/Project with colored chip)
    And the permissions column shows "All" or a count of granted categories

  @unit
  Scenario: permissionsSummary formats "All" for full-access keys
    Given a key with permissionMode "all"
    When I compute the permissions summary
    Then the result is "All"

  @unit
  Scenario: permissionsSummary counts granted categories for restricted keys
    Given a key with 3 of the registry's permission categories granted
    When I compute the permissions summary
    Then the result reads "3 of N permissions", where N is the number of
      categories the registry offers

  @unit
  Scenario: scopeLabel formats project scope correctly
    Given a role binding with scopeType PROJECT and scopeId matching "My Project"
    When I compute the scope label
    Then the result is "Project: My Project"

  @unit
  Scenario: scopeLabel formats organization scope correctly
    Given a role binding with scopeType ORGANIZATION
    When I compute the scope label
    Then the result is "Organization"

  # ── Backward compatibility ──────────────────────────────────

  @integration @unimplemented
  Scenario: Existing keys with ADMIN bindings display as "All" permissions
    Given an API key was created with the old UI having ADMIN role bindings
    When I view the API keys table
    Then the permissions column shows "All"

  @integration @unimplemented
  Scenario: Existing keys with VIEWER bindings display as restricted read-only
    Given an API key has VIEWER role bindings from the old UI
    When I open the edit drawer
    Then it shows "Restricted" with all resources set to "Read"

  @integration @unimplemented
  Scenario: Existing keys with MEMBER bindings display as restricted with member-level permissions
    Given an API key has MEMBER role bindings from the old UI
    When I open the edit drawer
    Then it shows "Restricted" with member-level resources at their appropriate levels
    And admin-only resources show "None"

  @integration @unimplemented
  Scenario: Existing readonly keys display as restricted with read permissions
    Given an API key was created with the old "readonly" permission mode
    When I open the edit drawer
    Then it shows "Restricted" with all resources set to "Read"

  @integration @unimplemented
  Scenario: Existing multi-scope keys display all scopes in picker
    Given an API key has role bindings at multiple scopes from the old UI
    When I open the edit drawer
    Then the scope picker shows all existing scope bindings

  # ── Backend validation ──────────────────────────────────────

  @unit
  Scenario: A key cannot regain access from legacy membership
    Given a key still holds a grant but its owner has no live grant
    And old membership rows may still contain a role
    When the key is used
    Then the request is refused
    And neither old role rows nor migration status decide access

  @unit
  Scenario: Service rejects permissions above creator ceiling
    Given a Member user tries to create a key with "secrets:manage"
    When the create request is processed
    Then the service returns a permission denied error
    And no key is created

  @unit
  Scenario: Service validates scope belongs to organization
    Given a user tries to create a key scoped to a project in another organization
    When the create request is processed
    Then the service returns a scope violation error

  @unit
  Scenario: Service stores CustomRole permissions as sorted array
    Given a user creates a restricted key with permissions in arbitrary order
    When the key is persisted
    Then the CustomRole permissions array is sorted alphabetically

  # ── CustomRole creation (restricted flow) ──────────────────

  @unit
  Scenario: Creating a restricted key creates a CustomRole and links it to bindings
    When I create a restricted key with permissions ["traces:view", "annotations:manage"]
    Then the router creates a CustomRole with those permissions
    And each CUSTOM role binding receives that CustomRole's id

  @unit
  Scenario: Updating a key from All to Restricted upserts a CustomRole
    Given an API key with "All" permissions
    When I switch it to "Restricted" with specific permissions and save
    Then the router upserts a CustomRole for this key
    And the bindings are recreated with the CustomRole id

  @unit
  Scenario: Editing a key without changing its scopes keeps them
    Given an API key already bound to a project
    When I save an edit that resubmits the same scope unchanged
    Then the key keeps that binding
    And the key still works afterwards

  @unit
  Scenario: Restricted key with camelCase permissions saves without error
    When I create a restricted key with permissions including "auditLog:view"
    Then the CustomRole is created successfully
    And the permission schema accepts the camelCase resource name

  @unit
  Scenario: All computed permission strings pass the CustomRole schema
    Given every permission category at its maximum access level
    When I compute the backend permissions for each category
    Then every permission string matches the CustomRole schema regex

  # ── Cost visibility on the REST read doors ──────────────────

  # A key's grants decide what its reads may see, and cost is one of them. The
  # governed-SQL door and the trace doors both used to answer "yes" to
  # cost:view for every key alike, on the reasoning that project keys predate
  # RBAC — true of a legacy project key, and false of every key minted since.

  @unit
  Scenario: A key without the cost grant reads the query surface with costs redacted
    Given a key that may run governed queries but does not carry "cost:view"
    When the query surface resolves what that key may see
    Then costs are hidden from it

  @unit
  Scenario: A key carrying the cost grant reads the query surface with costs
    Given a key that carries "cost:view" for its project
    When the query surface resolves what that key may see
    Then costs are visible to it

  @unit
  Scenario: A key without the cost grant reads traces with costs redacted
    Given a key that may view traces but does not carry "cost:view"
    When the trace read resolves what that key may see
    Then costs are hidden from it

  @integration
  Scenario: The LangWatch models permission reads as Can call
    Given the signed-in person holds the models call grant
    When they open the LangWatch models row of the permission list
    Then it offers "Can call" and "None", and never "Write"
    And picking "Can call" selects the models call grant, with no new permission level
    And the key details name the same level "Can call", not "Read and write"

  @integration
  Scenario: The LangWatch models row sits beside Gateway
    Given the permission list
    When it lists the categories
    Then LangWatch models comes directly after Gateway, not last

  @unit
  Scenario: A legacy project key still reads costs without a grant lookup
    Given a legacy project key, which predates fine-grained permissions
    When either read door resolves what that key may see
    Then costs are visible to it
    And no per-key permission is looked up

  # A misconfigured client retries its refused request many times a second.
  # Each retry is the same customer fault, so the API door logs one warning
  # per key per window, like trace ingestion does.
  @unit
  Scenario: Repeated ceiling refusals for one key log one warning per window
    Given an API key whose permissions do not include the route's permission
    When it is refused three times inside one sampling window
    Then one warning is logged and no error
    And the next refusal after the window carries the two refusals held back

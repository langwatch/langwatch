Feature: Unified Audit Log
  As an admin or compliance reviewer
  I want a single, project-and-org-scoped audit log surfacing every governance event
  So that I can investigate any change — gateway-driven or platform-driven — without hopping between pages

  Background:
    Gateway resources (Virtual Keys, Budgets, Provider Bindings, Cache Rules) and
    platform resources (project settings, evaluator runs, role bindings, …) all
    write to a single `AuditLog` table and surface in `/settings/audit-log`.
    There is no separate `GatewayAuditLog` table.

    Each row carries:
      * `userId`            — actor user (nullable for system actions)
      * `organizationId`    — for org-scoped queries / RBAC fence
      * `projectId`         — for project-scoped queries (nullable for org-level events)
      * `action`            — dotted-lowercase string code, e.g. "gateway.virtual_key.created" (gateway shape) or "project.invitation.sent" / "organization.member.add" (platform shape). Gateway codes share the `gateway.` prefix so a single `LIKE 'gateway.%'` clause filters the full gateway surface.
      * `targetKind`        — string, e.g. "virtual_key" / "budget" / "cache_rule" / "provider_binding" / null
      * `targetId`          — string, the affected resource id (nullable)
      * `before` / `after`  — JSON snapshots for governance diffs (nullable for non-governance events)
      * `args`              — legacy free-form JSON kept for non-governance call sites
      * `metadata`          — legacy free-form JSON kept for non-governance call sites
      * `createdAt`         — write-time timestamp

  # ──────────────────────────────────────────────────────────────────────────
  # Gateway-side write path — all 4 gateway services route to AuditLog
  # ──────────────────────────────────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Virtual Key creation writes a unified AuditLog row
    Given organization "acme" exists with project "demo"
    And user "alice" has "virtualKeys:create" permission on project "demo"
    When alice creates a Virtual Key named "prod-key" via the platform UI
    Then exactly one AuditLog row is written
    And the row has:
      | field          | value                          |
      | action         | gateway.virtual_key.created    |
      | targetKind     | virtual_key                    |
      | userId         | <alice id>                     |
      | organizationId | <acme org id>                  |
      | projectId      | <demo project id>              |
      | before         | null                           |
    And the `after` JSON includes the VK display prefix, scope, status
    And no row is written to `GatewayAuditLog` (table no longer exists)

  @integration @unimplemented
  Scenario: Virtual Key update captures before/after diff
    Given Virtual Key "prod-key" with status "active" and rate-limit "100/m"
    When alice changes the rate-limit to "500/m"
    Then a single AuditLog row is written with action "gateway.virtual_key.updated"
    And `before.rateLimit` equals "100/m"
    And `after.rateLimit` equals "500/m"

  @integration @unimplemented
  Scenario: Budget mutation writes targetKind=budget
    Given budget "demo-month" of $500/MONTH on project "demo"
    When alice updates the limit to $1000
    Then an AuditLog row is written with action "gateway.budget.updated" and targetKind "budget"
    And `before.limitUsd` is "500" and `after.limitUsd` is "1000"

  @integration @unimplemented
  Scenario: Provider binding mutation writes targetKind=provider_binding
    When alice attaches an OpenAI provider binding to Virtual Key "prod-key"
    Then an AuditLog row is written with action "gateway.provider_binding.created" and targetKind "provider_binding"

  # The cacheRule.service unit test mocks auditLog.create but does
  # not assert action="gateway.cache_rule.created" on the call args
  # (unlike the provider-binding test). Cheap to add but currently
  # unbound — leaving @unimplemented.
  @integration @unimplemented
  Scenario: Cache rule mutation writes targetKind=cache_rule
    When alice creates a cache rule "long-context-anthropic" matching anthropic models
    Then an AuditLog row is written with action "gateway.cache_rule.created" and targetKind "cache_rule"

  # ──────────────────────────────────────────────────────────────────────────
  # Write path — the process that records
  # ──────────────────────────────────────────────────────────────────────────
  #
  # The interactive API process holds one audit trail and every door records
  # through it. A deployment that composed none writes nothing at all, which is
  # indistinguishable from a deployment where nobody did anything.

  @unit
  Scenario: A recorded mutation lands on the audit trail with the scopes it named
    Given the API process opened its database
    When a completed mutation is recorded
    Then one row carries the actor, the action and the arguments
    And the organization and project the row is filed under are taken from those
      arguments, so a per-tenant reader finds the row at all

  @unit
  Scenario: A process that installed no audit trail says so instead of failing the call it was recording
    Given the API process installed no audit-log module
    When a mutation is answered
    Then the caller gets the answer
    And a warning names the audit-log trail and the action that went unrecorded

  # ──────────────────────────────────────────────────────────────────────────
  # Read path — /settings/audit-log shows merged stream
  # ──────────────────────────────────────────────────────────────────────────
  #
  # The page is `@langwatch/organization-browser`'s `audit-log.screen.tsx`, and
  # since the settings S7 move it has a render suite: the scenarios below
  # without `@unimplemented` are bound there. The ones that keep the tag need a
  # seeded multi-row history the screen suite does not build.

  @integration
  Scenario: Settings audit page lists gateway and platform events together
    Given organization "acme" has these audit rows in order:
      | created_at  | action                       | targetKind   | source   |
      | 09:00       | project.invitation.sent      | null         | platform |
      | 09:30       | gateway.virtual_key.created  | virtual_key  | gateway  |
      | 10:00       | gateway.budget.updated       | budget       | gateway  |
    When alice visits `/settings/audit-log`
    Then the feed lists all 3 entries newest first
    And each gateway entry carries a small AI Gateway mark, and a platform entry carries none
    And each entry reads as one sentence naming its target and project, with the recorded action beside it

  @integration @unimplemented
  Scenario: Filter by target kind narrows to gateway events only
    Given a mixed audit history of platform + gateway rows
    When alice selects "Target = virtual_key" in the filter
    Then only rows with targetKind = "virtual_key" are returned
    And no platform rows appear (platform rows have null targetKind)

  @integration
  Scenario: Deep-link from VK detail page lands pre-filtered
    Given Virtual Key "prod-key" has 4 audit entries (created/updated/rotated/revoked)
    When alice opens the VK detail page and clicks "Audit history"
    Then she navigates to `/settings/audit-log?targetKind=virtual_key&targetId=<vk_id>`
    And the page shows only the 4 entries for that VK
    And a clearable chip "target = vk_…" appears at the top
    And clicking × on the chip clears the filter and shows the full history

  @integration @unimplemented
  Scenario: Deep-link from Budget detail page lands pre-filtered
    Given budget "demo-month" has 2 audit entries (created/updated)
    When alice opens the budget detail page and clicks "Audit history"
    Then she navigates to `/settings/audit-log?targetKind=budget&targetId=<budget_id>`
    And the page shows only those 2 entries

  # VK detail page revoked-state rendering — covered by the source
  # but not by a JSDOM render test yet.
  @integration @unimplemented
  Scenario: Audit history button stays reachable for revoked VKs
    Given Virtual Key "prod-key" has status "revoked"
    When alice opens the VK detail page
    Then Edit / Rotate / Revoke buttons are hidden
    But the "Audit history" button is still visible and links to `/settings/audit-log?targetKind=virtual_key&targetId=<vk_id>`

  @integration
  Scenario: A deep-linked reader is offered the way back to the resource
    Given alice opened `/settings/audit-log?targetKind=virtual_key&targetId=<vk_id>`
    Then a link back to that virtual key appears above the heading
    But a target kind with no detail route of its own offers no link at all,
      because a link that 404s reads as the resource having been deleted

  @integration
  Scenario: A row written by a system actor says so rather than naming nobody
    Given a row whose userId is null, written by a background job
    Then the entry names "System" as its actor rather than nobody or a lookup failure
    And a row whose userId names a user that no longer resolves reads "User not found"

  @unit
  Scenario: Each kind of actor reads distinctly
    Given rows written by a member, a background job, an unidentified caller and a user since deleted
    Then each reads with its own icon and name: the member's avatar and name with the email on hover,
      "System", "Unidentified caller" and "User not found"
    # API key, SCIM, SSO and Langy need a stored credential kind, which waits on a ruling.

  @integration
  Scenario: An impersonated entry names the operator as well as the person
    Given a row whose actorUserId (or metadata.impersonatorId) names an operator other than its user
    Then the entry reads "<operator> as <user>", marked as an impersonation

  @integration
  Scenario: LangWatch staff access reads as LangWatch Support with its approver and reason
    Given a row recorded as "staffAccess.write" acting as "LangWatch Support" with a reason, approved by an operator
    Then the entry reads "LangWatch Support" as its actor with "Approved by <email>"
    And its detail shows the approver and the reason

  @unit
  Scenario: A revoked or expired staff access row names its approver, not whoever ended it
    Given a "staffAccess.revoked" row Olivia approved and Pedro revoked, and a "staffAccess.expired" row with no actor
    Then each reads "Approved by" Olivia from the row's metadata
    And the revoked row shows "Revoked by" Pedro

  @unit
  Scenario: An exported report keeps the LangWatch staff identity
    Given a row LangWatch staff wrote
    Then the exported row carries the staff principal, the approver, the revoker and the reason

  @integration
  Scenario: An operator's impersonation reads in the customer's audit log
    Given a row recorded as "admin/impersonate" in the customer's organization, written by an operator with a reason
    Then the entry names the operator, marked as a LangWatch operator, and reads "Started impersonating a member"
    And its detail shows the reason

  @unit
  Scenario: An audit row reads as a sentence, with the recorded action kept beside it
    Given a row recorded as "authz.grants.attach"
    Then the entry reads "attached grant" after its actor, with the recorded action small and muted beside it

  @unit
  Scenario: A braid's entries read as braid changes
    Given rows recorded as "authz.grants.attach" and "authz.grants.revoke" whose target is a braid
    Then they read "Created braid" and "Removed braid"
    And the same actions on any other target keep their grant wording

  @unit
  Scenario: A braid's target chip names its projects, never its grant id
    Given the audit log opened from a braid with the label "payments-agent → checkout-web"
    Then the target chip reads "Braid: payments-agent → checkout-web"
    And a braid link without a label reads "Braid" alone

  @unit
  Scenario: A braid's entry row names its owner project, never its grant id
    Given a row whose target is a braid, recorded on the project that owns it
    Then the line under its phrase reads "Braid owned by <project>", with no rolebinding id
    And a braid row with no project reads "Braid" alone
    And any other target keeps its id on that line

  @unit
  Scenario: An entry row names its target by the name the row recorded
    Given a row whose metadata records its target's name
    Then the line under its phrase reads that name, not the target id

  @integration
  Scenario: The feed reads by day
    Then entries sit under "Today", "Yesterday" or their date ("Oct 8"), newest first

  @integration
  Scenario: Every entry says where it came from
    Then every entry's meta line shows its time, its address and the browser and system its user agent
      names ("Chrome on macOS"), lined up in columns down the page

  @integration
  Scenario: A change reads inline as its fields, old to new
    Given a row carrying before and after states
    Then the entry lists the first changed fields as "field: old → new" and counts the rest
    And "View diff" opens the whole before and after side by side, with the raw entry a copy away

  @integration
  Scenario: A failed attempt reads as a failure
    Given a row carrying an error
    Then the entry is marked failed and carries the error on its own red line

  @unit
  Scenario: A burst of identical events by one actor reads as one row
    Given three consecutive rows with the same actor, action, target, project and outcome
    Then they read as one entry marked "×3", which opens onto each repeat's time and address
    And a failed attempt is never folded into a successful one

  @integration
  Scenario: An empty audit history says so
    Given the organization has no audit rows in the selected window
    Then the page says no audit logs were found, rather than showing a headerless table

  @integration
  Scenario: A deployment below the plan is told what the audit trail would show
    Given the organization is not on an Enterprise plan
    When alice opens `/settings/audit-log`
    Then she is told what organisation-wide audit logs cover and how to obtain them
    And no table is rendered at all

  # The trail shows every member's actions, so reading it is an administrator's by
  # default. The menu entry, the page and the read all ask the one grant, "auditLog:view".

  @integration
  Scenario: A reader without the organization-wide grant is told who can see the audit log
    Given grace is a team Admin, so her project grant offers her the audit log entry and page
    And she holds no "auditLog:view" for the whole organization
    When she opens `/settings/audit-log` and the read is refused
    Then the page keeps its "Audit log" header
    And says "Only organization admins can see the audit log" in one sentence
    And shows neither an error nor an empty table

  @unit
  Scenario: Only a reader holding the audit-log grant may open the audit trail
    Given bob holds "organization:manage" and not "auditLog:view"
    When he opens `/settings/audit-log`
    Then he is refused, and told the page needs "auditLog:view"
    And the refusal is framed in the settings chrome he navigated into
    And a reader holding "auditLog:view" opens the page

  @unit
  Scenario: The built-in Viewer and Member roles do not read the audit trail
    Given carol is a Viewer and dave is a Member of the organization's team
    When either reads the organization's audit trail, with or without a project filter
    Then the read is refused

  @unit
  Scenario: An administrator reads the audit trail by default
    Given erin is an organization administrator
    When she reads the organization's audit trail, with or without a project filter
    Then the read is allowed
    And a team Admin also holds "auditLog:view" on that team's projects

  @unit
  Scenario: A custom role can grant the audit trail
    Given frank holds an organization-wide custom role that lists "auditLog:view"
    When he reads the organization's audit trail
    Then the read is allowed
    And a custom role that does not list it is refused

  # ──────────────────────────────────────────────────────────────────────────
  # Filtering and paging — all of it in the address, because a compliance
  # reviewer's workflow is sending somebody else the view they are looking at
  # ──────────────────────────────────────────────────────────────────────────

  @unit
  Scenario: The audit table opens on the last thirty days
    Given the address carries no window
    Then the table reads the last thirty days
    And an unrecognised `?period=` falls back to the same window rather than
      asking for one nobody defined

  @integration
  Scenario: The audit table opens on the whole organization
    Given alice is working in one of her organization's projects
    And the address carries no project filter
    When she opens the audit log
    Then the table reads every project and the organization-level rows
    And a LangWatch staff access row, which belongs to no project, is among them
    And a project filter in the address still narrows the table to that project

  @unit
  Scenario: A picked range is carried in the address
    When alice picks a range from the date control
    Then the address names it and returns the table to its first page
    And any absolute start/end pair already in the address is dropped, because
      the reading prefers the pair and the picker would look like it did nothing

  @unit
  Scenario: The range control names the window it is applying
    Given the window matches one of the offered ranges
    Then the control names that range rather than two dates

  @unit
  Scenario: The audit table pages by offsets carried in the address
    Given the address carries no paging
    Then the table shows the first page of twenty-five
    And a hand-edited negative offset lands on the first page rather than failing

  @unit
  Scenario: Changing a filter returns the table to its first page
    When alice changes any filter, or the page size
    Then the offset returns to zero, because page four of the old filter is not
      page four of the new one

  @integration
  Scenario: The user search resolves a typed name or address to one actor
    Given alice types part of a member's name or email address
    Then the read is filtered by that member's user id, not by the typed string
    And a search matching nobody applies no user filter rather than filtering to nobody

  # ──────────────────────────────────────────────────────────────────────────
  # Export — a report taken over anything wider than the view on screen is a
  # disclosure dressed up as a convenience
  # ──────────────────────────────────────────────────────────────────────────

  @integration
  Scenario: An export is taken over exactly the filters on screen
    Given alice is looking at a view pre-filtered by a deep-link
    When she exports it
    Then the export asks for the same filters the table is reading with

  @integration
  Scenario: An export asks how much history to take, keeping every other filter
    When alice exports
    Then she chooses the current view, the last 24 hours, 7, 30 or 90 days, all time
      or a custom range of days
    And the user, action, project and target filters on screen still apply, and the
      dialog names them
    And "All time" reads from the first row ever recorded

  @unit
  Scenario: An export walks the whole filtered history, not just the first batch
    Given the filtered history is longer than one batch
    When alice exports it
    Then every batch after the first is asked for
    And a history of exactly one batch asks for no second, empty one

  @integration
  Scenario: An exported report carries the same columns the table shows
    Then the report carries Source, Target and the before/after diffs alongside
      the actor, the action and the project
    And the file is named for the day it was taken

  @unit
  Scenario: An exported report names a system-written row without inventing an actor
    Given a row with no user
    Then the actor columns are empty rather than filled with a placeholder
    And a row whose project could not be resolved falls back to the project id

  @unit
  Scenario: An exported report caps its JSON columns and says when it did
    Given a diff longer than the per-cell cap
    Then the cell is clipped and carries an explicit truncation marker
    And a clipped cell is therefore distinguishable from an empty one

  @integration
  Scenario: An exported report reaches the reader as a named file
    When the report is ready
    Then the browser saves it under the name the page chose
    And the object URL it was built from is released afterwards, never before

  @integration
  Scenario: An export that fails tells the reader rather than the console
    Given the export request fails
    Then alice is told the audit log could not be exported
    And no file is handed over

  # ──────────────────────────────────────────────────────────────────────────
  # Sunset of /[project]/gateway/audit
  # ──────────────────────────────────────────────────────────────────────────
  #
  # The two scenarios below describe navigation/routing assertions
  # (404 for the old route + nav menu absence). The route is gone
  # from the codebase and the menu entry is removed, but no
  # automated nav/routing test exists for either today.

  @integration @unimplemented
  Scenario: Old /[project]/gateway/audit route no longer exists
    When alice navigates to `/<project-slug>/gateway/audit`
    Then she sees the platform's 404 page (route is unregistered)

  @integration @unimplemented
  Scenario: AI Gateway sub-nav has no "Audit log" entry
    When alice expands the AI Gateway menu group
    Then the entries are: Virtual Keys, Providers, Budgets, Cache rules, Usage
    And there is no "Audit log" entry under the gateway menu

  @integration @unimplemented
  Scenario: Settings → Audit log surfaces all gateway events
    Given the gateway code has been migrated to write `AuditLog` directly
    When alice visits `/settings/audit-log` after creating, updating, and revoking VKs
    Then all VK events appear with Source badge = "gateway"
    And the Source filter chip can isolate gateway-only or platform-only views

  # ──────────────────────────────────────────────────────────────────────────
  # Schema migration
  # ──────────────────────────────────────────────────────────────────────────

  @migration
  Scenario: Migration drops GatewayAuditLog cleanly
    Given the previous schema had `GatewayAuditLog` and `GatewayAuditAction` enum
    When the migration runs against a database with rows in `GatewayAuditLog`
    Then `GatewayAuditLog` table no longer exists
    And `GatewayAuditAction` enum no longer exists in postgres
    And rchaves greenlit "no records to preserve, no beta users yet"

  @migration
  Scenario: AuditLog gains target + diff columns
    When the migration runs
    Then `AuditLog` has new columns: `targetKind String?`, `targetId String?`, `before Jsonb?`, `after Jsonb?`
    And `userId` is changed to `String?` (nullable) so system actions can write rows without a user
    And new index `(organizationId, createdAt)` exists for org-scoped tail queries
    And new index `(targetKind, targetId)` exists for resource-history queries

  # ──────────────────────────────────────────────────────────────────────────
  # Multitenancy & RBAC
  # ──────────────────────────────────────────────────────────────────────────
  #
  # The two cross-org / cross-project boundary scenarios below
  # would need a multi-org seed inside the `auditLog.consolidation`
  # integration test (or a dedicated multitenancy test). The
  # underlying enforcement is in `getAuditLogs()` (org fence + project
  # filter) and lives behind the existing RBAC tests
  # (`rbac.auditLog.test.ts`, `rbac-integration.test.ts`), but the
  # specific "no leakage" assertion is unbound today.

  # A member of two organizations is routine here — every user has a personal
  # organization — so "any project row written by a member of this org" was a
  # cross-organization read. The organization's own projects are the fence.

  @unit
  Scenario: Project rows are fenced to the organization's own projects
    Given a member of organization "acme" also belongs to organization "bravo"
    When an "acme" administrator reads the audit trail
    Then project-level rows are matched against the projects "acme" owns
    And a row belonging to a "bravo" project is never matched

  @unit
  Scenario: A project filter naming another organization's project returns nothing
    Given an "acme" administrator filters the audit trail by a project id
    When that project belongs to organization "bravo"
    Then no audit rows are returned at all
    And the audit table is never read for that filter

  # Switching organization keeps the reader on the settings page they were
  # reading, so the screen never unmounts and the filter it holds outlives the
  # organization it was picked in.

  @unit
  Scenario: A project filter is forgotten when the organization changes under it
    Given an "acme" administrator has filtered the audit trail by an "acme" project
    When they switch to organization "bravo" while still reading the audit trail
    Then the project filter no longer applies
    And the trail is read for the whole of "bravo"
    And switching back to "acme" does not revive the project they had picked

  @integration
  Scenario: The audit page re-reads the whole trail after an organization switch
    Given the audit page is open with one organization's project filter applied
    When the reader switches organization without leaving the page
    Then the audit read asks for no project
    And the export takes the whole organization rather than the old project

  @unit
  Scenario: A project-filtered read holds only that project's events
    Given an "acme" administrator filters the audit trail by one of "acme"'s projects
    When the audit trail is read
    Then only rows recorded against that project are returned
    And a look over several personal projects counts as recorded against each of them
    And organization-wide events, such as membership, billing and sign-on changes, are not

  @integration @unimplemented
  Scenario: Audit log respects org/project boundaries
    Given alice is in organization "acme" only
    When she queries `/settings/audit-log` while another org "bravo" has audit rows
    Then she only sees rows where organizationId = "acme"
    And no "bravo" rows leak into the response

  @integration @unimplemented
  Scenario: Project-scoped audit rows respect project access
    Given alice has access to project "demo" but not "secret-project" within the same org
    When she queries `/settings/audit-log` filtered by project
    Then she sees only "demo" rows (gateway and platform)
    And no rows from "secret-project" appear

  # --- The trail is not a place anybody can write to at will ----------------
  #
  # A refused call by a signed-in caller is recorded, which is the right
  # instinct and also a write anybody holding a session can repeat. A
  # validation error is free to provoke on purpose, so the record has a budget.

  @unit
  Scenario: One caller cannot fill the audit trail with refusals
    Given somebody signed in who keeps provoking the same refusal
    When they have done it far more times than a person would
    Then the first of those refusals are recorded
    And the rest are refused exactly as before without adding to the trail
    And the flood is still visible to whoever reads the logs

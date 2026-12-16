Feature: Persona-aware home resolver
  When a user authenticates and lands on `/`, the resolver picks the right
  default home for their persona from {`/coding-agents`, `/[project]`,
  `/governance`, `/waiting-for-access`}. This is the apache2-floor demo wedge plus the
  must-not-break-existing-LLMOps-customers invariant from rchaves's
  directive 2026-04-29.

  The resolver is a pure function over four signals:
    1. `setupState.hasGovernanceIngest` — does this org have governance ingest?
    2. `setupState.hasPersonalVirtualKey` — does this user have a personal VK?
    3. `setupState.hasApplicationTraces` — does this org have application-origin spans?
    4. `user.hasOrganizationManagePermission` + `plan.isEnterprise` — combined gate
       for governance-admin landing (prevents accidental routing of LLMOps
       admins onto /governance).

  Plus an override: `User.lastHomePath` (when explicitly set by user pinning).
  One override outranks it and every signal: a Billing-only member (ADR-205) lands on the plan
  page, `/settings/subscription` on Cloud or `/settings/license` self-hosted. Its scenario is
  "The home page sends someone who only pays to the plan page" in
  specs/licensing/billing-only-invite.feature.

  Spec scope: the resolver function contract and its 4 personas. Implementation
  in `enterprise/modules/governance/contract/src/persona-home.ts`. UI plumbing
  in `pages/index.tsx` via the existing client-side hook + redirect pattern
  (the Vite SPA architecture rarely uses `getServerSideProps`; the tRPC
  procedure `api.governance.resolveHome` runs the resolver server-side).

  Pairs with:
    - Phase 1B.5 in PR-3524 (Personal-Key Journey)
    - .monitor-logs/lane-b-jane-storyboard-ui-delta.md §2

  # ---------------------------------------------------------------------------
  # Persona 1 — Personal-only (just CLI users)
  # ---------------------------------------------------------------------------

  # `/coding-agents` is the home of the paid Developer seat (ADR-171, about 5 USD a month) and
  # of nobody else: a full or Lite member is never landed there, whatever their keys.

  @unit
  Scenario: Personal-only user → /coding-agents
    Given user "jane@acme.com" holds the Developer seat
    And the user has a personal VirtualKey
    And the user belongs to no projects (no ProjectMember rows)
    And the org has no governance ingest (no IngestionSource)
    When the resolver runs for the user
    Then the resolver returns "/coding-agents"
    And the destination matches Persona 1 (personal-only)

  # ---------------------------------------------------------------------------
  # Persona 2 — Mixed (personal + project)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: User has personal VK + project membership → /coding-agents with WorkspaceSwitcher flip available
    Given user "alex@acme.com" holds the Developer seat
    And the user has a personal VirtualKey
    And the user is a member of project "alex-team-prod" (has ProjectMember row)
    And the org has no governance ingest
    When the resolver runs for the user
    Then the resolver returns "/coding-agents"
    And the destination matches Persona 2 (mixed) — defaults to /coding-agents, WorkspaceSwitcher provides the project flip

  @unit
  Scenario: A member without the Developer seat lands on their project, not /coding-agents
    Given user "alex@acme.com" holds a full seat, not the Developer seat
    And the user has a personal VirtualKey
    And the user is a member of project "alex-team-prod"
    When the resolver runs for the user
    Then the resolver returns "/alex-team-prod"
    And NOT "/coding-agents"

  # ---------------------------------------------------------------------------
  # No project reach yet: the waiting page
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A member with no project reach lands on the waiting page
    Given user "lena@acme.com" is a Lite Member, or a full member, on no team and bound to no project
    And no organization-scoped role the user holds grants project:view
    And the user holds no Developer seat and cannot manage the organization
    When the resolver runs for the user
    Then the resolver returns "/waiting-for-access"
    And NOT "/coding-agents"
    And the destination outranks the organization's intent, a pinned home and the remembered product

  # Only an organization-scoped custom role holding project:view opens every project without a
  # team or project binding; the built-in organization roles a directory arrival gets do not.
  @unit
  Scenario: A member who opens projects through an organization-wide grant lands on a project
    Given user "omar@acme.com" holds an organization-scoped role with project:view
    And the user is on no team and bound to no project
    And the organization has the project "platform"
    When the resolver runs for the user
    Then the resolver returns "/platform"
    And NOT "/waiting-for-access"

  @unit
  Scenario: An administrator with no project is never sent to the waiting page
    Given user "ada@acme.com" can manage the organization
    And the organization has no project yet
    When the resolver runs for the user
    Then the resolver does not return "/waiting-for-access"

  @unit
  Scenario: The waiting page is decided from the member's own seat and team access
    Given the home resolver gathers the signals for a member
    When the member holds no Developer seat, cannot manage the organization and reaches no project
    Then the resolver is handed the waiting page
    And a Developer seat is read from the member's organization role
    But an unreadable membership offers no waiting page

  @unit
  Scenario: A project lookup that fails never sends a member to the waiting page
    Given user "omar@acme.com" is on no team and bound to no project
    And checking whether the user's organization-wide grant opens every project fails, or listing the organization's projects fails
    When the resolver runs for the user
    Then the resolver does not return "/waiting-for-access"
    And the user lands on the home they would have had with no project

  # ---------------------------------------------------------------------------
  # Persona 3 — Project-only LLMOps (the existing customer majority — DO NOT BREAK)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Existing LLMOps customer with no governance + no personal-VK → /[project]
    Given user "ben@acme.com" has NO personal VirtualKey
    And the user is a member of project "ben-team-prod"
    And the org has application traces (hasApplicationTraces=true)
    And the org has no governance ingest (hasGovernanceIngest=false)
    When the resolver runs for the user
    Then the resolver returns "/<projectSlug>"
    And the destination matches Persona 3 (project-only LLMOps)
    And the resolver chose the user's first ProjectMember.project as the projectSlug

  @unit
  Scenario: Org admin with no governance state stays on project (does not jump to /governance)
    Given user "carol@acme.com" has the "organization:manage" permission
    And the user is on the Enterprise plan
    But the org has NO governance ingest (hasGovernanceIngest=false)
    And the user has no personal VirtualKey
    And the user is a member of project "carol-team-prod"
    When the resolver runs for the user
    Then the resolver returns "/<projectSlug>"
    And NOT "/governance"
    And the resolver explicitly avoids accidental governance-admin routing
      when the org has no governance state

  # ---------------------------------------------------------------------------
  # Persona 4 — Super-admin governance
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Org admin on Enterprise plan with governance ingest active → /governance
    Given user "carol@acme.com" has the "organization:manage" permission
    And the user is on the Enterprise plan
    And the org has governance ingest (hasGovernanceIngest=true)
    When the resolver runs for the user
    Then the resolver returns "/governance"
    And the destination matches Persona 4 (super-admin governance)

  # ---------------------------------------------------------------------------
  # Governance-UI gate — /coding-agents and /governance are flag-gated and 404 without it
  # ---------------------------------------------------------------------------
  # The /coding-agents and /governance surfaces are gated behind
  # release_ui_ai_governance_enabled. A user whose org does not have the flag
  # (for example a customer an admin is impersonating, or anyone signing in to
  # a non-governance org) must never be auto-routed there — they land on the
  # project home, the pre-governance LLMOps experience. An explicit user pin is
  # the exception: it could only have been set while the surface was reachable.

  @unit
  Scenario: Personal-VK user in a non-governance org → project home, not /coding-agents
    Given user "jane@acme.com" has a personal VirtualKey
    And the user is a member of project "jane-team-prod"
    But the org does not have the governance UI enabled
    When the resolver runs for the user
    Then the resolver returns "/<projectSlug>"
    And NOT "/coding-agents"

  @unit
  Scenario: Would-be governance admin in a non-governance org → project home, not /governance
    Given user "carol@acme.com" has the "organization:manage" permission
    And the user is on the Enterprise plan
    And the org has governance ingest
    But the org does not have the governance UI enabled
    And the user is a member of project "carol-team-prod"
    When the resolver runs for the user
    Then the resolver returns "/<projectSlug>"
    And NOT "/governance"

  @unit
  Scenario: Non-governance org member with no projects → onboarding, not the gated /coding-agents
    Given user "dave@acme.com" can manage the organization
    And the user belongs to no projects (no ProjectMember rows)
    But the org does not have the governance UI enabled
    When the resolver runs for the user
    Then the resolver returns "/onboarding/welcome"
    And NOT "/coding-agents"
    And the user lands on a recoverable bootstrap page rather than a 404

  # ---------------------------------------------------------------------------
  # User override
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A user-pinned lastHomePath wins over persona detection
    Given user "alex@acme.com" matches Persona 2 (mixed)
    And the user has explicitly pinned `User.lastHomePath = "/<projectSlug>"`
    When the resolver runs for the user
    Then the resolver returns "/<projectSlug>"
    And the persona-2 default is overridden by the user pin
    And the user can re-pin via /coding-agents/configure

  # ---------------------------------------------------------------------------
  # Fail-safe behaviour
  # ---------------------------------------------------------------------------

  @unit
  Scenario: setupState query failure → resolver falls back to default project home
    Given the api.governance.setupState query throws on resolve
    And the user is a member of at least one project
    When the resolver runs for the user
    Then the resolver returns "/<firstProjectSlug>"
    And the resolver does NOT crash
    And the LLMOps majority experience is preserved on transient backend errors

  @unit
  Scenario: User has no project membership AND setupState fails → resolver falls back to /coding-agents
    Given the api.governance.setupState query throws on resolve
    And the user holds the Developer seat
    And the user belongs to no projects
    When the resolver runs for the user
    Then the resolver returns "/coding-agents"
    And the resolver does NOT crash
    And the user lands on a usable surface even with no signals

  # ---------------------------------------------------------------------------
  # Integration with `pages/index.tsx`
  # ---------------------------------------------------------------------------

  # Gap: landing.screen.integration.test.tsx proves the replace to the resolver destination, not the LoadingScreen or the absence of any other home.
  @unimplemented
  Scenario: Authenticated user hits / → client-side query + redirect to resolver destination
    Given a user is authenticated
    And `api.governance.resolveHome` returns a destination path
    When the user navigates to "/"
    Then the existing LoadingScreen renders (same UX as today)
    And the client calls `api.governance.resolveHome`
    And the client `router.replace`s to the resolver destination
    And no other home is rendered before the redirect

  # Gap: no test covers the signed-out root address.
  @unimplemented
  Scenario: Unauthenticated user hits / → existing /signin redirect, resolver does not run
    Given a user is not authenticated
    When the user navigates to "/"
    Then the existing signin redirect chain runs
    And the resolver does not execute

  @unit
  Scenario: The resolution carries the same project slug it routed with
    Given the resolver is called with a caller-supplied firstProjectSlug
    When it resolves a destination for any persona
    Then the result echoes back the same firstProjectSlug the caller supplied

  # Client-side "/" landing is covered by specs/navigation/navigation-v2-landing.feature.
  # The device's per-organization product memory decides ahead of the server
  # resolver, and an explicit picker pin still wins over both.

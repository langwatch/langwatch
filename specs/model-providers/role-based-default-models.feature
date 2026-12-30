Feature: Role-based default models with per-scope overrides
  As a user setting up LangWatch
  I want one set of three Default Models at the top (Default, Fast, Embeddings) and a single flat list of overrides where each override targets one or more scopes (org, team, project) at once
  So that the page reads like the RBAC settings — current defaults at the top, a flat policy list below — and I never face a "one field per scope per role" wall

  # The data, resolver, and ModelNotConfiguredError shape live with B3.1
  # (specs/model-providers/model-resolver-and-registry.feature). This file
  # describes the settings UI in
  # `modules/model-provider/browser/src/ui/sections/default-models-section.tsx` and the
  # tRPC payload that drives it.
  #
  # Mental model:
  #   - Main view = the three effective default models for the project,
  #     read-only display with a click-to-edit affordance and the "from
  #     organization / from team / built-in fallback" hint.
  #   - Overrides list = a flat array of assignments (RBAC-style). Each
  #     assignment is { role, featureKey?, model, scopes: [...] } where
  #     `scopes` mixes ORGANIZATION / TEAM / PROJECT entries freely. A
  #     single assignment can apply to Team A + Team B + Project X with
  #     the same model.
  #   - "+ Add override" opens a drawer where the user picks the
  #     scope(s) via the same ScopeChipPicker we ship in the model-
  #     provider drawer, then picks Default / Fast / Embeddings models
  #     and optionally drills into per-feature overrides.

  Background:
    Given I am logged in
    And I have access to an organization with at least one team and project
    And I have at least one enabled model provider on the organization

  # ============================================================================
  # Main view: configs table + scope filter + empty state
  # ============================================================================

  @integration
  Scenario: System chip renders for env-var-fed providers
    # An OpenAI / Anthropic / Gemini row that's enabled purely via .env
    # on the host arrives at the UI with no DB id and no scope rows.
    # The Scope column reads "System" in that case — matching the
    # "from System" labelling the default-model resolver uses for the
    # same conceptual tier. In-progress drawer/picker states with an
    # empty selection still render nothing (no false "System").
    Given a model provider with no DB row and no attached scopes
    When I view the model-providers settings table
    Then the row's Scope column renders a "System" chip with a server icon
    And the same component in an in-progress drawer renders nothing for an empty selection

  @integration
  Scenario: The Default Models page shows the list of override rules
    Given the caller can see at least one ModelDefaultConfig
    When I open the model providers settings page
    Then below the providers list I see a "Default Models" section
    And the section renders a table with one row per ModelDefaultConfig the caller can see
    And the table header reads "Scopes / Default / Fast / Embeddings" plus a per-row Edit affordance
    And above the table I see a scope filter ("All you can see" / "Team [team name]" / "Project [project name]" / "More Scopes ▸", names in a badge)
    # The "three effective lines at the top" of the pre-redesign UI is
    # gone; the table itself tells the cascade story. A specific-scope
    # filter pick swaps to the resolved-cascade view (one row per role
    # with the final inherited model rendered).

  @integration
  Scenario: A freshly onboarded org shows its three seeded org-scope rules
    Given a fresh organization that enabled OpenAI on onboarding
    When I open the Default Models section as an org admin
    Then I see one row whose scope chip is "Organization · <org name>"
    And the row's Default / Fast / Embeddings cells render the seeded models with provider icons (e.g. openai/gpt-5.5)
    And no other rows are present
    # Onboarding seeds ONE org-scope config with the three role keys
    # populated (per rchaves's directive — defaults land at org scope).

  @integration @unimplemented
  Scenario: Embeddings has no per-feature expand because it has a single consumer
    # In the flat-rules-list UX there is no per-role expand chevron;
    # the Embeddings role's effective value renders as a normal row.
    # Kept here for parity with the pre-redesign spec language.
    Given the Embeddings role is consumed only by "analytics.topic_clustering_embeddings"
    When I view the Embeddings line
    Then no expand chevron is shown on the Embeddings line

  # ============================================================================
  # Multi-scope rules and cascade rendering
  # ============================================================================

  @integration @unimplemented
  Scenario: A multi-scope config renders ONE row with all its scope chips
    Given the organization has a config { "DEFAULT": "openai/gpt-5.5" } attached to [Organization]
    And a config { "DEFAULT": "anthropic/claude-sonnet-4-6" } attached to [Team Platform, Project web-app]
    When I open the Default Models section
    Then I see two rows in the table
    And the first row shows one chip "Organization · Acme" with "openai/gpt-5.5" in the Default cell
    And the second row shows two chips "Team Platform" and "Project web-app" with "anthropic/claude-sonnet-4-6" in the Default cell
    # One ModelDefaultConfig row in storage with two scope attachments —
    # rendered as one logical row with both chips on the same line.

  @integration
  Scenario: Adding an override opens a drawer with a scope chip picker and per-role model selectors
    When I click "+ Add override"
    Then a drawer opens
    And the drawer shows a ScopeChipPicker so I can pick one or more scopes (organization, teams, projects)
    And the drawer shows a Default / Fast / Embeddings model selector
    And the drawer optionally drills into per-feature overrides

  @integration
  Scenario: Editing an assignment row opens the drawer pre-filled with that rule
    Given an existing per-feature override targets "traces.ai_search" at project scope
    When I click the row's Edit button
    Then the drawer opens with the feature pre-selected and the Delete CTA enabled

  # ============================================================================
  # Inherit direction + save integrity in the drawer (customer report,
  # 2026-08-13: org-scope drawer offered "Inherit (from project)", saving
  # it 500'd, and each save stacked another org row)
  # ============================================================================

  @integration
  Scenario: The inherit entry names the wider scope the value comes from
    Given the organization has a config with DEFAULT set
    When I open the drawer for a new config scoped to a project
    Then the Default selector's first entry reads "Inherit (from organization)" with the org's model underneath
    And picking it leaves the DEFAULT key out of the saved JSON
    # Inheritance flows from wide to narrow, never the reverse. The
    # drawer's inherit entry is built ONLY from the server's cascade
    # answer for the picked scopes, never from the current project's own
    # resolved values, which is what produced "Inherit (from project)"
    # on an org-scoped config.

  @integration
  Scenario: At organization scope the inherit entry reads "Not configured"
    When I open the drawer for a new config scoped to the organization
    Then the Default selector's first entry reads "Not configured" with no model attached
    And no entry claims a value flows down from a narrower scope
    # There is nothing above the organization to inherit from. The entry
    # still exists so an org-scope edit can clear a pinned key back to
    # absent; it just never claims a value flows down from somewhere.

  @integration
  Scenario: Save is disabled while a new config carries no model at all
    When I open the drawer for a new config and pick a scope
    And every role and feature key is left on its inherit entry
    Then the save button is disabled
    # An all-inherit new config is a no-op; saving it used to reach the
    # backend and surface a raw 500. The backend still refuses it with a
    # handled validation error as the API-caller backstop.

  @integration
  Scenario: Saving an edit targets the config row that was opened
    Given the drawer was opened to edit an existing config
    When I save before the config list query has settled
    Then the save is disabled until the target config is loaded
    And the mutation carries that config's id, never a create
    And it carries the values the target row was loaded with
    # Deriving the id from an unsettled query made a slow fetch silently
    # turn an edit into a create, one more duplicate row.

  @integration
  Scenario: Retargeting the open drawer to another row saves that row's values
    Given the drawer is open on one config
    When the row behind it points the drawer at a different config
    Then the drawer reloads the new row's values
    And saving writes the new row's values, never the first row's
    # The drawer is not modal and it is rendered without a key, so the
    # pencil behind it swaps the target on the same mount. Hydrating
    # only once would carry the first row's models onto the second.

  @integration
  Scenario: Editing every key to Inherit tells the user the config was removed
    Given the drawer was opened to edit an existing config
    When I set every key to its inherit entry and save
    Then the toast says the config was removed
    # The backend deletes an all-inherit config (see
    # model-default-config-cascade.feature); toasting "Config updated"
    # while the row disappears reads as data loss.

  @integration
  Scenario: A cache refresh that fails after the write still reads as saved
    Given the drawer saved a config
    When the follow-up cache refresh fails
    Then the toast still says the config was saved
    And no error is shown for a write that landed
    # Saving also refreshes the default-model caches and re-points Langy's
    # model pill. That refresh runs after the write; a failure there is a
    # stale open panel, never a failed save.

  @integration
  Scenario: Adding a config for a scope that already has one says what it keeps and what it replaces
    Given the organization already has a config
    When I open the drawer for a new config and pick the organization scope
    Then a note under the scope picker says the roles picked here replace the organization's current config
    And it says each role left on Inherit keeps that config's model
    But when another picked scope has no config, or a saved config is being edited, it says roles left on Inherit come from the wider scopes

  @unit
  Scenario: Config cells resolve inherited values only from the row's own scope chain
    Given a config attached to project "web-app" in team "Platform"
    And a config attached to team "Research" carrying FAST
    When the web-app row's FAST cell resolves its display value
    Then the Research team's config is not consulted
    # The cell's cascade walk must match the server resolver's chain:
    # project → its own team → its own organization. Matching any team's
    # config displayed values the runtime would never serve.

  @integration
  Scenario: Deleting a config via the row menu removes the row
    Given an existing override row in the Default Models table
    When I open the row's 3-dot menu and pick Delete
    Then the delete mutation fires for that config id
    And the row is removed from the table after the query invalidates

  @integration @unimplemented
  Scenario: Saving a multi-scope override creates one ModelDefault row per scope but renders as one assignment
    Given I open the override drawer
    When I pick scopes Team Platform + Project web-app
    And I set Default to "anthropic/claude-sonnet-4-6"
    And I save the drawer
    Then two ModelDefault rows are created (one TEAM, one PROJECT) sharing the same model
    And the overrides list shows ONE row with two chips and the model "anthropic/claude-sonnet-4-6"

  @integration @unimplemented
  Scenario: Removing a chip from an assignment row deletes only that ModelDefault row
    Given an assignment "openai/gpt-5.5" with chips [Team Platform, Team Research, Project web-app]
    When I remove the "Team Research" chip from the row
    Then the ModelDefault row at (scope=TEAM, scopeId=research-team-id) is deleted
    And the other two scopes keep their assignment
    And the resolver for projects in the Research team no longer sees "openai/gpt-5.5" via that override

  @integration @unimplemented
  Scenario: Editing the model on an assignment row bulk-updates every ModelDefault in that group
    Given an assignment "openai/gpt-5.5" with chips [Team Platform, Project web-app]
    When I change the model on the row to "anthropic/claude-sonnet-4-6"
    Then both ModelDefault rows update their model to "anthropic/claude-sonnet-4-6"
    And the overrides list still shows ONE row with both chips

  @integration @unimplemented
  Scenario: A project-scope override beats the org default for that project only
    Given the organization line has Default "openai/gpt-5.5"
    When I add an override with scope=Project web-app and Default="anthropic/claude-sonnet-4-6"
    Then project "web-app" resolves "anthropic/claude-sonnet-4-6" as Default
    And every other project in the org still resolves "openai/gpt-5.5"

  @integration @unimplemented
  Scenario: A team-scope override sits between org and project
    Given the organization line has Default "openai/gpt-5.5"
    And team "Platform" has an override with Default "openai/gpt-4o"
    And project "web-app" has no override
    Then project "web-app" resolves "openai/gpt-4o" with hint "from team Platform"

  @integration @unimplemented
  Scenario: Deleting an override row removes every scope's ModelDefault for that group
    Given an override "anthropic/claude-sonnet-4-6" with chips [Team Platform, Project web-app]
    When I delete the override row
    Then both ModelDefault rows are removed
    And the resolver falls back to the next scope up

  # ============================================================================
  # Per-feature overrides
  # ============================================================================

  @integration @unimplemented
  Scenario: Overriding a single feature does not touch the role default
    Given the Fast role resolves to "openai/gpt-5.4-mini" via the organization
    When I add an override targeting feature "traces.ai_search" with model "anthropic/claude-sonnet-4-6"
    Then the new override row shows "AI search" as its feature label
    And the Fast role line itself still reads "openai/gpt-5.4-mini"
    And every other Fast feature still resolves "openai/gpt-5.4-mini"

  @integration @unimplemented
  Scenario: Clearing a feature override restores the role-default inheritance
    Given "traces.ai_search" has a feature override "anthropic/claude-sonnet-4-6"
    When I clear the override row
    Then "traces.ai_search" resolves the Fast role default again

  # ============================================================================
  # RBAC: only scopes you can manage show up in the chip picker
  # ============================================================================

  @integration @unimplemented
  Scenario: The drawer's chip picker only offers scopes the caller can manage
    Given I have "team:manage" on Team Platform only
    And I have "project:update" on Project web-app only
    When I open the override drawer
    Then the chip picker offers Team Platform and Project web-app
    And it does NOT offer Team Research (no team:manage)
    And it does NOT offer the organization scope (no organization:manage)

  # ============================================================================
  # Onboarding seed
  # ============================================================================

  @integration @unimplemented
  Scenario: Enabling a provider on onboarding seeds the roles it can fulfill
    Given the organization has just enabled OpenAI on onboarding
    Then the Default role is seeded with the OpenAI flagship model
    And the Fast role is seeded with the OpenAI mini model
    And the Embeddings role is seeded with the OpenAI embeddings model
    And the Default Models section reflects the seeded values without further user action

  @integration
  Scenario: The user's onboarding pick wins over the additive seed
    Given the additive seed wrote "openai/gpt-5.5" for the Default role at organization scope
    When the same submit carries a user-picked Default model "openai/gpt-4o"
    Then the ModelDefault row for (Default, organization) is upserted to "openai/gpt-4o"
    And the registry-flagship value the seed wrote no longer appears in the rules list

  @integration
  Scenario: Toggling "Set as default" off does not write any ModelDefault row
    Given the provider create submit carries useAsDefaultProvider=false
    Then no setRoleAssignmentForScope call fires
    And the seed remains the only writer of org-scope rows during this submit

  @integration @unimplemented
  Scenario: Onboarding a provider that does not offer embeddings only seeds the roles it can fulfill
    Given the organization has just enabled Anthropic on onboarding and has no other provider
    Then the Default role is seeded with the Anthropic sonnet flagship
    And the Fast role is seeded with the Anthropic haiku mini
    And the Embeddings role line is shown unconfigured with an inline link to enable an embeddings-capable provider
    And resolving an embeddings feature for this organization throws ModelNotConfiguredError until another provider is added

  # ============================================================================
  # Disabling the provider that backs a configured role
  # ============================================================================

  @integration @unimplemented
  Scenario: Deleting the provider that backed a configured role leaves the role visibly broken
    Given the organization's Fast role was set to "openai/gpt-5.4-mini"
    And OpenAI is the only provider that offers "openai/gpt-5.4-mini"
    When I delete the OpenAI provider row
    Then the Fast role line shows an inline warning that the configured model is no longer available
    And the line carries a "Pick a model" CTA pointing at the role selector
    And any feature consuming Fast throws ModelNotConfigured until the role is reconfigured

  # ────────────────────────────────────────────────────────────────────────────
  # Read visibility parity across membership systems
  # ────────────────────────────────────────────────────────────────────────────

  @integration
  Scenario: Default Models list is visible to members whose access comes from role bindings
    Given user "konrad" has a RoleBinding: Member on the team owning project "web-app"
    And "konrad" has no TeamUser membership rows at all
    And a PROJECT-scoped default models config exists for "web-app"
    When "konrad" opens the Model Providers settings page for "web-app"
    Then the Default Models table lists the "web-app" config row
    And the view matches what a legacy TeamUser member of the same team sees

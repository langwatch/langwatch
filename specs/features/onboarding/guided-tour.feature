# The coach-mark tour Langy runs over the real product right after the guided
# sign-up lands, and again on request from the "Guided tour" card in the panel.
#
# The tour is deterministic app UI, not agent output: a collaborator cursor
# tagged "Langy", a spotlight around the current target, and a caption card
# with the step text. Each step reads for `(2800 + words * 330) * 3` ms and
# then advances on its own. Targets are `data-tour` attributes on the real
# navigation and pages; steps that need the page to do something (fold a
# sidebar group, open the virtual key drawer, type its name, submit) go through
# actions the page registers, never through fake modals. The gateway tour
# mints a real virtual key.
#
# State that outlives the page lives on the organization
# (specs/features/onboarding/guided-onboarding-variant.feature); the tour's
# own position is a client store. When the tour ends the spotlight hands the
# screen to the Langy panel and the host queues the kickoff message exactly
# once.
Feature: Guided onboarding tour
  As a user who just picked what to set up
  I want Langy to show me around the parts of the product that matter for my path
  So that I know where things are before Langy starts the real setup in its panel

  Background:
    Given the organization is in the guided onboarding variant
    And the guided state records a current path

  # ============================================================================
  # Step tables, verbatim
  # ============================================================================

  @unit
  Scenario: the LLM Ops tour has four steps over the navigation
    Then the llmops tour targets, in order, "sidebar", "nav-group-build", "product-switcher" and "project-switcher"
    And the product switcher is the icon rail or the product pill in the top bar, whichever the navigation mode shows
    And their texts are:
      | This is the menu: everything you need to fully control your agent lives here.                                     |
      | Here are your prompts, connected agents, evaluators, datasets and all the assets you need to improve your agent. |
      | This is where you switch to different areas of the product, like Gateway, Coding Agent Tracking and Governance.  |
      | And this is how you change between projects, for different teams.                                                |
    And the first three are placed to the right of their target and the last one below it

  @unit
  Scenario: the gateway tour has five steps that mint a key named production-app
    Then the gateway tour targets, in order, "nav-virtual-keys", "gw-new-key", "vk-name", "vk-create" and "vk-secret"
    And their texts are:
      | Here you can see your virtual keys: scoped credentials with budgets and model allowlists. |
      | Let's create your first one right now.                                                    |
      | I'll name it for you.                                                                     |
      | And create it.                                                                            |
      | That's it! I will leave you to save it somewhere safe.                                    |
    And the name typed for the user is "production-app"

  # Governance needs no Langy-driven setup: the tour is the demo. It walks the
  # section's pages with their sample data on and ends on the menu of what can
  # be connected, which is the last thing it shows.
  @unit
  Scenario: the governance tour walks Costs, Agents, People and Inventory and ends on the Add source menu
    Then the governance tour targets, in order, "gov-cost-over-time", "gov-cost-by-department", "gov-agents", "gov-people", "gov-inventory" and "gov-add-source"
    And their texts are:
      | Costs: what your organization spends on AI over time, from vendor billing and the gateway. |
      | And where it goes: by department, by model and by agent.                                   |
      | Agents: every agent your teams run, who owns it and what it costs.                         |
      | People: who uses which tools, by department, from your identity provider.                  |
      | Inventory: the tools, the environments they run in and the sources behind them.            |
      | It all starts here: connect an identity provider, a billing export or a tool's admin API.  |
    And the first step navigates to the costs page, the third to the agents page, the fourth to the people page and the fifth to the inventory page, each before its cursor moves

  # The section's own switch: the "Viewing sample data" banner and the Hide
  # sample data button, one choice for the whole section kept in the tab's
  # session storage. The tour drives that switch and nothing else, so the
  # pages look exactly as they do when a reader presses See sample data.
  @unit
  Scenario: the governance tour shows sample data on every page it visits and turns it off when it ends
    Given the governance tour starts
    Then the sample panels are turned on before each page step navigates, through the action the host lends the tour
    And the action writes the governance section's own sample choice
    When the tour ends on its last step
    Then the sample panels are turned off
    And a host that unmounts while the tour runs turns them off too
    And closing the tab drops the choice with the tab's session storage

  @unit
  Scenario: skipping the governance tour turns sample data off
    Given the governance tour is on a page with its sample data on
    When the user clicks Skip
    Then the sample panels are turned off

  @unit @integration
  Scenario: the governance tour ends with the Add source menu open
    Given the governance tour is on its last step, the inventory's Add source button
    When the cursor lands on it, with a click
    Then the header's Add source menu opens through the action the inventory page registers
    And the menu lists the source types that can be connected
    And nothing closes it when the tour ends: it is the last thing the demo shows

  @unit
  Scenario: the coding path has no tour
    Then the coding tour has no steps
    And the path is reported as having no tour

  @unit
  Scenario: the models path has no tour
    Then the models tour has no steps
    And the path is reported as having no tour

  # A tour step or a Langy page name pointing at an address the router does
  # not know lands the demo on the 404 page. The shell's route-pattern list is
  # the check; each module binds the clause for the addresses it owns.
  @unit
  Scenario: every address the guided onboarding navigates to is a registered route
    Given the shell's list of route patterns
    Then each path's landing after the sign-up and the page Langy starts from match a route of their own
    And every address a tour step navigates to matches a route of its own
    And none of them falls through to the 404 catch-all

  @unit
  Scenario: every page name Langy's navigate command opens is a registered route
    Given the shell's list of route patterns
    Then every page name Langy's navigate command opens matches a route of its own, under the project slug for a project page and at the top level for an organization page
    And none of them falls through to the 404 catch-all

  @unit
  Scenario: a step reads at three times a slow reading pace
    When the reading time of "And create it." is computed
    Then it is 11370 milliseconds, that is (2800 + 3 words * 330) * 3

  # ============================================================================
  # Running the tour
  # ============================================================================

  @unit
  Scenario: a step auto-advances after its reading time
    Given the llmops tour is on step 1
    When the step's reading time elapses
    Then the tour is on step 2

  @unit
  Scenario: Next advances before the reading time elapses
    Given the llmops tour is on step 1
    When the user clicks Next
    Then the tour is on step 2
    And the step 1 auto-advance never fires

  @unit
  Scenario: Next while the next target is still mounting waits for it like the auto-advance
    Given the gateway tour is on the "vk-create" step
    And the create request is still in flight
    When the user clicks Next
    Then the tour is on the secret step with the dim kept on and no caption
    When the secret mounts five seconds later
    Then the cursor lands on it and the counter reads "5 of 5"

  @unit
  Scenario: the screen stays dimmed with no lone box while a step waits for its target
    Given the gateway tour left the "vk-create" step
    And the secret is not on the page yet
    When the secret step waits for it
    Then the spotlight closes onto the cursor, so the whole screen is dimmed
    And no caption shows until the secret is there
    And the cursor stays where it was

  @unit
  Scenario: the caption carries the LangWatch logo in the colour mode's own version
    Given the llmops tour is on step 1
    Then the caption shows the LangWatch logo
    And on light it is the navigation's mark, white faces and navy lines
    And on dark it is the lines alone in off-white, as the dark theme wordmark draws it

  @unit
  Scenario: the step counter doubles as Back
    Given the llmops tour is on step 2
    When the user clicks the "2 of 4" counter
    Then the tour is on step 1

  @unit
  Scenario: the counter does nothing on the first step
    Given the llmops tour is on step 1
    When the user clicks the "1 of 4" counter
    Then the tour stays on step 1

  @unit
  Scenario: Skip ends the tour as skipped
    Given the llmops tour is on step 2
    When the user clicks Skip
    Then the tour ends with the status "skipped"

  @unit
  Scenario: Next on the last step ends the tour as completed
    Given the llmops tour is on its last step
    When the user clicks Next
    Then the tour ends with the status "completed"

  @unit
  Scenario: the first cursor placement is instant and later moves take 850 milliseconds
    Given the llmops tour starts
    Then the cursor appears on its first target with no transition
    When the tour moves to step 2
    Then the cursor moves to the new target over 850 milliseconds

  @unit
  Scenario: the spotlight is re-measured after the target grows
    Given the llmops tour is on the Build step
    When the cursor arrives and the Build group expands
    Then the spotlight is measured again and covers the whole expanded group

  @unit
  Scenario: the spotlight follows a target that moves while the caption is up
    Given the gateway tour is on the name field step
    And the create drawer is still sliding in when the field is first measured
    When the cursor arrives and the field is measured again
    Then the spotlight, the cursor and the caption take where the field is now
    When the drawer keeps sliding while the caption is up
    Then they follow it to where the field ended up

  @unit
  Scenario: Build folds before the first step and is restored at the end
    Given the Build group was expanded before the tour
    When the llmops tour starts
    Then the Build group is collapsed for the first step
    And it expands when the cursor lands on it
    And it folds again for the product switcher step
    When the tour ends
    Then the Build group is back to how it was before the tour

  @unit
  Scenario: Build was collapsed before the tour and stays collapsed after it
    Given the Build group was collapsed before the tour
    When the llmops tour runs to the end
    Then the Build group is collapsed again after the tour

  @unit
  Scenario: a missing target skips its step
    Given the gateway tour is on the "nav-virtual-keys" step
    And no element on the page carries that tour target
    When the step tries to measure its target
    Then the tour keeps looking for it for four seconds
    And then moves on to the next step

  @unit
  Scenario: a target that is still loading is waited for
    Given the llmops tour is on the "sidebar" step
    And the sidebar is still loading
    When the sidebar mounts two seconds later
    Then the cursor lands on it and the step goes on as usual

  @unit
  Scenario: a target hidden by a flag or a permission is a missing target
    Given the gateway menu is hidden by its release flag
    When the gateway tour runs
    Then the virtual keys step is skipped rather than stranding the tour

  # ============================================================================
  # Actions the pages register
  # ============================================================================

  @unit
  Scenario: a page registers tour actions on mount and removes them on unmount
    Given the virtual keys page registers "openVirtualKeyCreate"
    When the page unmounts
    Then the action is no longer registered

  @unit
  Scenario: a page outside onboarding registers its tour actions through the guided tour lend
    Given onboarding lends the guided tour and the virtual keys page reads it
    When the page registers "openVirtualKeyCreate" through the lend
    Then the tour can call it while the page is mounted
    And a composition without onboarding gives the page a lend that registers nothing

  @unit
  Scenario: the gateway tour opens the real create drawer, types the name and submits it
    Given the gateway tour is running on the virtual keys page
    When the cursor lands on the New key button
    Then the caption points at it with the drawer still closed
    When the tour leaves that step
    Then the create drawer opens through the page's registered action
    And the name field is measured once the drawer has mounted
    When the cursor lands on the name field
    Then "production-app" is typed into it one character at a time
    When the cursor lands on Create
    Then the drawer's own submit runs, so the key is created for real

  @unit
  Scenario: a replay of the gateway tour never mints a duplicate key name
    Given the organization already has a key named "production-app"
    When the name step types the key name
    Then it types the first name the listed keys do not carry: "production-app-2", then "-3" and so on
    And the caption still reads "I'll name it for you."

  @unit
  Scenario: a step whose target comes from the previous step's request waits for the request first
    Given the create step submitted the key through the page's action
    And the create request takes twenty seconds to answer
    When the secret step waits for its target
    Then it does not give up while the request is pending
    And once the request answers it waits up to fifteen seconds for the secret
    And a request that never answers ends the wait after a minute

  @unit
  Scenario: the submit action reports when the create has answered
    Given the gateway tour is running on the virtual keys page
    When the tour submits the key through the drawer's registered action
    Then the action hands back the create request, so the tour knows when it answered

  @unit
  Scenario: the secret shows as soon as the create answers
    Given the create request has answered
    Then the drawer hands the secret over before the key list refreshes
    And the list refreshes behind it

  # Langy shows the same secret once more, on the gateway path, through the
  # secret snippet card (specs/langy/langy-secret-snippet.feature). The card
  # reads it by a one-time reveal id, so the tour's create asks for one and
  # the guided state keeps it for the kickoff brief. The secret itself is
  # never stored.
  @unit
  Scenario: the tour's key is recorded for Langy by its reveal id
    Given the gateway tour is running on the virtual keys page
    When the tour submits the key through the drawer's registered action
    Then the create is asked for a one-time reveal
    And the key's name, its display prefix and the reveal id are recorded on the guided state
    And the secret is still handed to the dialog, once

  @unit
  Scenario: the tour's action settles once the key is recorded
    Given the gateway tour is running on the virtual keys page
    When the tour submits the key through the drawer's registered action
    Then the action settles only after the guided state has recorded the key
    And the guided state the page holds is refreshed
    And a record that fails still hands the secret to the dialog

  @unit
  Scenario: the secret step reveals the secret
    Given the create request was sent by the previous step
    Then the secret step waits for the create to answer, then up to fifteen seconds for the secret
    When the cursor lands on the secret
    Then the secret is revealed rather than masked

  # ============================================================================
  # Handoff to the panel
  # ============================================================================

  @unit
  Scenario: the spotlight slides onto the panel when the tour ends
    Given the llmops tour is on its last step
    When the tour ends
    Then the cursor and the caption disappear
    And the spotlight moves onto the Langy panel with the rest of the screen dimmed to 0.5
    And after 4600 milliseconds the dim starts fading
    And 1000 milliseconds later the spotlight is gone

  @unit
  Scenario: the handoff spotlight sits below the panel and above the page
    When the spotlight is on the panel
    Then its stacking order is below the panel's own
    And during the tour it is above the drawer layer

  @unit
  Scenario: the kickoff is queued exactly once when the tour ends
    Given the llmops tour is running
    When the tour ends
    Then the tour status is recorded on the organization
    And one kickoff carrying the path, the picks, the provider, the organization name, the first name and the tour status is queued for the panel

  @unit
  Scenario: the coding path queues the kickoff with no tour
    Given the current path is coding
    When the host mounts
    Then no tour runs
    And the kickoff is queued with the tour status "none"

  @unit
  Scenario: the models path goes straight to the kickoff with no tour
    Given the current path is models
    When the host mounts
    Then no tour runs
    And the kickoff is queued with the tour status "none"

  @unit
  Scenario: a reload after the tour queues the kickoff again only while no conversation is attached
    Given the tour was completed and no conversation is attached
    When the host mounts
    Then no tour runs
    And the kickoff is queued
    Given a conversation is attached
    When the host mounts
    Then nothing is queued

  # Skipping the provider skips only the provider. The tour needs no model, so
  # it still shows the product; Langy asks for a model once it ends, inline in
  # the panel (specs/langy/langy-inline-model-setup.feature).
  @unit @integration
  Scenario: a skipped provider still runs the tour
    Given the user clicked "Skip anyway" on the provider screen
    When the host mounts on the landing
    Then the tour runs as it does with a provider connected
    When the tour ends
    Then the kickoff is queued with the tour's own status

  @unit @integration
  Scenario: a landing after the model prompt was put off does nothing
    Given the user skipped the provider and pressed "Later" on Langy's model prompt
    When the host mounts on a later landing
    Then no tour runs
    And the panel is not opened and nothing is queued

  @unit
  Scenario: a kickoff owed right away waits for Langy to announce the page's scope
    Given the landing owes the panel its kickoff with no tour to run first
    And Langy has not announced the page's scope yet, which it does after the host mounts and which resets everything scoped
    When the host mounts
    Then the panel opens and nothing is queued yet
    When the layout announces the user, the organization and the project
    Then one kickoff is queued and a later announcement of the same scope keeps it

  @unit
  Scenario: the tour never runs twice for the same path
    Given the tour was completed for the current path
    When the host mounts
    Then no tour runs

  @unit
  Scenario: the host opens the panel docked before the tour starts
    When the host starts the tour
    Then the Langy panel is open in sidebar mode

  @unit
  Scenario: the tour never runs on the onboarding screens
    Given the page is under /onboarding
    When the host mounts
    Then no tour runs and nothing is queued

  @unit
  Scenario: the classic variant never runs the tour
    Given the organization is not in the guided onboarding variant
    When the host mounts
    Then no tour runs and nothing is queued

  # ============================================================================
  # Replay from the card
  # ============================================================================

  @unit
  Scenario: replay from the card runs the tour from step 1
    Given the tour was completed
    When the card asks for a replay, naming the kickoff's path
    Then that path's tour runs again from step 1
    And it runs even after a reload, when nothing has run on this page yet
    And no kickoff is queued when it ends

  # ============================================================================
  # Other coach marks
  # ============================================================================

  # Langy navigates to the traces page in the middle of the llmops path, and
  # the trace explorer's own first-trace coach mark opened over the page and
  # sat there while Langy worked.
  @unit
  Scenario: no other coach mark starts while a guided path is active
    Given the organization is in the guided variant with a path being set up, or its tour is running
    When the trace explorer would start its first-trace coach mark
    Then no coach mark starts
    And it is not marked as shown, so it starts once the path is done

  # ============================================================================
  # Analytics
  # ============================================================================

  @unit
  Scenario: the tour emits its events under the guided onboarding boundary
    When the llmops tour starts, shows a step, advances, goes back, and ends
    Then "started tour", "viewed tour_step", "clicked tour_next", "clicked tour_back" and "completed tour" are emitted
    And each carries the path, the step carries its index and target, and the completion carries the duration
    And Skip emits "clicked tour_skip"
    And a replay emits "replayed tour"

  # ============================================================================
  # End to end, in a real browser (apps/ui/e2e/langy/guided-onboarding.e2e.test.ts)
  # ============================================================================

  @e2e
  Scenario: the llmops tour runs through its four steps on Next and hands off to the panel
    Given I just landed from the guided sign-up with Evals & LLM Ops picked first
    When the tour starts over the navigation
    Then the caption shows the first step and "1 of 4"
    When I press Next on each of the four steps
    Then the spotlight moves onto the Langy panel
    And the panel shows the "Guided tour" card
    And the tour is recorded as completed on my organization

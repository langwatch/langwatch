Feature: Guided onboarding variant
  As the team running the guided onboarding experiment
  I want each new user assigned to the guided or the classic onboarding in a sticky way
  And the guided state of an organization recorded on the server
  So that the two variants can be compared and a guided user can resume where they stopped

  Background:
    Given the feature flag "experiment_onboarding_langy_guided" is registered as a PRODUCT flag, off by default
    And the flag can be read from the frontend

  # ============================================================================
  # Variant assignment through a percentage rollout rule
  # ============================================================================

  @unit
  Scenario: a percentage rollout rule assigns a user the same variant on every read
    Given a targeting rule enabling the flag for 50% of users
    When the flag is read for the same user many times
    Then every read resolves to the same value

  @unit
  Scenario: a percentage rollout rule splits users roughly evenly
    Given a targeting rule enabling the flag for 50% of users
    When the flag is read for ten thousand distinct users
    Then close to half of them resolve enabled

  @unit
  Scenario: a percentage rollout rule never matches a read without a user
    Given a targeting rule enabling the flag for 50% of users
    When the flag is read with no distinct id
    Then the rule matches nothing, so the read falls through to the row-level default

  @unit
  Scenario: a zero percent rollout matches no user
    Given a targeting rule enabling the flag for 0% of users
    When the flag is read for any user
    Then the rule matches nothing

  @unit
  Scenario: a hundred percent rollout matches every user
    Given a targeting rule enabling the flag for 100% of users
    When the flag is read for any user
    Then the rule matches

  @unit
  Scenario: the same user lands in different buckets for different flags
    Given two flags each with a 50% rollout rule
    When both flags are read for many users
    Then the buckets are not the same for every user, because the flag key is part of the hash

  @unit
  Scenario: a percentage outside 0 to 100 cannot be written
    When an operator writes a rule with a percentage of 150
    Then the write is rejected with a message naming the valid range

  @unit
  Scenario: the ops page reads and writes a percentage rollout rule
    Given a stored rule enabling the flag for 25% of users
    When the rule is opened in the targeting rules dialog
    Then it shows as a "Percentage of users" rule with 25
    And saving it back stores the same percentage

  @unit
  Scenario: the flag reaches the store with the caller's distinct id
    Given the flag has a percentage rollout rule
    When the flag is read through the feature flag service for a user
    Then the store evaluates the rule against that user's distinct id

  @integration
  Scenario: a fresh account at the team's email domain lands in the guided flow with only a domain rule set
    Given the flag's only rule enables it for users at the team's email domain
    When the welcome flow reads the flag for a new user at that domain, before any organization exists
    Then it resolves enabled, so the guided variant is chosen without a percentage rule

  # ============================================================================
  # The classic variant stays untouched, dev overrides force the guided one
  # ============================================================================

  @unit
  Scenario: the classic variant is unchanged when the flag is off
    Given the flag has no rule and no operator row
    When the flag is read for any user
    Then it resolves to false

  @unit
  Scenario: the force-enable environment variable turns the guided variant on for everyone
    Given FEATURE_FLAG_FORCE_ENABLE names "experiment_onboarding_langy_guided"
    When the flag is read for any user
    Then it resolves to true before any rule is consulted

  @unit
  Scenario: the browser query override turns the guided variant on in that browser
    Given the page is opened with "?ff_experiment_onboarding_langy_guided=on"
    When the flag is read from the frontend
    Then it resolves to true without a network call

  # ============================================================================
  # Guided state on the organization
  # ============================================================================

  @unit
  Scenario: the guided path enum carries the five paths with their titles
    Then the paths are llmops, coding, gateway, governance and models
    And their titles are "Evals & LLM Ops", "Coding Agent Tracking", "Gateway", "Governance" and "LangWatch Models"

  @unit
  Scenario: the sign-up data schema accepts the onboarding variant and the guided state
    When sign-up data carries an onboarding variant and a guided onboarding block
    Then it parses, and the block keeps its paths in order

  @unit
  Scenario: sign-up data never records the models path
    Given sign-up data for a new organization whose guided block holds the models path
    When the organization is created, whatever the card's flag says
    Then the block is kept without models, since no offer has been made to that organization yet

  @unit
  Scenario: a malformed guided state on the organization reads as the empty default
    Given an organization whose stored guided state is not the expected shape
    When the guided state is read
    Then the empty default is returned instead of an error

  @integration
  Scenario: initializing an organization records the onboarding variant
    When a user initializes an organization with the guided variant
    Then the organization's sign-up data carries onboardingVariant "guided"

  @integration
  Scenario: initializing an organization without a variant leaves the sign-up data unchanged
    When a user initializes an organization without an onboarding variant
    Then the organization's sign-up data carries no onboarding variant

  @integration
  Scenario: an organization without guided state returns the empty default
    Given an organization that never entered the guided onboarding
    When its guided state is read
    Then it has no paths, no done paths and no current path

  @integration
  Scenario: recording paths stores them in pick order and starts the first one
    Given an organization in the guided variant
    When the user records the paths gateway then llmops
    Then the guided state lists gateway before llmops
    And the current path is gateway

  @integration
  Scenario: recording a provider stores the provider and its model
    Given an organization in the guided variant
    When the user records the provider openai with the model gpt-5
    Then the guided state carries that provider and model

  @integration
  Scenario: skipping the provider is recorded
    Given an organization in the guided variant
    When the user skips the provider step
    Then the guided state carries the time the provider was skipped

  # "Later" on Langy's model prompt after the tour. Recorded on the organization
  # so the prompt and the forced panel stay away across reloads and devices.
  @integration
  Scenario: putting off the model prompt is recorded
    Given an organization in the guided variant that skipped the provider
    When the user presses "Later" on Langy's model prompt
    Then the guided state carries the time the prompt was put off
    And the provider skip and the tour are left as they were

  @integration
  Scenario: completing, skipping and replaying the tour are recorded
    Given an organization in the guided variant
    When the user completes the tour
    Then the guided state carries the time the tour was completed
    When the user skips the tour
    Then the guided state carries the time the tour was skipped
    When the user replays the tour twice
    Then the guided state counts two replays

  @integration
  Scenario: beginning a path the user never picked appends it to the picked paths
    Given an organization whose guided state lists llmops
    When the user begins the governance path
    Then the current path is governance
    And the recorded paths are llmops then governance

  @integration
  Scenario: beginning a path the user already picked keeps the picked paths as they are
    Given an organization whose guided state lists gateway then llmops
    When the user begins the llmops path
    Then the current path is llmops
    And the recorded paths are still gateway then llmops

  @integration
  Scenario: the models path is recorded, begun and completed like any other, with no provider
    Given an organization in the guided variant
    When its paths are recorded as models then llmops, models is begun and then completed
    Then the state keeps the paths in order, lists models as done and records no provider

  @integration
  Scenario: completing a path is idempotent
    Given an organization whose current path is llmops
    When the llmops path is completed twice
    Then the done paths list llmops exactly once
    And there is no current path

  @integration
  Scenario: an unknown path is rejected with a named error
    Given an organization in the guided variant
    When a path named "billing" is completed
    Then the request fails with the code "guided_onboarding_path_unknown"

  @integration
  Scenario: the models path is unknown while it is not offered
    Given "release_onboarding_models_card" is off for the person and the organization
    When the models path is recorded, begun or completed, in the browser, over REST or by the CLI
    Then the request fails with the code "guided_onboarding_path_unknown", naming the four other paths
    And nothing is written, so a pod from before the path existed has nothing to drop

  @integration
  Scenario: the models path is unknown on a self-hosted install, whatever the flag says
    Given the instance is self-hosted and "release_onboarding_models_card" is on
    When the models path is recorded, begun or completed
    Then the request fails with the code "guided_onboarding_path_unknown"
    And nothing is written, as the screens never offer it there

  @integration
  Scenario: the models path is offered by the card's flag, read for the person
    When the models path is recorded
    Then the flag is read for the organization with the person's id and email, as the browser reads it
    And a project key with no user is read as the organization's administrator

  @integration
  Scenario: a stored models path is left out of what is read while it is not offered
    Given an organization that stored the models path before the flag was turned off
    When its guided state is read or written again
    Then the answer and the announced fact hold every other path and fact, without models
    And the stored pick is kept, so turning the flag on again brings it back

  @integration
  Scenario: attaching a conversation records its id
    Given an organization in the guided variant
    When the conversation "conv_1" is attached
    Then the guided state carries that conversation id

  @integration
  Scenario: a member of another organization cannot write the guided state
    Given a user who is not a member of the organization
    When they try to record paths for it
    Then the request is refused

  @integration
  Scenario: every guided state write reaches the onboarding event hook
    Given an organization in the guided variant
    When the user records paths
    Then the guided onboarding event hook receives a "paths_selected" event for that organization and user

  # Langy's governance opener asks how the person wants to start. "call" is the
  # choice they made: nothing books the call, so nothing records one as booked.
  @unit
  Scenario: recording Langy's start stores the choice and announces it
    Given an organization in the guided variant that picked governance
    When the start call is recorded
    Then the guided state carries the start call
    And a "start_chosen" event is announced with the start call
    When the start coding is recorded after it
    Then the guided state carries the start coding
    And a "start_chosen" event is announced with the start coding

  # A retried CLI call repeats the start it already recorded: announcing it again
  # would count the choice twice in Customer.io and PostHog.
  @unit
  Scenario: recording the same Langy start again changes and announces nothing
    Given an organization in the guided variant whose recorded start is call
    When the start call is recorded again
    Then the guided state is not written
    And no event is announced

  # ============================================================================
  # The CLI reaches the same state through the project's credential
  # ============================================================================

  @integration
  Scenario: the REST route reads the guided state of the project's organization
    Given a project whose organization has recorded the paths llmops and gateway
    When the guided state is requested with that project's credential
    Then the answer lists llmops and gateway

  @integration
  Scenario: the REST route completes a path for the project's organization
    Given a project whose organization has the current path llmops
    When the llmops path is completed with that project's credential
    Then the organization's done paths list llmops

  @unit
  Scenario: the REST route records Langy's start for the project's organization
    When the start call is recorded with that project's credential
    Then the start is recorded on the project's organization
    And a start other than coding or call is refused before the application is called

  @unit
  Scenario: the REST routes are guarded by a permission Langy's own key can hold
    Given Langy reports a path as done from inside its own session, with the conversation's key
    When the guided state route and the completion route declare their guards
    Then each guard is a permission the platform delegates to a Langy session key

  @unit
  Scenario: completing a path asks a write permission, so a read-only key cannot
    Given a key that holds only the project's read permissions, such as a read-only docs session key
    When it reads the guided state
    Then the state is answered
    When it completes a path
    Then it is refused with status 403 and nothing is written

  @unit
  Scenario: the CLI prints the guided state as JSON
    When "langwatch onboarding state" runs
    Then it resolves credentials first and prints the state the platform answered

  @unit
  Scenario: the CLI completes a path by name
    When "langwatch onboarding complete-path llmops" runs
    Then it asks the platform to complete the llmops path
    And it prints one line, the path's title followed by "set up", as the panel's done marker

  @unit
  Scenario: the complete-path card is one line naming the path
    Given Langy runs "langwatch onboarding complete-path" inside the panel, where the output is a card
    When the command prints
    Then the card carries that one line and none of the state the platform answered

  @unit
  Scenario: the CLI records Langy's start by name
    When "langwatch onboarding start call" runs
    Then it asks the platform to record the start call
    And it prints one line saying the person chose a call, never that a call is booked

  @unit
  Scenario: the CLI refuses a start other than coding or call before any request
    When "langwatch onboarding start meeting" runs
    Then it fails naming coding and call
    And the platform is never asked

  @unit
  Scenario: the onboarding card carries what the person reads and nothing else
    Given Langy runs "langwatch onboarding state" inside the panel, where the output is a card
    When the command prints
    Then the card names the picks, the current path and the done paths by their titles
    And the provider reads the vendor's way with the model beside it
    And the tour reads Completed or Skipped, with no row when the path had no tour
    And no conversation id, timestamp, replay count or internal value is on it

  @unit
  Scenario: the CLI boot graph does not change for the onboarding commands
    When the CLI starts
    Then the onboarding command modules are not loaded until the command runs

  # ============================================================================
  # Persisting the guided state
  #
  # The record lives in Organization.signupData, a column the organization
  # module owns; onboarding reaches it only through
  # OrganizationApi.readGuidedOnboardingState/writeGuidedOnboardingState, so
  # its storage round-trip is organization's own test surface, not this one.
  # ============================================================================

  @unit
  Scenario: an unknown path is refused before any organization call
    Given a guided onboarding service over an organization capability that refuses every call
    When a path named "billing" is completed, begun or recorded
    Then the request fails with the code "guided_onboarding_path_unknown"
    And the organization capability is never called

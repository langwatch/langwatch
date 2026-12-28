Feature: Codex, the sign-in-with-OpenAI model provider
  As someone with a paid OpenAI (ChatGPT) subscription
  I want to connect my OpenAI account as a model provider
  So that Langy and the small AI assists bill my plan, with no API key to manage

  # ---------------------------------------------------------------------------
  # Codex is a provider whose credential is an OAuth session with the user's
  # OpenAI account (the codex CLI device-code flow), not an API key. Requests
  # run through the AI gateway against OpenAI's codex backend
  # (chatgpt.com/backend-api/codex/responses, the Responses API, SSE), billed
  # to the user's ChatGPT plan.
  #
  # OpenAI's terms allow this ONLY for coding-agent harnesses and light
  # AI assists, so codex models are usable by Langy and the tiny assists
  # around the UI (Ask AI trace search, chat/commit title generation), and
  # nowhere else: no prompt playground, no evaluations, no workflows, no
  # batch inference.
  # ---------------------------------------------------------------------------

  Background:
    Given I am signed in to LangWatch with a project

  # ── Signing in ─────────────────────────────────────────────────────────────

  Scenario: Connecting Codex starts a device sign-in, not a key form
    When I pick Codex as a provider on any setup surface
    Then I see a one-time code and a link to OpenAI's device page instead of key fields
    And LangWatch polls until I approve the sign-in in my browser
    And on approval the provider is connected without me pasting anything

  Scenario: The connected state names the account
    Given I completed the Codex sign-in
    Then the provider shows the connected OpenAI account email and plan
    And offers disconnect and re-authenticate actions

  Scenario: Cancelling the sign-in leaves nothing behind
    Given a Codex sign-in is pending
    When I cancel it
    Then no provider is created and no tokens are stored

  Scenario: Sign-in that is never approved times out calmly
    Given a Codex sign-in is pending
    When the code expires before I approve it
    Then the surface says the sign-in timed out and offers to start again

  @unit
  Scenario: A code approved by a different OpenAI account stores nothing
    Given I started a Codex sign-in for my project
    When an OpenAI account whose email is not my LangWatch email approves the code
    Then no provider is created and no tokens are stored
    And the surface says the approving account must use my LangWatch email
    And nothing about the approving account is shown

  @unit
  Scenario: A code approved by my own OpenAI account connects
    Given I started a Codex sign-in for my project
    When my OpenAI account, with the same verified email as my LangWatch account, approves the code
    Then the provider is connected and names my account email and plan

  @unit
  Scenario: An unconfirmed LangWatch email cannot connect a ChatGPT account
    Given my LangWatch email is not confirmed
    And I started a Codex sign-in for my project
    When an OpenAI account with that same email approves the code
    Then no provider is created and no tokens are stored
    And the surface asks me to confirm my LangWatch email first

  @unit
  Scenario: An install without email connects the starter's own ChatGPT account
    Given the install sends no email, so my LangWatch email cannot be confirmed
    And I started a Codex sign-in for my project
    When my OpenAI account with my LangWatch email approves the code
    Then the provider is connected

  @unit
  Scenario: An approving account whose email OpenAI has not verified cannot connect
    Given I started a Codex sign-in for my project
    When an OpenAI account with my email approves the code, but OpenAI says that email is not verified
    Then no provider is created and no tokens are stored
    And the surface says that ChatGPT account isn't mine

  @unit
  Scenario: A refused sign-in code cannot be retried
    Given my Codex sign-in was refused because another account approved it
    When the same code is polled again
    Then the poll is refused as expired and OpenAI is not asked

  @unit
  Scenario: A sign-in code finishes only once
    Given my Codex sign-in finished
    When the same code is polled again
    Then the poll is refused as expired and OpenAI is not asked

  @unit
  Scenario: Only the person who started the sign-in can finish it
    Given a teammate started a Codex sign-in for our project
    When I poll that sign-in
    Then the poll is refused as expired and OpenAI is not asked

  @unit
  Scenario: A project has one live sign-in code at a time
    Given I started a Codex sign-in for my project
    When I start another one
    Then only the newest code can finish the sign-in

  @unit
  Scenario: A newer sign-in is never overwritten by an older one
    Given an earlier Codex sign-in for our provider was approved but has not finished saving
    When a newer sign-in for the same provider connects
    And the earlier one then finishes
    Then the newer connection is the one stored

  @unit
  Scenario: A completion that lost its claim stores nothing
    Given my approved Codex sign-in is finishing
    When its completion claim lapses before the provider is written
    Then the poll is refused as expired and no tokens are stored

  @unit
  Scenario: A code replaced while the issuer answers stores nothing
    Given my approved Codex sign-in is finishing
    When a newer sign-in is started for the project before the code is spent
    Then the poll is refused as expired and no tokens are stored

  @unit
  Scenario: Polling a sign-in is rate limited per person and project
    Given I started a Codex sign-in for my project
    When I poll it more often than the sign-in allows
    Then the extra polls are refused before OpenAI is asked

  @unit
  Scenario: Starting a sign-in is rate limited per person and project
    Given I started Codex sign-ins for my project as often as the window allows
    When I start one more
    Then the start is refused before OpenAI is asked

  Scenario: Tokens are stored encrypted and scoped like any provider credential
    Given I completed the Codex sign-in
    Then the OAuth tokens are stored encrypted on the provider row
    And the provider saves at the widest scope I can manage, like other providers

  # ── Requests and token lifecycle ───────────────────────────────────────────

  Scenario: Langy turns run through the gateway against the codex backend
    Given Codex is my Langy model
    When Langy runs a turn
    Then the gateway calls OpenAI's codex Responses endpoint with my session
    And the response streams back to Langy as usual

  # The codex backend keeps no server-side state between requests, so a turn
  # that reasons, calls a tool, then reasons again about the result has to carry
  # its own reasoning forward. This is the difference between Langy answering a
  # one-shot question and Langy chaining tools to finish a real task.
  Scenario: Langy chains tools across a multi-step reasoning turn on Codex
    Given Codex is my Langy model
    When Langy runs a turn that calls a tool, reads the result, and calls another
    Then each step replays the earlier reasoning so the stateless backend accepts it
    And Langy finishes the task instead of failing partway through

  Scenario: An expired access token refreshes transparently
    Given my Codex access token has expired
    When a request hits the provider
    Then the gateway refreshes the token once and retries the request
    And the refreshed tokens replace the stored ones

  Scenario: A dead session asks me to sign in again
    Given my Codex refresh token is no longer valid
    When a request hits the provider
    Then the request fails as "session expired"
    And Langy shows a card asking me to re-authenticate Codex, with a button that starts the sign-in

  Scenario: Hitting my plan's usage limit is explained, with a way out
    Given my ChatGPT plan usage limit is reached
    When a Langy turn fails with the provider's limit refusal
    Then Langy explains my OpenAI plan limit was reached and roughly when it resets if known
    And suggests switching to another configured model for now

  # ── Where Codex may be used ────────────────────────────────────────────────

  Scenario: Codex models exist only on the allowed surfaces
    Given Codex is connected
    Then codex models are offered in Langy's model picker
    And in the default-model slots of the fast assists (search, titles, autocomplete, translations, generators)
    But not in the prompt playground, evaluations, workflows or any other model picker

  Scenario: The server refuses Codex outside the allowed surfaces
    Given Codex is connected
    When an execution path other than Langy or a fast assist requests a codex model
    Then the request is rejected with a clear "not allowed for this feature" error

  # Langy has its own top-level slot in the default-models settings, beside
  # Default, Fast and Embeddings — so an org can point Langy at one model
  # without touching what the playground or evaluations run on.
  Scenario: Langy is its own section in the default-model settings
    When I open the default models configuration
    Then I see Default, Fast, Langy and Embeddings sections
    And the Langy section governs the model Langy chats and works with

  Scenario: Setting up Codex for Langy covers Langy and the fast assists
    When I connect Codex from Langy's model setup
    Then the Langy default becomes the codex model
    And the Fast default becomes the codex model as well
    And evaluations, playground and workflows keep their existing defaults

  # Approving the sign-in in the browser completes the connection by itself,
  # so once connected there is nothing left for the drawer's Save button to
  # do. A drawer left open with a dead Save reads as broken.
  Scenario: Connecting Codex from settings finishes the drawer's job
    When I complete the Codex sign-in from the model-providers settings drawer
    Then the drawer closes on its own
    And Codex shows as connected in the provider list
    And the coding-defaults question is not asked inside the drawer

  Scenario: Connecting Codex from settings asks before touching defaults
    When I connect Codex from the model-providers settings page
    Then a dialog asks whether Codex should become the default for Langy and the fast assists
    And the question appears after the drawer has closed and stays open on the settings page
    And accepting applies the same Langy and Fast defaults the Langy setup writes
    And declining leaves every default untouched

  Scenario: Re-authenticating does not re-ask an already-answered question
    Given Codex already is the Langy default
    When I re-authenticate the Codex connection from settings
    Then the coding-defaults dialog does not appear

  Scenario: Langy's model pill follows the new coding default immediately
    Given the Langy panel is open with its model pill following the current default
    When the coding defaults switch to the codex model
    Then the pill shows the codex model without a page reload

  Scenario: A model the user picked on purpose is not hijacked
    Given the Langy panel's model pill is on a model the user picked themselves
    When the coding defaults switch to the codex model
    Then the pill keeps the user's pick

  # The tiny assists set a sampling temperature the wider Responses API accepts
  # but the codex backend refuses with a 400. The gateway drops those options so
  # the assist produces its answer instead of silently failing.
  Scenario: A tiny assist that asks for a temperature still runs on Codex
    Given Codex is the default for the conversation-title assist
    When the title assist runs its model call with a sampling temperature
    Then the gateway drops the sampling options the codex backend refuses
    And the assist gets its title back instead of a failed request

  # The codex backend keeps its own allowlist and answers 400 "Unsupported
  # parameter" on anything outside it, before a token is generated. So the
  # gateway keeps the body to what that backend accepts, rather than removing
  # refused fields one at a time: a removal list costs one production outage
  # per field, and it took two to learn it. Langy's worker sends both
  # prompt_cache_retention and its own default max output tokens, so removing
  # the first only uncovered the second, with the same dead card for the user.
  #
  # The codex lane follows the parameter policy the translated chat lanes
  # follow (adapters/providers/param_policy.go): the gateway authors the
  # outgoing body, so every field the caller sends gets an explicit
  # disposition. A tuning option the backend refuses is dropped and the drop
  # is signaled; an option whose silent absence would change what the caller
  # observably gets is refused by name before a provider round trip is paid.
  @unit
  Scenario: A codex request carries only what its backend accepts
    Given a caller sends a Responses body with options the codex backend refuses
    When the gateway forwards the call to the codex backend
    Then the backend accepts the call and the user gets their answer
    And what the user asked for is unchanged: the question, the tools and the reasoning all arrive
    And an option we have not named is left out, so a caller adding one cannot fail their own call

  # The codex response is provider-shaped SSE streamed through untouched, so
  # the drop is not injected into the response body the way the chat lanes
  # inject params_dropped; the header and the gateway span carry it.
  @unit
  Scenario: A tuning option the codex backend refuses is dropped with a signal
    Given a caller sends a Responses body with an output cap and a temperature
    When the gateway forwards the call to the codex backend
    Then the call proceeds without those options
    And the X-LangWatch-Params-Dropped response header names them
    And the gateway span records the drop

  # These four are functional, not tuning: the gateway pins store false, so a
  # previous_response_id chain cannot continue; background promises an id to
  # poll; top_logprobs promises data in the answer; max_tool_calls is a cap
  # the model would exceed. Dropping any of them returns an answer that is
  # not what was asked for, so the gateway refuses before dialing.
  @unit
  Scenario: An option a codex answer would silently betray is refused by name
    Given a caller sends a Responses body with previous_response_id
    When the gateway builds the codex request
    Then the gateway responds 400 unsupported_parameter naming the field
    And no provider round trip is paid for an answer that could not be what was asked

  @unit
  Scenario: Strict mode refuses codex tuning options instead of dropping them
    Given a caller sends a Responses body with a temperature and drop_tuning_params false
    When the gateway builds the codex request
    Then the gateway responds 400 unsupported_parameter
    And the message names the option and how to proceed

  # The backend's allowlist is theirs and can move. The table's claim about
  # each field is checked against the real backend by an on-demand probe
  # (codex_live_conformance_test.go, gated on a real ChatGPT sign-in): every
  # mapped field must be accepted and every dropped or refused field must be
  # rejected upstream. Run it before changing the codex lane; it is the check
  # that would have caught both production outages before they shipped.
  @live
  Scenario: The codex disposition table agrees with the live backend
    When each field the table names is probed against the real codex backend
    Then every mapped field is accepted
    And every dropped or refused field is rejected upstream

  Scenario: Langy resolves its own feature key without breaking older setups
    Given Langy resolves its model through the langy.chat feature key
    When a project configured Langy before that key existed
    Then the resolver falls back to the original gate key
    And the project keeps working without re-setup

  # ── Placement per surface ──────────────────────────────────────────────────

  # The badge carries the recommendation on its own; the surface description
  # stays one short line with no provider sales pitch appended.
  Scenario: Codex leads the Langy setup with a recommendation
    When Langy asks me to pick a provider on first use
    Then Codex is the first option, marked "Recommended"

  Scenario: Codex leads the onboarding model step the same way
    When onboarding reaches the model-provider step
    Then Codex is the first option, marked "Recommended"

  Scenario: Codex sits last when adding a provider in settings
    When I open settings to add a model provider
    Then Codex is the last option in the list
    Because it only serves the coding-assistant surfaces, not general inference

  # A project that ran "Setting up Codex for Langy" (above) has its FAST
  # role pinned to a codex model. FAST also feeds the scenario-simulation
  # agent-under-test resolution when a prompt target has no model of its
  # own (see specs/scenarios/scenario-model-selection.feature and
  # specs/scenarios/simulation-run-model-resolution.feature) — the coding
  # default must never break an unrelated simulation run.
  @integration
  Scenario: Coding defaults never break a simulation run
    Given a project whose FAST role default is a codex model
    When a scenario run is prefetched for a workflow, code, or HTTP target
    Then the prefetch succeeds
    Because those target types never resolve the FAST-role coding default for the agent under test

  # Topic clustering is a FAST-role feature, but it names its topics inside
  # the evaluation service, which calls the provider itself. Codex is only
  # reachable through the AI gateway, so clustering is the one fast assist
  # Codex cannot serve. The skip happens when the model is resolved, so a
  # project that already set Codex as its Fast default needs no data change.
  @unit
  Scenario: Topic clustering never runs on a Codex coding default
    Given a project whose FAST role default is a codex model
    When topic clustering resolves its model
    Then it does not get the codex model
    And it uses a model set for topic clustering at a wider scope, if there is one
    And with nothing else set, it fails as "this model can't be used here", not as an unknown error

  @unit
  Scenario: A refused Codex clustering model logs as a customer setup issue
    Given topic clustering is refused because its model is a codex model
    When the clustering run handles the refusal
    Then it is classified as the customer's to fix
    And it logs at warning level, not as an error that pages anyone

  @unit
  Scenario: A clustering run refused for its Codex model is recorded as failed
    Given topic clustering is refused because its model is a codex model
    When the clustering run handles the refusal
    Then the run is recorded as failed on its first attempt, without retries
    And the run status carries a code the topic clustering settings page explains

  @unit
  Scenario: Saving model defaults still works over a stored Codex clustering model
    Given a saved default-models config holds a codex model for topic clustering from before Codex was kept off it
    When the whole config is saved again with another model changed
    Then the save succeeds
    And the codex model is dropped from topic clustering, which falls back to the cascade

  @unit
  Scenario: Saving a config whose only model is a stored Codex clustering model is refused, not deleted
    Given a saved default-models config whose only model is a codex model for topic clustering
    When the config is saved again without clearing it
    Then the save is refused as a validation error asking for another model
    And the config and its scopes are kept

  @unit
  Scenario: A config left with only retired keys is removed on save, not refused
    Given a saved default-models config whose only model sits under a feature key that no longer exists
    When the config is saved again
    Then the config is removed, as any config with nothing left in it is
    And no Codex restriction error is raised

  @unit
  Scenario: Newly picking a Codex model for topic clustering is still refused
    Given a saved default-models config with no topic clustering model
    When a codex model is picked for topic clustering and the config is saved
    Then the save is refused as a validation error naming the restriction

  # No process composes the AI gateway road for the in-process fast assists yet,
  # so a codex model that reaches in-process execution fails on every attempt.
  # The refusal is typed so a background caller can stop instead of retrying.
  @regression
  Scenario: A codex model this process cannot execute is refused with a typed code
    Given a fast assist whose resolved model is a codex model
    And the process composes no AI gateway road for codex models
    When the assist asks for its model handle
    Then it is refused with the code "model_execution_unavailable"
    And the refusal is not reworded as a generic AI call failure

  # ── Where Codex is reached ─────────────────────────────────────────────────

  Rule: Codex is reached at a configured base, the real vendor unless the deployment names another

    @unit
    Scenario: A Codex base that is unset or blank reaches OpenAI
      Given CODEX_OAUTH_ISSUER and the gateway's CODEX_API_BASE are unset or exported blank
      When a device sign-in, a token refresh or a codex model call is made
      Then it goes to auth.openai.com and chatgpt.com/backend-api/codex

    @unit
    Scenario: Codex is reached at the bases the deployment configures
      Given CODEX_OAUTH_ISSUER and the gateway's CODEX_API_BASE name URLs
      When a device sign-in, a token refresh or a codex model call is made
      Then it goes to those bases, the verification page included
      And a value that is not a URL is refused at boot

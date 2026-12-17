Feature: Instant Evals decision model column in Default models
  As an organization admin
  I want to pick the decision model Instant Evals run on, per organization, team or project
  So that Instant Evals run on LangWatch's hosted model by default, or on our own provider key

  # ADR-182. LangWatch Instant (preview) is the hosted, metered default. An own decision model
  # runs on the organization's key, unmetered and uncapped, behind the
  # release_instant_evals_own_decision_model flag, on by default. A broken own key never falls back.

  Background:
    Given an organization with a project

  # --- The flag ---

  @unit
  Scenario: Own decision models are on by default
    When the flag registry is read
    Then the own decision model flag is a product flag, on unless switched off

  # --- Resolving the column ---

  @unit
  Scenario: An unset column runs on LangWatch Instant (preview)
    Given the Instant Evals column is not set at any scope
    When the project's decision model is resolved
    Then it resolves to LangWatch Instant (preview)

  @unit
  Scenario: An own decision model with a key resolves with its endpoint and key
    Given the flag is on for the organization
    And the Instant Evals column is "Cloudflare Clef"
    And the project has an enabled Cloudflare row with an account id and a token
    When the project's decision model is resolved
    Then it resolves to the own model with the account id filled into the endpoint

  @unit
  Scenario: An own decision model with no provider row cannot run
    Given the flag is on for the organization
    And the Instant Evals column is "Inception Mercury Decide"
    And the project has no Inception row
    When the project's decision model is resolved
    Then it resolves as unavailable because the provider is missing

  @unit
  Scenario: An own decision model whose row is switched off cannot run
    Given the flag is on for the organization
    And the Instant Evals column is "Perplexity Decider v1.2"
    And the project's Perplexity row is switched off
    When the project's decision model is resolved
    Then it resolves as unavailable because the provider is switched off

  @unit
  Scenario: An own decision model with no key cannot run
    Given the flag is on for the organization
    And the Instant Evals column is "Cloudflare Clef"
    And the project's Cloudflare row has a token but no account id
    When the project's decision model is resolved
    Then it resolves as unavailable because the key is missing

  @unit
  Scenario: A project's own key wins over an older organization key
    Given the organization saved an OpenAI key before the project saved its own
    When the project's OpenAI row is looked up
    Then the project's row is answered, as the settings page lists it

  @unit
  Scenario: A saved decision model or key judges the next run
    Given the project's decision model was resolved
    When five seconds have passed
    Then the next resolve reads the stored column and row again

  # A provider whose host differs per customer (Azure) gets only the resource name from the row;
  # the catalogue writes the rest of the URL, so a key still goes only to its issuer's domain.

  @unit
  Scenario: An Azure decision model is sent to the project's own Azure resource
    Given the flag is on for the organization
    And the Instant Evals column is "Azure OpenAI Decisions API"
    And the project's Azure row has a key and the endpoint "https://acme.openai.azure.com/"
    When the project's decision model is resolved
    Then it resolves to "https://acme.openai.azure.com/openai/v1/decisions"
    And the key is sent in the "api-key" header, never as a bearer token
    And a deployment name stored on the row replaces the model name in the request

  @unit
  Scenario: An admin can name the Azure deployment of a decision model
    When an admin edits the project's Azure provider without the API gateway
    Then the form shows an optional deployment name for each Azure decision model
    And the deployment names are shown as typed, never masked as a secret

  @unit
  Scenario: An Azure key is never sent to a host outside Azure
    Given the flag is on for the organization
    And the Instant Evals column is "Azure OpenAI Decisions API"
    And the project's Azure row points at a gateway, a lookalike domain, plain http or a custom port
    When the project's decision model is resolved
    Then it resolves as unavailable because the endpoint is not allowed
    And the call is skipped as a key problem, never sent

  @unit
  Scenario: A Gemini decision model is sent to Gemini with the key in Google's own header
    Given the flag is on for the organization
    And the Instant Evals column is "Gemini Decision 1"
    And the project's Gemini row has a key
    When the project's decision model is resolved
    Then it resolves to "https://generativelanguage.googleapis.com/v1beta/decisions"
    And the key is sent in the "x-goog-api-key" header, never as a bearer token

  @unit
  Scenario: Every catalogue entry can be reached with the key it names
    When the decision model catalogue is read
    Then every own entry names a registry provider, an https endpoint and a wire format
    And every placeholder in an endpoint is filled from a field of that provider's row
    And no two entries share an id

  @unit
  Scenario: With the flag off an own decision model is not run and not moved onto the billed model
    Given the flag is off for the organization
    And the Instant Evals column is "OpenAI Decisions API"
    When the project's decision model is resolved
    Then it resolves as unavailable because it is not enabled
    And the call is skipped as not configured

  # --- A caller's own pick ---

  # One judge may ask for a decision model of its own. The pick travels through the resolver as
  # an override, so the flag guard, the key guard and the skip handling all apply unchanged.

  @unit
  Scenario: A caller's own decision model pick is resolved instead of the column
    Given the flag is on for the organization
    And the Instant Evals column is not set at any scope
    And the project has an enabled OpenAI row with a key
    When the decision model is resolved for a caller picking "OpenAI Decisions API"
    Then it resolves to the own model with its endpoint and key
    And the project's column is not read

  @unit
  Scenario: A caller's pick with no key cannot run and is not moved onto the billed model
    Given the flag is on for the organization
    And the project has no Inception row
    When the decision model is resolved for a caller picking "Inception Mercury Decide"
    Then it resolves as unavailable because the provider is missing

  @unit
  Scenario: A caller's pick is refused without the flag
    Given the flag is off for the organization
    When the decision model is resolved for a caller picking "OpenAI Decisions API"
    Then it resolves as unavailable because it is not enabled

  @unit
  Scenario: A caller picking LangWatch Instant (preview) runs on the hosted model
    Given the flag is on for the organization
    And the Instant Evals column is "Cloudflare Clef"
    When the decision model is resolved for a caller picking "LangWatch Instant (preview)"
    Then it resolves to LangWatch Instant (preview)
    And no provider row is read

  @unit
  Scenario: A caller's pick that is not a decision model is ignored
    Given the flag is on for the organization
    And the Instant Evals column is "OpenAI Decisions API"
    And the project has an enabled OpenAI row with a key
    When the decision model is resolved for a caller picking a chat model
    Then the project's column is resolved instead

  @unit
  Scenario: One caller's pick never answers for another caller
    Given the flag is on for the organization
    And the Instant Evals column is not set at any scope
    And the project has an enabled OpenAI row with a key
    When one caller resolves with a pick and another resolves with none
    Then the second answers LangWatch Instant (preview), not the first caller's pick

  # --- Offering the models ---

  @unit
  Scenario: With the flag off only LangWatch Instant (preview) is offered
    Given the flag is off for the organization
    When the project's pickable decision models are listed
    Then only "LangWatch Instant (preview)" is offered

  @unit
  Scenario: With the flag on the models that would run are offered
    Given the flag is on for the organization
    And the project has an enabled OpenAI row with a key
    And the project has no Inception row
    When the project's pickable decision models are listed
    Then "LangWatch Instant (preview)" is offered first
    And "OpenAI Decisions API" is offered
    And "Inception Mercury Decide" is not offered

  @unit
  Scenario: A provider is asked for once however many of its models the catalogue holds
    Given the flag is on for the organization
    And the project has an enabled Perplexity row with a key
    When the project's pickable decision models are listed
    Then both Perplexity models are offered
    And the Perplexity row is read once

  @unit
  Scenario: A config row offers the models its own scope runs, not the page's project
    Given the flag is on for the organization
    And project "A" has an enabled OpenAI row with a key
    And the page is on project "C", which has no OpenAI row
    When the pickable decision models are listed for a config on project "A"
    Then "OpenAI Decisions API" is offered

  @unit
  Scenario: An organization row is not offered a key only one project holds
    Given the flag is on for the organization
    And only project "A" has an enabled OpenAI row with a key
    When the pickable decision models are listed for a config on the organization
    Then only "LangWatch Instant (preview)" is offered

  @unit
  Scenario: A config on several scopes is offered only what every scope runs
    Given the flag is on for the organization
    And project "A" has an enabled OpenAI row with a key
    And project "B" has none
    When the pickable decision models are listed for a config on projects "A" and "B"
    Then "OpenAI Decisions API" is not offered

  @unit
  Scenario: Scopes from another organization are refused
    When the pickable decision models are listed for a scope outside the project's organization
    Then the request is refused

  # --- Writing the column ---

  @unit
  Scenario: Picking an own decision model is refused without the flag
    Given the flag is off for the organization
    When an admin sets the Instant Evals column to "Inception Mercury Decide"
    Then the write is refused saying own decision models are not enabled

  @unit
  Scenario: Keeping an already stored own decision model is not refused
    Given the flag is off for the organization
    And a config already stores "Inception Mercury Decide" in the Instant Evals column
    When an admin changes another column of the same config
    Then the write is accepted

  @unit
  Scenario: Picking an own decision model for a scope with no key for it is refused
    Given the flag is on for the organization
    And only project "A" has an enabled Inception row with a key
    When an admin sets the Instant Evals column of an organization config to "Inception Mercury Decide"
    Then the write is refused saying a scope has no key for it

  @unit
  Scenario: A kept own decision model is checked only on the scopes it gains
    Given the flag is on for the organization
    And a config on project "A" stores "Inception Mercury Decide" in the Instant Evals column
    And project "B" has no Inception row
    When an admin adds project "B" to the config
    Then the write is refused saying a scope has no key for it

  @unit
  Scenario: The column only takes decision models
    When an admin sets the Instant Evals column to a chat model
    Then the write is refused saying it is not a decision model

  @unit
  Scenario: A decision model cannot be another role's default
    When an admin sets the Default column to "OpenAI Decisions API"
    Then the write is refused saying it can only be the Instant Evals default

  # --- Calling an own decision model ---

  @unit
  Scenario: OpenAI Decisions questions are sent as named questions and read back by name
    Given a yes or no question, a score question and a choice question
    When they are sent to OpenAI Decisions
    Then each is sent as a named predicate, score or choice question
    And the answers are read back by name into verdicts

  @unit
  Scenario: Cloudflare's answer is read from inside its result envelope
    When Cloudflare answers inside a "result" envelope
    Then the verdicts are read from the envelope

  @unit
  Scenario: Gemini Decisions questions are sent keyed by id and read back by id
    Given a yes or no question, a score question and a choice question
    When they are sent to Gemini Decisions
    Then the text is sent as the input and each question keyed by its id
    And a yes or no question's two sides are sent as true and false descriptions
    And the answers are read back by id into verdicts with the input tokens Gemini reports

  @unit
  Scenario: An own decision model's answer bills nothing to LangWatch
    When an own decision model answers
    Then the judgement reports no billed tokens

  @unit
  Scenario: A refused key is not retried and names the key as the reason
    When the provider answers 401
    Then the text is skipped as "classifier_key_invalid" after one attempt
    And the provider's error text is not read

  @unit
  Scenario: A model or deployment the account does not hold is skipped as not configured
    When the provider answers 404
    Then the text is skipped as "classifier_not_configured" after one attempt
    And the run is not failed over it

  @unit
  Scenario: A rate limited provider is retried, then named as rate limited
    When the provider answers 429 on every attempt
    Then the text is skipped as "classifier_rate_limited"

  @unit
  Scenario: A provider outage is retried, then named as unavailable
    When the provider answers 503 on every attempt
    Then the text is skipped as "classifier_provider_unavailable"

  # --- Metering ---

  # ADR-223's gateway revision: the sign-up screening sends its decision model through
  # LangWatch's own AI gateway, which already rate limits, budgets, prices and traces the call.

  @unit
  Scenario: A decision model the AI gateway meters is sent once and writes no spend row of its own
    Given a classification on a decision model marked as metered by the gateway
    When the gateway answers 429
    Then the call is not retried and is skipped as rate limited
    And when it answers, the judge writes nothing to the spend ledger, because the gateway already recorded it

  @unit
  Scenario: A gateway-metered decision model whose key budget is spent is skipped as rate limited
    Given a classification on a decision model marked as metered by the gateway
    When the gateway answers 402 with its own error type "budget_exceeded", the key's budget spent
    Then the call is not retried and is skipped as rate limited, not as a refused key
    But a 402 the gateway relays from the provider, with any other error type, is skipped as a refused key

  @unit
  Scenario: A gateway-metered decision model's 404 is a failure, not a model the account lacks
    Given a classification on a decision model marked as metered by the gateway
    When the gateway answers 404, a route or alias it does not serve
    Then the call is skipped as failed, so its caller reports it, never as not configured

  @unit
  Scenario: A gateway-metered decision model sends its caller's trace context to the gateway
    Given a classification on a decision model marked as metered by the gateway, with a traceparent and request metadata
    When the judge sends it
    Then the gateway call carries the traceparent and the metadata as X-LangWatch-Metadata, once
    But a customer's own decision model never carries either header, even when the caller passed them

  @unit
  Scenario: An LLM judge on an own decision model is not metered or capped
    Given a judge call carries an own decision model
    When the judge answers it
    Then no project placement, budget or spend is read or written
    And the price is zero

  @unit
  Scenario: Instant Evals on an own decision model go to the judge with the key
    Given the project resolves to an own decision model
    When Instant Evals classify a text
    Then the judge leaf is called with the own model
    And LangWatch's classifier is not called

  @unit
  Scenario: Instant Evals on an unavailable own decision model never fall back
    Given the project resolves to an own decision model that cannot run
    When Instant Evals classify a text
    Then the text is skipped as "classifier_key_invalid"
    And LangWatch's classifier is not called

  @unit
  Scenario: A run whose own decision model cannot answer skips its rows by reason
    Given a run page whose own decision model rate limited, was down, or refused the key for some rows
    When the page's judgements are written
    Then each row is skipped under that reason, not counted as a failure
    And the page is not thrown back to be judged again

  @unit
  Scenario: A run whose own decision model refused the key for every row fails
    Given a run page whose own decision model refused the key for every row
    When the page is judged
    Then the run fails with "instant_eval_decision_model_key_invalid"
    And nothing is written for that page

  @integration
  Scenario: The search bar stays on LangWatch's classifier with an own decision model
    Given the project resolves to an own decision model
    When the search bar classifies a sentence
    Then LangWatch's classifier is called
    And the judge leaf is never called with the own model

  @unit
  Scenario: The free budget never binds a project on an own decision model
    Given the project resolves to an own decision model
    When a run checks the free budget
    Then the budget does not bind it

  @unit
  Scenario: An LLM judge on an unavailable own decision model says how to fix it
    Given the project resolves to an own decision model whose key is missing
    When an LLM judge evaluation runs on Instant Evals
    Then the result is an error naming "classifier_key_invalid"
    And the details say to check the key in Settings > Model Providers

  # --- Settings UI ---

  @integration
  Scenario: The Default models table shows an Instant Evals column defaulting to LangWatch Instant (preview)
    When I open Settings > Model Providers > Default models
    Then I see an "Instant Evals" column
    And it reads "LangWatch Instant (preview)" with the LangWatch mark where nothing is set

  @integration
  Scenario: Without LangWatch Instant (preview), the Instant Evals column asks for a decision model
    Given LangWatch's hosted model is neither released for my organization nor one switch away
    When I open Settings > Model Providers > Default models
    Then the Instant Evals column reads "Choose a decision model" where nothing is set, or where LangWatch Instant (preview) is pinned
    And it never reads "Not set"
    And it never reads "LangWatch Instant (preview)"
    And a picked own decision model still reads its own name

  @integration
  Scenario: Without LangWatch Instant (preview), the drawer offers only the project's own decision models
    Given LangWatch's hosted model is neither released for my organization nor one switch away
    And own decision models are on and my project has an OpenAI key
    When I edit the Instant Evals column
    Then "LangWatch Instant (preview)" is not listed
    And I can pick OpenAI's "Decisions API"
    And the column reads "Choose a decision model" while nothing is picked

  @integration
  Scenario: Without LangWatch Instant (preview), a config that pinned it asks for a decision model in the drawer
    Given LangWatch's hosted model is neither released for my organization nor one switch away
    And a config row pinned "LangWatch Instant (preview)" for the Instant Evals column before that
    When I edit that config row
    Then the Instant Evals column reads "Choose a decision model", as the table does
    And it never reads "LangWatch Instant (preview)"

  @unit
  Scenario: LangWatch Instant (preview) is offered where it is released or one switch away
    Given what the server answers about Instant Evals for my project
    Then LangWatch Instant (preview) is offered when LangWatch's hosted model is released
    And when my organization, or its admin, can switch Instant Evals on
    And not when the answer is a word with us or a self-hosted reason
    And while the answer is still loading it stays offered, so a released organization never sees it flicker

  @unit
  Scenario: A decision model's full name opens with its provider
    When a decision model is listed in a picker
    Then its full name opens with the provider, such as "Inception Mercury Decide"
    And OpenAI's and Azure OpenAI's Decisions models read "Decisions API" beside their provider icon
    And their full names, "OpenAI Decisions" and "Azure OpenAI Decisions", name the provider and the API, not the model
    And LangWatch's hosted model reads "LangWatch Instant (preview)", described as "Optimized for search and quick classification"

  @integration
  Scenario: The drawer offers only decision models for the Instant Evals column
    Given the flag is off for my organization
    When I edit the Instant Evals column
    Then I can pick only "LangWatch Instant (preview)"
    And no other decision model is listed, not even with a hint to add a key

  @integration
  Scenario: The drawer offers only the decision models that would run
    Given the flag is on for my organization
    And my project has an OpenAI key and no Inception key
    When I edit the Instant Evals column
    Then I can pick "LangWatch Instant (preview)" and OpenAI's "Decisions API"
    And "Inception Mercury Decide" is listed but cannot be picked, so every pick I can make runs

  @integration
  Scenario: The decision model picker is one flat list with LangWatch's models first
    Given the flag is on for my organization
    When I edit the Instant Evals column
    Then "LangWatch Instant (preview)" is the first row, checked while the column is unset
    And with the judge router flag on, "LangWatch Judge (preview)" follows it, listed but not pickable yet
    And "LangWatch Evals (preview)" is never listed in the column, which no judge router answers for
    And no row is a provider heading or a separate "Default" row
    And every row shows its provider icon, its title and a one-line description

  @integration
  Scenario: Picking LangWatch Instant (preview) stores it, so a wider scope cannot take the column over
    Given the Instant Evals column is not set at any scope
    When I pick "LangWatch Instant (preview)" for the Instant Evals column and save
    Then the config stores "LangWatch Instant (preview)" for the Instant Evals column
    And a config whose only value is that pin can be saved
    And once it is stored, the inherit entry is listed so the pin can be cleared

  @integration
  Scenario: The Instant Evals feature picker lists LangWatch Instant (preview) once, with no Default row
    Given neither the Instant Evals column nor its feature is set at any scope
    When I open the Instant Evals feature picker
    Then "LangWatch Instant (preview)" is listed once and checked
    And no "Default" row that reads "LangWatch Instant (preview)" is listed beside it

  @integration
  Scenario: A model two providers offer is told apart by its provider
    Given the flag is on for my organization
    And my project has an OpenAI key and an Azure OpenAI key
    When I edit the Instant Evals column
    Then two rows read "Decisions API", one with the OpenAI icon and one with the Azure icon

  @integration
  Scenario: A decision model whose provider has no key says how to enable it
    Given the flag is on for my organization
    And my project has no Inception key
    When I edit the Instant Evals column
    Then "Inception Mercury Decide" reads "Add an Inception key in Model Providers to use it."
    And it cannot be picked

  @integration
  Scenario: A decision model whose provider has no key offers to add one in place
    Given the flag is on for my organization
    And my project has no Inception key
    And I may manage model providers
    When I edit the Instant Evals column
    Then "Inception Mercury Decide" offers "Add key"
    And pressing it opens the Inception provider form over the Default models drawer, Inception already picked

  @integration
  Scenario: A reader who may not manage model providers is offered no Add key
    Given the flag is on for my organization
    And my project has no Inception key
    And I may not manage model providers
    When I edit the Instant Evals column
    Then "Inception Mercury Decide" offers no "Add key" and still says which key to add

  @integration
  Scenario: Saving the key returns to the Default models drawer with the model picked
    Given I pressed "Add key" on "Inception Mercury Decide" in the Default models drawer
    When I save an Inception key
    Then the Default models drawer comes back
    And the Instant Evals column holds "Inception Mercury Decide", saved only when I save the drawer

  @integration
  Scenario: Saving a key refreshes the decision models the Default models drawer offers
    Given the Default models drawer read its decision models less than five minutes ago
    And I pressed "Add key" on "Inception Mercury Decide"
    When I save an Inception key
    Then the decision models are read again, so the drawer can pick "Inception Mercury Decide"

  @integration
  Scenario: Edits made before Add key are still there when the drawer comes back
    Given I changed the scopes of a config in the Default models drawer without saving
    When I press "Add key" on "Inception Mercury Decide" and come back from the provider form
    Then the drawer still holds the scopes I picked

  @integration
  Scenario: A new config opened later does not bring back edits abandoned at Add key
    Given I pressed "Add key" on "Inception Mercury Decide" in a new config's Default models drawer
    And I left the provider form for another page instead of going back to the drawer
    When I add a new config in Default models
    Then the drawer starts fresh rather than with the abandoned scopes and models

  @integration
  Scenario: Cancelling the provider form returns to the Default models drawer
    Given I pressed "Add key" on "Inception Mercury Decide" in the Default models drawer
    When I cancel or close the provider form
    Then the Default models drawer comes back instead of closing with it

  @integration
  Scenario: A picked model the new key does not reach is left unpicked
    Given I pressed "Add key" on "Inception Mercury Decide" in the Default models drawer
    When I save an Inception key that does not reach every scope of the config
    Then the Default models drawer comes back with the Instant Evals column unchanged
    And "Inception Mercury Decide" still says which key to add

  @integration
  Scenario: Saving a provider opened from the page closes its drawer as before
    Given I opened a provider's form from the Model providers table
    When I save it
    Then the drawer closes, with no drawer coming back beneath it

  @integration
  Scenario: The Instant Evals setup address opens the decision model picker
    Given I open Settings > Model Providers with "setup=instant-evals" in the address
    When the page loads
    Then the Default models drawer opens on the organization's config, or a new one at the organization scope when there is none
    And the Instant Evals picker is open
    And "setup=instant-evals" leaves the address, so a reload does not open the picker again

  @integration
  Scenario: The Instant Evals setup address waits for the organization it names
    Given I open Settings > Model Providers with "setup=instant-evals" and "org=<slug>" in the address
    When the page loads before the organization switch has happened
    Then no drawer opens and "setup=instant-evals" stays in the address
    And once the named organization is selected, its Default models drawer opens

  @integration
  Scenario: The Instant Evals setup address never replaces a drawer the address already opens
    Given I open Settings > Model Providers with "setup=instant-evals" and a provider form in the address
    When the page loads
    Then the provider form stays open and the Default models drawer is not opened over it
    And "setup=instant-evals" leaves the address

  @unit
  Scenario: LangWatch Instant (preview) reads the same whether or not the judge router flag is on
    Given the judge router flag is on for my organization
    When the Instant Evals choices are built
    Then "LangWatch Instant (preview)" reads "Optimized for search and quick classification"
    And it reads the same with the router flag off

  @integration
  Scenario: An LLM judge is offered one LangWatch model, named by the judge router flag
    Given LangWatch's hosted model is released for my project
    When I open an LLM judge's model picker with the judge router flag on
    Then only "LangWatch Evals (preview)" is listed of LangWatch's models, described as "Optimized for evals"
    And with the router flag off only "LangWatch Instant (preview)" is listed
    And either one saves the judge as "langwatch/instant-evals", the id the previous release reads

  @integration
  Scenario: An evaluator Instant Evals does not answer is offered no decision model
    Given LangWatch's hosted model is released for my project
    And my project has an own decision model
    When I open the model picker of an Off Topic evaluator
    Then no LangWatch model and no decision model is listed

  @unit
  Scenario: The Instant Evals column refuses LangWatch Evals (preview)
    When a Default models config sets the Instant Evals column or its feature to "langwatch/evals-preview"
    Then it is refused, since no judge router answers for the column
    And "langwatch/instant-preview", "langwatch/instant-evals" and own decision models are allowed

  @integration
  Scenario: The drawer asks about the picked scopes, not the page's project
    Given I am on project "C"
    When I edit a config row scoped to the organization
    Then the Instant Evals choices are asked for the organization scope
    And with no scope picked only "LangWatch Instant (preview)" is offered

  @integration
  Scenario: Each decision model provider draws its own brand mark
    When the icon for a decision model provider is drawn
    Then the LangWatch hosted model draws the LangWatch logo
    And Inception, Perplexity, Cloudflare, TypeSafe, OpenRouter and Fireworks each draw a mark of their own, not the generic one

  # --- Model ids ---
  # LangWatch's models share a -preview suffix: langwatch/instant-preview (the decision model
  # alone), langwatch/evals-preview (the judge router) and langwatch/judge-preview. Expand then
  # contract (ADR-182, 2026-11-23): every id is read, and writes keep langwatch/instant-evals, the
  # one id the previous release reads, so a rollback never strands a judge or a config.

  @unit
  Scenario: Picking LangWatch Instant (preview) by its id finds the hosted model
    When the decision model "langwatch/instant-preview" is looked up
    Then it is LangWatch's hosted "LangWatch Instant (preview)"
    And it is not an own decision model

  @unit
  Scenario: Picking LangWatch Evals (preview) by its id finds the hosted judge router
    When the decision model "langwatch/evals-preview" is looked up
    Then it is LangWatch's hosted "LangWatch Evals (preview)", described as "Optimized for evals"
    And it is not an own decision model

  @unit
  Scenario: The earlier LangWatch model id still resolves to the renamed model
    Given a value stored as "langwatch/instant-evals"
    When the id is read
    Then it reads as "langwatch/instant-preview"
    And it still runs on LangWatch's hosted model, never an own key
    And the coming-soon ids "langwatch/search-preview" and "langwatch/scenario-judge-preview", never stored, are not decision models

  @unit
  Scenario: Saving a config stores LangWatch's model under the id the previous release reads
    Given a Default models config that sends "langwatch/instant-preview" or "langwatch/instant-evals" for the Instant Evals column
    When it is saved, as a whole config or as one default
    Then the config stores "langwatch/instant-evals"
    And an own decision model is stored as it was sent

  @integration
  Scenario: Default models names the written id LangWatch Instant (preview)
    Given a config row that stores "langwatch/instant-evals" for the Instant Evals column or its "instant_eval.judge" feature
    When I open Settings > Model Providers > Default models, or edit that config row
    Then the table cell and the drawer's role and feature pickers read "LangWatch Instant (preview)", checked in the picker
    And no surface shows the raw "instant-evals"

  @integration
  Scenario: Editing a judge's parameters keeps its stored model id
    Given an LLM judge whose model is stored as "langwatch/instant-evals", "langwatch/evals-preview" or "langwatch/instant-preview"
    When I change a parameter such as the temperature, with the judge router flag on or off, and save
    Then the judge's model is still stored as it was

  @unit
  Scenario: The column picker lists only the new LangWatch model ids
    When the Instant Evals picker lists LangWatch's decision models
    Then every id it lists is "langwatch/instant-preview" or "langwatch/judge-preview"
    And no earlier id is listed

  @integration
  Scenario: A judge stored with the earlier id shows as LangWatch Instant (preview) where routing is off
    Given an evaluator whose model is stored as "langwatch/instant-evals"
    And the judge router flag is off for my organization
    When its model picker is shown
    Then it reads "LangWatch Instant (preview)", not an unknown model
    And the stored id is left as it is

  @integration
  Scenario: A judge saved on the old id shows LangWatch Evals (preview) where routing is on
    Given an evaluator whose model is stored as "langwatch/instant-evals"
    And the judge router flag is on for my organization, so the judge is routed
    When its model picker is shown
    Then it reads "LangWatch Evals (preview)", the model that runs
    And the stored id is left as it is

  @integration
  Scenario: A judge on the LangWatch Evals (preview) id shows as LangWatch Instant (preview) where routing is off
    Given an evaluator whose model is stored as "langwatch/evals-preview"
    And the judge router flag is off for my organization, so the judge is not routed
    When its model picker is shown
    Then it reads "LangWatch Instant (preview)", never "Update needed"

  @integration
  Scenario: A judge on the LangWatch Instant (preview) id keeps its name where routing is on
    Given an evaluator whose model is stored as "langwatch/instant-preview"
    And the judge router flag is on for my organization
    When its model picker is shown
    Then it reads "LangWatch Instant (preview)", since that judge is never sent the llm_judge route

  @integration
  Scenario: The judge picker waits for the judge router flag before naming a model
    Given an evaluator whose model is stored as "langwatch/evals-preview"
    When its model picker is shown while the judge router flag is still loading
    Then a placeholder is shown, never "Update needed"

  # --- Planned: contract, once no release older than this one runs ---

  @unimplemented
  Scenario: Writes switch to the -preview ids
    Given no release older than the one that reads the -preview ids is running
    When Default models or an LLM judge saves a LangWatch model
    Then it stores "langwatch/instant-preview" or "langwatch/evals-preview"

  @unimplemented
  Scenario: An LLM judge may pick LangWatch Instant (preview) beside LangWatch Evals (preview) where routing is on
    Given writes store the -preview ids
    When I open an LLM judge's model picker with the judge router flag on
    Then "LangWatch Instant (preview)" and "LangWatch Evals (preview)" are both listed
    And a judge on LangWatch Instant (preview) is never sent the llm_judge route

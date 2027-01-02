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
  Scenario: A check chooses no model that may not answer where the provider is set up
    Given the flag is on for the organization
    And the project's OpenAI row names an address other than api.openai.com
    And the project's Azure OpenAI row names no deployment for a decision model
    And no decision model is set for Instant Evals and no other provider offers one
    When the project's pickable decision models are listed
    Then the Decisions API models are offered, marked as only for a pick by a person
    And a check that names no model asks the project's normal evaluator model instead
    And with a second provider that is fully set up, it asks that provider's decision model
    And a decision model already set for Instant Evals is still the one asked

  @unit
  Scenario: A provider is asked for once however many of its models the catalogue holds
    Given the flag is on for the organization
    And the project has an enabled Perplexity row with a key
    When the project's pickable decision models are listed
    Then both Perplexity models are offered
    And the Perplexity row is read once

  @unit
  Scenario: A retired decision model is not offered for a new pick
    Given the flag is on for the organization
    And the project has enabled TypeSafe and OpenRouter rows with keys
    When the project's pickable decision models are listed
    Then no model running Jev is offered
    And the OpenRouter models that are not retired are offered

  @unit
  Scenario: A judge already holding a retired decision model still runs
    Given the flag is on for the organization
    And the project's column holds TypeSafe's retired Jev model with a TypeSafe key
    When the column is resolved
    Then it runs on that model with the project's key

  @unit
  Scenario: The judge editor never shows a saved model it does not offer by its raw id
    Given a judge saved on a decision model the picker does not offer
    When the editor shows the decision model picker
    Then a LangWatch model reads by its product name
    And a model still offered but missing its key reads by its catalog name and "(needs a key)"
    And a retired or unknown model reads "Model no longer offered"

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
  Scenario: An own decision model's answer carries the size of a text it was given cut
    Given a text longer than the decision model's budget
    When an own decision model answers
    Then the judgement carries the size of the text before and after the cut, in estimated tokens
    And a text within the budget carries no such size

  @unit
  Scenario: A refused key is not retried and names the key as the reason
    When the provider answers 401
    Then the text is skipped as "classifier_key_invalid" after one attempt
    And the provider's error text is not read

  @unit
  Scenario: A dead Gemini key answered with a 400 names the key as the reason
    When the provider answers 400 with the machine reason "API_KEY_INVALID"
    Then the text is skipped as "classifier_key_invalid" after one attempt
    And the provider's error text is not read

  @unit
  Scenario: Any other 400 stays a failed read
    When the provider answers 400 with any other reason
    Then the text is skipped as "classifier_failed" after one attempt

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

  @unit
  Scenario: A transcript past 64k tokens is cut to fit and judged, never skipped for its length
    Given a conversation whose text runs past 64,000 tokens, its deciding reply last
    When an own decision model judges it
    Then one request is sent, within the text budget, keeping the first and the last turns
    And the verdict is read, with the text marked as truncated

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

  @unit
  Scenario: A run whose own decision model was not found for every row fails
    Given a run page whose own decision model's provider answered that the model or deployment does not exist, for every row
    When the page is judged
    Then the run fails with "instant_eval_decision_model_not_found"
    And nothing is written for that page, so no later page is sent
    But a page on LangWatch's judge with no classifier for every row is recorded as skips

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
  Scenario: Without LangWatch Instant (preview), the Instant Evals column reads Not set
    Given LangWatch's hosted model is neither released for my organization nor one switch away
    When I open Settings > Model Providers > Default models
    Then the Instant Evals column reads "Not set" where nothing is set, or where LangWatch Instant (preview) is pinned
    And it never reads "LangWatch Instant (preview)"
    And a picked own decision model still reads its own name

  @integration
  Scenario: Without LangWatch Instant (preview), the drawer offers only the project's own decision models
    Given LangWatch's hosted model is neither released for my organization nor one switch away
    And own decision models are on and my project has an OpenAI key
    When I edit the Instant Evals column
    Then "LangWatch Instant (preview)" is not listed
    And I can pick OpenAI's "Decisions API"
    And the column reads "Not set" while nothing is picked

  @integration
  Scenario: Without LangWatch Instant (preview), a config that pinned it reads Not set in the drawer
    Given LangWatch's hosted model is neither released for my organization nor one switch away
    And a config row pinned "LangWatch Instant (preview)" for the Instant Evals column before that
    When I edit that config row
    Then the Instant Evals column reads "Not set", as the table does
    And it never reads "LangWatch Instant (preview)"

  @integration
  Scenario: Without LangWatch Instant (preview), the drawer says why and how to turn it on
    Given a self-hosted install whose answer is not in the license, switched off, not connected, or off for the operator
    When I edit the Instant Evals column
    Then a line under the row says why LangWatch Instant (preview) is not offered and where to turn it on
    And for an install whose license lacks it the line asks for a license that includes it, not for an admin to activate it
    And no LangWatch Instant (preview) row is listed
    And where it is one switch away, or the answer is a word with us, no line is shown

  @unit
  Scenario: LangWatch Instant (preview) is offered where it is released or one switch away
    Given what the server answers about Instant Evals for my project
    Then LangWatch Instant (preview) is offered when LangWatch's hosted model is released
    And when my organization, or its admin, can switch Instant Evals on
    And not when the answer is a word with us or a self-hosted reason
    And while the answer is still loading it stays offered, so a released organization never sees it flicker

  @integration
  Scenario: The Instant Evals picker is wide enough to read LangWatch Instant (preview) whole
    Given the Instant Evals column is set to LangWatch Instant (preview)
    When I open the Default models drawer
    Then the picker's trigger shows the whole name, not "LangWatch Instant (..."
    # jsdom has no layout: the integration test guards the 340px container width only; the whole
    # name is proven by the browser screenshot in the PR.

  @integration
  Scenario: A project with no model provider does not see the empty Default models table flash while the offer loads
    Given my project has no model provider and no default model rule
    When I open Settings, Model providers and the offer is still loading
    Then the Default models table stays hidden until the answer arrives

  @integration
  Scenario: A project with no model provider still sees Default models where LangWatch Instant (preview) is offered
    Given my project has no model provider and no default model rule
    And LangWatch Instant (preview) is released for my organization or one switch away
    When I open Settings, Model providers
    Then the Default models table is shown, so I can see and change what runs Instant Evals
    But where LangWatch Instant (preview) is not offered, the empty table stays hidden

  @integration
  Scenario: A project with no model provider still sees Default models where only LangWatch Judge (preview) is offered
    Given my project has no model provider and no default model rule
    And LangWatch Instant (preview) is not offered, but the judge preview flag is on for my organization
    When I open Settings, Model providers
    Then the Default models table is shown, so I can see and change the Judge default

  @unit
  Scenario: A decision model is described in a line a picker can show whole
    When Gemini Decision 2 is listed in a picker
    Then it reads as Gemini Decision 1 does, with no release date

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
    And every row shows its provider icon, its title and a description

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

  @unit
  Scenario: LangWatch's own judge models are each listed with one line
    When a picker lists LangWatch's own models
    Then "LangWatch Instant (preview)" reads "Optimized for search and quick classification"
    And "LangWatch Evals (preview)" reads "Optimized for evals"
    And "LangWatch Judge (preview)" reads "Optimized for scenario judge"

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
    Then only "LangWatch Evals (preview)" is listed of LangWatch's models, described by its line
    And with the router flag off only "LangWatch Instant (preview)" is listed
    And either one saves the judge as "langwatch/instant-evals", the id the previous release reads

  @integration
  Scenario: An evaluator Instant Evals does not answer is offered no decision model
    Given LangWatch's hosted model is released for my project
    And my project has an own decision model
    When I open the model picker of an evaluator that Instant Evals does not answer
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
  # alone), langwatch/evals-preview (the judge router) and langwatch/judge-preview. Every id is
  # read. Default models and the online evaluation editor store the id picked; the evaluator drawer
  # still writes the earlier langwatch/instant-evals (ADR-182, 2026-11-23 and 2026-12-31).

  @unit
  Scenario: Picking LangWatch Instant (preview) by its id finds the hosted model
    When the decision model "langwatch/instant-preview" is looked up
    Then it is LangWatch's hosted "LangWatch Instant (preview)"
    And it is not an own decision model

  @unit
  Scenario: Picking LangWatch Evals (preview) by its id finds the hosted judge router
    When the decision model "langwatch/evals-preview" is looked up
    Then it is LangWatch's hosted "LangWatch Evals (preview)", described by its line
    And it is not an own decision model

  @unit
  Scenario: The earlier LangWatch model id still resolves to the renamed model
    Given a value stored as "langwatch/instant-evals"
    When the id is read
    Then it reads as "langwatch/instant-preview"
    And it still runs on LangWatch's hosted model, never an own key
    And the coming-soon ids "langwatch/search-preview" and "langwatch/scenario-judge-preview", never stored, are not decision models

  @unit
  Scenario: Saving a config stores the LangWatch model under the id it was sent with
    Given a Default models config that sends "langwatch/instant-preview" or "langwatch/instant-evals" for the Instant Evals column
    When it is saved, as a whole config or as one default
    Then the config stores that id
    And a config stored as "langwatch/instant-evals" keeps it when another column changes
    And an own decision model is stored as it was sent

  @unit
  Scenario: Either id of LangWatch Instant is stopped and charged alike
    Given a judge on "langwatch/instant-evals" and one on "langwatch/instant-preview"
    When LangWatch's hosted models are switched off for the organization
    Then neither calls the judge, and both say hosted models are off
    And once the free budget is spent both say so and nothing is charged
    And while there is budget each call records one priced spend of the same kind

  @integration
  Scenario: Default models names the earlier id LangWatch Instant (preview)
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

  # --- Planned: the evaluator drawer ---

  @unimplemented
  Scenario: The evaluator drawer writes the -preview ids
    When an LLM judge saved in the evaluator drawer picks a LangWatch model
    Then it stores "langwatch/instant-preview" or "langwatch/evals-preview"

  @unimplemented
  Scenario: An LLM judge may pick LangWatch Instant (preview) beside LangWatch Evals (preview) where routing is on
    Given the evaluator drawer writes the -preview ids
    When I open an LLM judge's model picker with the judge router flag on
    Then "LangWatch Instant (preview)" and "LangWatch Evals (preview)" are both listed
    And a judge on LangWatch Instant (preview) is never sent the llm_judge route

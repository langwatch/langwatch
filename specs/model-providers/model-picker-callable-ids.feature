Feature: Model pickers offer only ids a call can name
  As someone choosing a model for Langy, an evaluator or the playground
  I want every model the picker offers to answer a call
  So that picking a model never ends in a "model does not exist" 404 from the provider

  # The catalog is synced from a source that also lists prices and serving
  # modes. Two of its id shapes are not models a provider serves: the
  # batch-priced tier (`openai/gpt-6-sol:batch`) and the tiered pro mode
  # (`openai/gpt-6-sol-pro`), which OpenAI exposes as `reasoning.mode: pro` on
  # the base model. Both answered 404 model_not_found on the real OpenAI API.

  @unit
  Scenario: A batch-priced tier is not offered
    Given the catalog carries GPT-6 Sol and its batch-priced tier
    When the model picker options are built
    Then GPT-6 Sol is offered
    And the batch-priced tier is not

  @unit
  Scenario: A tiered pro serving mode OpenAI does not serve is not offered
    Given the catalog carries GPT-6 Sol Pro and GPT-5.5 Pro
    When the model picker options are built
    Then GPT-6 Sol Pro is not offered
    And GPT-5.5 Pro, which OpenAI serves under that id, is offered

  # A provider shuts a model down on a day it names on its own deprecations page,
  # and every call after that answers 404. The catalogue has no such date from its
  # source, so the dates are data beside it, one line per provider and model. The
  # model's price stays: old traces are still costed by it. A model Google answers
  # with a newer one instead of a 404 is not on the list.

  @unit
  Scenario: A model its provider shut down is not offered
    Given OpenAI shut GPT-5 down on 11 December 2026
    When the model picker options are built after that day
    Then GPT-5 is not offered by any OpenAI picker or suggestion
    And its price is still in the catalogue

  @unit
  Scenario: A model with an announced shutdown date is offered until that day
    Given a provider announced the day it shuts a model down
    When the date is read the day before and on the day itself
    Then the model is still offered the day before
    And it is not offered on the day itself

  @unit
  Scenario: Only the provider that shut a model down stops offering it
    Given Anthropic shut Claude Sonnet 4.5 down and Amazon Bedrock still serves it
    When each provider's id for it is checked
    Then Anthropic's is shut down
    And Bedrock's is not

  @unit
  Scenario: Every shutdown date names a catalogue model
    When the shutdown dates are read
    Then each one names a model in the catalogue

  @unit
  Scenario: A model that left the catalogue keeps its shutdown date
    Given GPT-3.5 Turbo left the catalogue and OpenAI shut it down on 23 October 2026
    When the shutdown dates of the models that left are read
    Then something saved on it can say "GPT-3.5 Turbo shut down on 23 October 2026. Pick another model."
    And neither the catalogue nor any picker offers a model that left

  @unit
  Scenario: No alias or built-in fallback resolves to a model that was shut down
    When the latest aliases, the tier suggestions and the built-in fallback are resolved
    Then none of them names a model its provider shut down

  @integration
  Scenario: A saved model that was shut down stays in its picker, marked
    Given an evaluator saved on GPT-5 before OpenAI shut it down
    When its model picker is shown
    Then it still names GPT-5, marked "Model no longer offered"
    And the reason says when OpenAI shut it down
    And nothing changes the saved model

  # A model that shuts down within 30 days still answers, so nothing is refused. The
  # pickers and the evaluation list say the day, from the same dates.

  @unit
  Scenario: A model is announced from 30 days before its shutdown date
    Given OpenAI shuts GPT-4.1 mini down on 14 January 2027
    When the notice for it is read 31 days before, 30 days before and on the day itself
    Then nothing is said 31 days before
    And 30 days before it reads "GPT-4.1 Mini shuts down on 14 January 2027. Pick another model before then."
    And on the day itself it reads as shut down

  @integration
  Scenario: A picker says which day a model shuts down
    Given it is 23 December 2026
    When a model picker saved on GPT-4.1 mini is shown
    Then the line under it says "GPT-4.1 Mini shuts down on 14 January 2027. Pick another model before then."
    And its row in the list says "Shuts down 14 January 2027"
    And a compact picker, or a prompt that shows GPT-4.1 mini, marks it and says so on hover
    And a model with no shutdown date says nothing
    And a GPT-4.1 mini an admin added as a custom model says nothing
    But it says the day when that custom provider is switched off and OpenAI is on
    And it says nothing while the providers are still loading

  @integration
  Scenario: A default model that was shut down is marked in the Default models table
    Given the organization's Default model is GPT-5 on OpenAI
    When the Default models table is shown
    Then GPT-5 is marked "Model no longer offered"
    And it is not marked where an admin added GPT-5 as a custom model

  @integration
  Scenario: Another project's custom model does not unmark a default that was shut down
    Given the organization's Default model is GPT-5 on OpenAI
    And one project added GPT-5 as a custom model on its own provider
    When the Default models table is shown
    Then the organization's GPT-5 is marked "Model no longer offered"

  @unit
  Scenario: A virtual key's provider does not count a model that was shut down
    Given an OpenAI provider that lists GPT-5 and GPT-6 Luna
    When the providers a virtual key can use are resolved
    Then the provider counts one model
    And the key's example call does not name GPT-5

  @unit
  Scenario: A virtual key's example call names a model still offered when the provider lists none
    Given providers that list no models, Azure among them
    When the providers a virtual key can use are resolved
    Then no example call names a model its vendor has shut down

  @integration
  Scenario: A new virtual key cannot be limited to a model that was shut down
    Given an OpenAI provider that lists GPT-5 and GPT-6 Luna
    When the models of that provider are opened on a key with no model limit
    Then GPT-6 Luna is listed
    And GPT-5 is not

  @integration
  Scenario: A virtual key already limited to a model that was shut down can drop it
    Given a virtual key limited to GPT-5 before OpenAI shut it down
    When the models of its OpenAI provider are opened
    Then GPT-5 is listed and ticked
    And unticking it takes it off the key

  @unit
  Scenario: A custom model an admin added is offered whatever its shutdown date
    Given an admin added GPT-5 as a custom model, served by their own endpoint
    When the model picker options are built
    Then it is offered

  # Langy calls OpenAI models on the Responses API, streamed, at a medium
  # reasoning effort. OpenAI answers 400 unsupported_value when a model does not
  # take that effort: GPT-5 Pro takes only high. Probed on the real API: GPT-5.2
  # Pro, GPT-5.4 Pro, GPT-5.5 Pro, o3 Pro and GPT-5.3 Codex all answer a
  # medium-effort streamed call, so they stay. OpenAI has since shut GPT-5 Pro
  # and o3 Pro down.

  @unit
  Scenario: A model that refuses Langy's reasoning effort is not offered to Langy
    Given an OpenAI provider and the catalogue's GPT-5 Pro, which takes only a high effort
    When Langy's model picker options are built
    Then GPT-5 Pro is not offered and cannot be the Langy default
    And GPT-5.2 Pro, GPT-5.4 Pro and GPT-5.5 Pro are offered
    And a surface with no fixed effort does not refuse GPT-5 Pro

  # The catalogue lists what a provider has ever priced, not what this credential
  # can call: on an OpenAI-only key about half its ids answered 404 (retired,
  # never on the API) or were refused by a chat call (audio, realtime, image).
  # So the picker also asks the provider's own models route and offers only the
  # catalogue ids that list carries. Any failure to ask keeps the catalogue.

  @unit
  Scenario: A catalogue model the provider's own list does not carry is not offered
    Given an OpenAI provider whose model list answers GPT-4.1 and GPT-6 Sol
    When the chat picker options are built
    Then GPT-4.1 and GPT-6 Sol are offered
    And GPT-OSS 120B, which the list does not carry, is not

  @unit
  Scenario: The catalogue is offered when the provider's list is not known
    Given an OpenAI provider whose model list could not be fetched
    When the chat picker options are built
    Then every OpenAI chat model of the catalogue is offered

  @unit
  Scenario: A list that shares no id with the catalogue is ignored
    Given a provider whose model list names only aliases the catalogue does not know
    When the chat picker options are built
    Then the provider's catalogue models are offered as before

  @unit
  Scenario: Custom models are offered whatever the provider's list says
    Given an OpenAI provider with the custom model "my-finetune" and a model list without it
    When the chat picker options are built
    Then "my-finetune" is offered

  @unit
  Scenario: A custom model of a switched-off provider is not offered
    Given an OpenAI provider that is on, and a switched-off one with the custom model "my-finetune"
    When the chat picker options are built
    Then "my-finetune" is not offered

  @unit
  Scenario: Audio, realtime, image and deep research models are not offered for chat
    Given the catalogue carries GPT Audio, GPT Realtime, GPT-5 Image and o3 Deep Research
    When the chat picker options are built
    Then none of them is offered
    And the OpenRouter auto router is still offered

  @unit
  Scenario: The model list is read from the OpenAI, Anthropic and Gemini answer shapes
    Given a models answer in the OpenAI, the Anthropic or the Gemini shape
    When the provider's model list is read
    Then the bare model ids are returned, Gemini's "models/" prefix removed
    And Anthropic and Gemini are asked for the whole list in one page

  @unit
  Scenario: A provider that cannot be asked answers no list
    Given an Azure, a Bedrock or a masked-key provider
    When its model list is asked for
    Then no request leaves and no list is returned

  @unit
  Scenario: A known list is answered from the cache and asked again once it is old
    Given a provider whose model list was fetched more than six hours ago
    When the picker reads the provider list
    Then the held list is answered at once
    And the provider is asked again in the background

  @unit
  Scenario: A provider that does not answer is not asked on every read
    Given a provider whose model list request failed a minute ago
    When the picker reads the provider list again
    Then the catalogue is offered and the provider is not asked again

  @unit
  Scenario: A slow first listing does not hold the picker
    Given a provider whose model list takes longer than the picker waits
    When the picker reads the provider list
    Then the provider list answers without that provider's list
    And the list is held for the next read once it arrives

  @unit
  Scenario: Saving a provider asks its model list again
    Given an OpenAI provider whose model list is held
    When the provider is saved
    Then its model list is asked again

  @unit
  Scenario: The provider list the pickers read carries each provider's served models
    Given a project with an OpenAI provider whose model list answers GPT-6 Sol
    When the browser lists the project's providers
    Then the OpenAI entry carries GPT-6 Sol as a served model

  @integration
  Scenario: A provider's model list is held in Redis for every replica
    Given one replica saved the model list of a credential
    When another replica reads the listing for that credential
    Then it reads the same ids

Feature: A judge call answers a parsed verdict with the tokens it used and what it cost
  An online evaluation judges a trace with a model (ADR-236). The evaluation module asks
  model-provider for one structured answer through `ModelProviderApi.judgeStructured`: the
  messages as content parts (text, image, audio), the schema the verdict must satisfy, the
  feature asking and, when the evaluator names one, the model. The answer is the parsed object,
  the token usage the provider reported, the resolved model and the cost in USD, priced by the
  project's own cost rules ahead of the catalogue. Media bytes arrive already resolved; this
  operation never reads storage. The call is metered to the spend ledger like every other
  platform call (ADR-193).

  Background:
    Given a project whose provider serves the judge model

  @unit
  Scenario: A judge call answers the parsed object, its usage, its model and its catalogue cost
    Given the catalogue prices the judge model per input and output token
    When the evaluation module asks for a verdict on a text message
    Then the answer carries the verdict parsed by the schema
    And the usage carries the uncached input, cache read, cache write, output and reasoning tokens
    And the answer names the model that ran
    And the cost is the catalogue price of that usage

  @integration
  Scenario: A project's own cost rule prices the judge call ahead of the catalogue
    Given the project stores a cost rule that matches the judge model
    When the evaluation module asks for a verdict
    Then the cost is priced at the project's rule, not the catalogue's

  @unit
  Scenario: A judge on a server without the NLP service is refused with the reason
    Given a self-hosted server that names no NLP service
    When the evaluation module asks for a verdict
    Then the call is refused before any model call, as an evaluator configuration error
    And the refusal says the NLP service is needed
    And a judge on a Codex model still answers, as its call does not use the NLP service

  @unit
  Scenario: Project cost rules that cannot be read leave the call unpriced, not catalogue priced
    Given the project's stored cost rules cannot be read
    When the evaluation module asks for a verdict
    Then the answer carries the verdict and a null cost

  @unit
  Scenario: A schema that transforms its input answers the transformed verdict once
    Given a schema that doubles the score the model answers
    When the model answers a score of 5
    Then the verdict carries a score of 10, not 20 and not a refusal

  @unit
  Scenario: Image and audio parts reach the model as content parts
    Given a judge model the catalogue lists as reading images and audio
    When the evaluation module asks for a verdict on a message with text, an image and an audio clip
    Then the model receives the text, the image and the audio as separate parts of one message

  @unit
  Scenario: Media sent to a model the catalogue lists as text only is refused before the call
    Given a judge model the catalogue lists as reading neither images nor audio
    When the evaluation module asks for a verdict on a message with an image
    Then the call is refused as model_input_unsupported naming the model and the image kind
    And the provider is never called

  @unit
  Scenario: Audio the model call cannot carry is refused before the call
    Given a judge model the catalogue lists as reading audio
    When the evaluation module asks for a verdict on a message with an ogg audio clip
    Then the call is refused as model_input_unsupported naming the audio kind and the ogg media type
    And the provider is never called

  @unit
  Scenario: A judge model the catalogue does not price answers no cost rather than zero
    Given a judge model no catalogue rate and no project rule prices
    When the evaluation module asks for a verdict
    Then the answer carries its usage and a null cost

  @unit
  Scenario: The evaluator's own model runs instead of the feature's default
    When the evaluation module asks for a verdict naming a model
    Then that model is resolved for the project, not the feature's default

  @unit
  Scenario: An answer that does not satisfy the schema is refused as a failed AI call
    Given the model answers an object the schema rejects
    When the evaluation module asks for a verdict
    Then the call is refused as ai_call_failed, not retryable: a retry would ask the model again for the same answer
    And the refusal says the judge returned no verdict and names each field the answer broke, never its values
    Given the model answers prose and never calls the verdict tool
    When the evaluation module asks for a verdict
    Then the call is refused as ai_call_failed, not retryable

  @unit
  Scenario: A judge call refused for its verdict still says what it cost
    Given the model answers without a verdict, with one the schema rejects, or cut short
    When the evaluation module asks for a verdict, by tool or by JSON
    Then the refusal carries the cost of the call, the same as a valid verdict's
    And the refusal's response body does not

  @unit
  Scenario: The verdict schema reaches the model as a forced tool call
    When the evaluation module asks for a verdict with its schema
    Then the model is offered one verdict tool whose arguments are that schema
    And the model is required to call it

  @unit
  Scenario: A Claude judge that refuses a forced tool is asked to call it instead
    Given a judge model on Claude Opus 5.5, Sonnet 5.5 or a later release of either, on Anthropic or Bedrock
    When the evaluation module asks for a verdict
    Then the model is offered the verdict tool without being required to call it
    And the system turn ends by telling the model to answer only by calling that tool
    And Claude Haiku 5.5 and the releases before Opus 5.5 are still required to call it

  @unit
  Scenario: An OpenAI or Azure judge that cannot stop reasoning answers JSON of the verdict's schema
    Given a judge model on OpenAI, on Azure or named as OpenAI's on a custom endpoint, whose catalogue entry takes a reasoning effort but not effort none
    When the evaluation module asks for a verdict
    Then the call carries the verdict's JSON schema as its response format and no tool
    And the answer is the verdict parsed by the schema, with its usage and cost
    And an answer the schema rejects is refused as ai_call_failed, not retryable, and still names no value

  @unit
  Scenario: A judge whose deployment name hides a reasoning model still answers
    Given a judge model on a deployment or alias the customer named, which the catalogue does not know
    When the provider refuses the verdict tool because the model reasons
    Then the call is sent once more with the verdict's JSON schema as its response format and no tool
    And the verdict carries the usage and cost of the call that answered; the refused one used no tokens
    And any other refusal is not asked again

  @unit
  Scenario: A judge whose model takes only its default temperature is asked again at 1
    Given an evaluator with a saved temperature and a model the catalogue does not know
    When the provider refuses the temperature because the model takes only the default one
    Then the call is sent once more with temperature 1 and its verdict is the answer
    And any other refusal, or a refusal at temperature 1, is not asked again
    And the log names the model and nothing of the request

  @unit
  Scenario: A model that refused a temperature is asked at 1 from then on
    Given a model that refused a project's saved temperature once
    When the project judges with that model again
    Then the call is sent once, with temperature 1
    And another project's calls to a model of the same name still send their own temperature first
    And only the last 1000 refusals are remembered

  @unit
  Scenario: An answer that is cut short or filtered is not asked for again
    Given a judge model that answers part of a verdict and stops at its output limit, or is stopped by the provider's content filter
    When the evaluation module asks for a verdict, by tool or by JSON
    Then the call is refused as ai_call_failed, not retryable, after one attempt
    And the refusal says whether the answer was cut short or filtered, and names the model that ran

  @unit
  Scenario: A deterministic judge call runs at temperature 0 on a model that accepts one
    Given a judge model whose catalogue entry lists temperature
    When a caller asks for a deterministic verdict
    Then the model call carries temperature 0, so the same input gets the same verdict

  @unit
  Scenario: A deterministic judge call on a model that refuses or may refuse a temperature sends none
    Given a judge model whose catalogue entry does not list temperature, or a model the catalogue does not know
    When a caller asks for a deterministic verdict
    Then the model call carries no temperature, so the provider does not refuse the call

  @unit
  Scenario: A deterministic judge call on a Bedrock or Azure id reads the catalogue entry of the model it serves
    Given a judge model named by a Bedrock inference profile, an Azure deployment or a custom endpoint after a catalogued model
    When a caller asks for a deterministic verdict
    Then the model call carries temperature 0 when that model's entry lists temperature
    And carries none when the entry does not list it

  @unit
  Scenario: An OpenAI or Azure judge on a reasoning model turns reasoning off for the verdict tool
    Given a judge model on OpenAI, on Azure or named as OpenAI's on a custom endpoint, whose catalogue entry says reasoning can be turned off
    When the evaluation module asks for a verdict
    Then the chat completions call carries reasoning effort none, since those models refuse function tools with any other effort
    And a model without that reasoning entry, one on Bedrock or a gpt-oss model, carries no reasoning effort
    And an OpenAI judge asking for prompt caching still sends its prompt cache key

  @unit
  Scenario: An OpenAI judge that always reasons takes the effort the caller names
    Given a judge model on OpenAI whose catalogue entry says reasoning cannot be turned off
    When a caller asks for a verdict with a reasoning effort the entry lists
    Then the call carries that effort
    And an effort the entry does not list is left out
    And a model that can turn reasoning off still gets effort none

  @unit
  Scenario: Media sent to an Azure deployment is left to the provider
    Given a judge model named by an Azure deployment, whose name the customer chose
    When the messages carry an image
    Then the call reaches the provider, since a deployment named gpt-4 may serve a vision model

  @unit
  Scenario: Media sent to a Bedrock profile of a text-only model is refused before the call
    Given a judge model named by a Bedrock inference profile of a model the catalogue lists as text only
    When the messages carry an image
    Then the judge refuses with model_input_unsupported naming the image
    And the provider is never called

  @unit
  Scenario: A Nova judge on Bedrock is priced from the catalogue
    Given a judge model named by a Bedrock inference profile of an Amazon Nova model
    When the evaluation module asks for a verdict
    Then the answer carries the cost the catalogue's Nova rate gives

  @unit
  Scenario: A temperature the catalogue says the model refuses is left out of the call
    Given a judge model whose catalogue entry does not list temperature
    When a caller asks for a verdict at temperature 0
    Then the model call carries no temperature
    And a model the catalogue does not know still gets the caller's temperature

  @unit
  Scenario: A caller's label enum and deadline reach the model call
    Given a verdict schema whose label is one of "solved" or "unsolved"
    When the evaluation module asks for a verdict with a deadline
    Then the verdict tool sent lists the labels as an enum
    And the model call carries an abort signal for the deadline
    And an answer with a label outside them is refused as ai_call_failed

  @unit
  Scenario: A provider failure is refused as a failed AI call and a missing model keeps its own refusal
    When the provider fails the judge call
    Then the call is refused as ai_call_failed
    When the project has no model configured for the feature
    Then the call is refused as model_not_configured

  @unit
  Scenario: A caller's signal stops the judge call
    Given a judge call still waiting on the provider
    When the caller's own signal aborts
    Then the provider call is aborted with it

  # --- Prompt caching (ADR-249) ---


  @unit
  Scenario: A Claude judge asking for an hour-long cache ends its stable prefix in an hour-long marker
    Given a judge call on a Claude model that asks for prompt caching for an hour
    And its user turn marks the stable context part as the end of the cached prefix
    When the call runs
    Then it takes nlpgo's Messages route
    And the marked part carries an hour-long cache marker
    And no other part and not the system turn carries one

  @unit
  Scenario: A five-minute cache lifetime marks the stable prefix for five minutes
    Given a judge call on a Claude model that asks for prompt caching for five minutes
    When the call runs
    Then the marked part carries a five-minute cache marker

  @unit
  Scenario: With no stable part the marker sits at the end of the system turn
    Given a judge call on a Claude model that asks for prompt caching for an hour
    And no part of it is marked
    When the call runs
    Then the system turn carries the hour-long cache marker

  @unit
  Scenario: An OpenAI judge asking for prompt caching sends its prompt cache key
    Given a judge call on an OpenAI model that asks for prompt caching with a key
    When the call runs
    Then the request carries the key as prompt_cache_key
    And a key longer than 64 characters is sent as its 64 character digest
    And no part carries an Anthropic cache marker

  @unit
  Scenario: An OpenAI judge on a model that bills cache writes marks its stable part
    Given a judge call with a stable part and a cache lifetime
    When it runs on an OpenAI model whose catalogue entry has a cache write price
    Then the stable part alone carries an explicit prompt cache breakpoint
    But the same call without a lifetime, or on an older OpenAI model, carries none

  @unit
  Scenario: Cache writes on the chat route are not counted as cache reads
    Given a gateway answer whose cached tokens are 262 read and 6000 written
    When the call's usage is read, from an answer or a stream
    Then 262 tokens count as read from the cache and 6000 as written to it

  @unit
  Scenario: A call with no cache lifetime sends no cache marker and stays on the chat route
    Given a judge call on a Claude model that asks for prompt caching with a key and no lifetime
    When the call runs
    Then it does not ask for the Messages route
    And no turn carries a cache marker

  @unit
  Scenario: Only Claude on Anthropic or Bedrock takes the Messages route
    Given models on Anthropic, Bedrock, Vertex and OpenAI
    When a judge call with a cache lifetime resolves each
    Then only Claude on Anthropic or Bedrock is sent to nlpgo's messages route, with its credential headers
    And the cache write the provider reports is read back

  @unit
  Scenario: A judge on the project's own Vertex AI prices its cached tokens at the cached rate
    Given Gemini or Claude on the project's own Vertex AI answers a judge call
    When it reports 10000 prompt tokens of which 8000 were read from its cache
    Then the 8000 cost the model's cache read rate and are left out of the fresh input
    And an answer with no cached count costs the full input rate

  @unit
  Scenario: Cache writes and reads are priced apart, writes at the rate of their lifetime
    Given a Claude judge call that wrote and read the prompt cache
    When it is priced
    Then the uncached input, the cache reads and the cache writes are each priced at their own rate
    And hour-long writes are priced at the hour-long write rate, five-minute writes at the default write rate

  @unit
  Scenario: Audio a judge listened to is priced at the model's audio rate
    Given a judge model whose audio input has a rate of its own
    When the provider's usage counts part of the prompt as audio
    Then the audio tokens are priced at the audio rate and the rest at the input rate
    And the spend row counts the audio tokens apart, for the same price

  @unit
  Scenario: Cache writes are priced at the lifetime the provider reported
    Given a Claude judge call that asked for an hour-long cache
    When the provider's usage breakdown reports five-minute writes
    Then the writes are priced at the default write rate
    When it reports hour-long writes
    Then those are priced at the hour-long write rate
    When there is no breakdown
    Then no write is priced at the hour-long rate

  @unit @regression
  Scenario: A judge call priced by the project's own cost rule is charged to the ledger at that price
    Given the project stores a cost rule for a judge model the catalogue does not list
    And the judge model runs on the project's own provider account
    When the evaluation module asks for a verdict
    Then the call's spend row carries the project's price
    And that price is the run's cost, to the nano-dollar

  @unit @regression
  Scenario: A judge call on a provider LangWatch supplies keeps the catalogue price
    Given the project stores a cost rule for the judge model
    And LangWatch supplies the provider's credentials
    When the execution handle is asked for the judge model
    Then the spend row is left to the catalogue price and the run's cost ignores the project's rule

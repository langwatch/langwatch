Feature: Gateway System One endpoint, TypeSafe Jev through a virtual key
  As LangWatch calling TypeSafe's Jev decision model for its own features
  I want the gateway to serve POST /v1/systemone with a virtual key
  So that every Jev call gets the key's rate limits, budgets, spend record and trace
  And the TypeSafe key itself lives in one encrypted model provider, never in an app secret

  # Jev's System One wire: a JSON body with a model, a `state` text and named
  # questions, answered with probabilities. The gateway relays it as a plain
  # passthrough: it reads only the model, swaps the virtual key for the
  # provider key and reads usage off the answer. It judges nothing itself.
  # Microsoft's decision models on Azure answer the same wire (last scenarios).
  # Non-streaming only. ADR-223 v19 is the first caller (the sign-up judge).

  Background:
    Given the gateway is running with a control plane
    And a virtual key "vk-lw-test" bound to a project with a TypeSafe provider configured

  @unit
  Scenario: A TypeSafe provider reaches the gateway's config for a key that can reach it
    Given the organization holds an OpenAI provider, a TypeSafe provider and another decision provider
    When the control plane builds the provider chain for a virtual key that reaches all three
    Then the chain holds the OpenAI and TypeSafe providers
    And no decision provider the gateway does not relay

  @unit
  Scenario: A System One call is relayed and metered
    When the client POSTs /v1/systemone with model "typesafe/jev-1.14.0", a state and a question
    Then the provider receives the body at /v1/systemone with the bare model "jev-1.14.0"
    And the provider receives the TypeSafe API key, never the virtual key
    And the response is 200 with the provider's answer bytes unchanged
    And the spend record carries the usage input_tokens and output_tokens the provider reported

  @unit
  Scenario: A key's alias names the pinned Jev version
    Given the virtual key aliases "sign-up-screening" to "typesafe/jev-1.14.0"
    When the client POSTs /v1/systemone with model "sign-up-screening"
    Then the provider receives the body with the model "jev-1.14.0"

  @unit
  Scenario: The provider's base URL decides where a System One call goes
    Given the TypeSafe provider has a base URL, written with or without a trailing /v1
    When the client POSTs /v1/systemone
    Then the provider at that base URL receives the call at /v1/systemone

  @unit
  Scenario: An exhausted budget blocks a System One call before the provider
    Given the virtual key's budget is exhausted
    When the client POSTs /v1/systemone
    Then the response is 402 with error type "budget_exceeded"
    And the provider is never called

  @unit
  Scenario: A key past its rate limit is refused before the provider
    Given the virtual key is past its requests-per-minute limit
    When the client POSTs /v1/systemone
    Then the response is 429
    And the provider is never called

  @unit
  Scenario: A provider error on a System One call keeps its status
    Given the provider answers /v1/systemone with 401
    When the client POSTs /v1/systemone
    Then the response is an error with the provider's status, never 200
    And no usage is recorded as confirmed spend

  @unit
  Scenario: A System One call on a key without a TypeSafe or Azure provider is refused
    Given the virtual key holds only an OpenAI provider
    When the client POSTs /v1/systemone
    Then the request is refused with an error naming "typesafe" and "azure" as the providers the route needs
    And no provider is called

  @unit
  Scenario: A TypeSafe credential serves no other route
    Given the virtual key holds only a TypeSafe provider
    When the client POSTs /v1/chat/completions naming "typesafe/jev-1.14.0"
    Then the request is refused as a bad request with error type "model_provider_not_bound"
    And the error names POST /v1/systemone as the only route the provider serves
    And no provider is called

  @unit
  Scenario: A chat call on a key holding TypeSafe and another provider goes to the other provider
    Given the virtual key holds a TypeSafe provider and an OpenAI provider
    When the client POSTs /v1/chat/completions naming a model with no provider prefix
    Then the OpenAI provider serves it and TypeSafe is never called

  @unit
  Scenario: A key holding TypeSafe beside a chat provider lists and offers only the chat provider
    Given the virtual key holds a TypeSafe provider and an OpenAI provider
    When the client asks GET /v1/models, or a chat route refuses a provider the key lacks
    Then a bare allowed model is attributed to OpenAI and discovery never asks TypeSafe
    And the refusal offers "openai" and never "typesafe"

  @unit
  Scenario: A chat call naming the TypeSafe provider is pointed at its own route
    Given the virtual key holds a TypeSafe provider and an OpenAI provider
    When the client POSTs /v1/chat/completions naming "typesafe/jev-1.14.0" or a TypeSafe routing handle
    Then it is refused with "model_provider_not_bound", naming "POST /v1/systemone" as TypeSafe's only route
    And the refusal never says the key has no TypeSafe credential, and still offers "openai"
    But a key with no TypeSafe provider is told TypeSafe is not reachable, never sent to "/v1/systemone"

  @unit
  Scenario: A key's model list offers the alias that pins its Jev version
    Given the virtual key holds only a TypeSafe provider
    And it aliases "sign-up-screening" to "typesafe/jev-1.14.0" and allows only that model
    When the client asks GET /v1/models
    Then the list holds "sign-up-screening"

  @unit
  Scenario: A System One call never follows a redirect
    Given the TypeSafe endpoint answers with a redirect to another host
    When the client POSTs /v1/systemone
    Then the call fails without reaching the other host, so the provider key never travels there

  @unit
  Scenario: A TypeSafe endpoint the egress policy refuses is never called
    Given the gateway refuses local addresses and the TypeSafe base URL is a local address
    When the client POSTs /v1/systemone
    Then the request is refused and the endpoint is never called

  @unit
  Scenario: A rate-limited TypeSafe answer keeps its status and Retry-After
    Given the provider answers /v1/systemone with 429 and a Retry-After
    When the client POSTs /v1/systemone
    Then the response is 429 with that Retry-After

  @unit
  Scenario: A System One call naming a model the key does not allow is refused
    Given the virtual key allows only "typesafe/jev-1.14.0"
    When the client POSTs /v1/systemone with model "typesafe/jev-latest"
    Then the response is 400 with error type "model_not_allowed"
    And no provider is called

  @unit
  Scenario: A System One call naming a model no alias resolves is refused before the provider
    Given the virtual key aliases "sign-up-screening" to "typesafe/jev-1.14.0"
    And its TypeSafe provider declares no models
    When the client POSTs /v1/systemone with model "sign-up-screenin" or the bare "jev-1.14.0"
    Then the response is 400 with error type "model_not_recognized"
    And the provider is never called

  @unit
  Scenario: An alias whose target carries no provider prefix is relayed
    Given the virtual key aliases "sign-up-screening" to the bare "jev-1.14.0"
    And its TypeSafe provider declares no models
    When the client POSTs /v1/systemone with model "sign-up-screening"
    Then the provider receives the body with the model "jev-1.14.0"

  @unit
  Scenario: A bare model the TypeSafe provider declares is relayed
    Given the TypeSafe provider declares the model "jev-1.14.0"
    When the client POSTs /v1/systemone with model "jev-1.14.0"
    Then the provider receives the body with the model "jev-1.14.0"

  @unit
  Scenario: A System One call with no model is refused
    When the client POSTs /v1/systemone with no "model" field
    Then the response is 400 naming POST /v1/systemone and the missing "model" field

  @unit
  Scenario: A System One span carries usage and cost but no state, questions or answers
    When a System One call completes
    Then the customer trace span carries the model, provider, token usage and cost
    And it carries neither the state, the questions nor the answers

  @unit
  Scenario: The pinned Jev version is priced, so a budget counts its calls
    Given a confirmed System One call of 1,000,000 input tokens on "jev-1.14.0"
    When the spend is rated against the model registry
    Then it costs 0.042 USD
    And no "spend rated at zero" fault is raised

  # Microsoft's decision models on an Azure AI resource. The route takes no
  # api-version; the deployment name goes in the body's model field and the
  # resource key in the api-key header. Every rule above holds here too.

  @unit
  Scenario: A System One call on an Azure credential goes to the resource's Microsoft models route
    Given the virtual key holds an Azure provider with a decision model deployed as "decision-1.1"
    When the client POSTs /v1/systemone with model "azure/decision-1.1", a state and a question
    Then the resource receives the body at /providers/microsoft/v1/systemone with the model "decision-1.1"
    And it receives the resource key in the api-key header, never the virtual key, and no api-version
    And the response is 200 with the resource's answer bytes unchanged
    And the spend record carries the usage input_tokens and output_tokens the resource reported

  @unit
  Scenario: An Azure deployment named apart from the decision model is what the resource is asked for
    Given the Azure provider maps "Microsoft-Decision-1.1" to the deployment "decider-eu"
    When the client POSTs /v1/systemone with model "azure/Microsoft-Decision-1.1"
    Then the resource receives the body with the model "decider-eu"
    And the spend record names "Microsoft-Decision-1.1"

  @unit
  Scenario: Any host of an Azure resource reaches the one that serves Microsoft's models
    Given an Azure endpoint on openai.azure.com, cognitiveservices.azure.com or services.ai.azure.com, with or without a copied path
    When the client POSTs /v1/systemone
    Then the call goes to that resource on services.ai.azure.com
    But an endpoint on any other host keeps its own host, path and query, with the route added to its path

  @unit
  Scenario: A System One call never reaches an Azure hostname bound to a private endpoint
    Given an Azure endpoint on openai.azure.com, and the same resource's services.ai.azure.com hostname bound to a private endpoint
    When the client POSTs /v1/systemone
    Then the request is refused as a bad request naming the bound hostname
    And the hostname is never resolved and no provider is called

  @unit
  Scenario: An Azure error on a System One call keeps its status
    Given the resource answers with 401, 404 or 429
    When the client POSTs /v1/systemone
    Then the response is that status with Azure's own error
    And no usage is recorded as confirmed spend

  @unit
  Scenario: An Azure credential missing its key or endpoint is refused before a call
    Given the Azure provider has no key, or no endpoint
    When the client POSTs /v1/systemone
    Then the response is 400 with error type "provider_config_invalid"
    And no provider is called

  @unit
  Scenario: A provider prefix pins a System One call when the key holds both TypeSafe and Azure
    Given the virtual key holds a TypeSafe provider and an Azure provider
    When the client POSTs /v1/systemone naming "azure/decision-1.1" or "typesafe/jev-1.14.0"
    Then only the named provider is called

  @unit
  Scenario: Microsoft's decision model on Azure is priced, so a budget counts its calls
    Given a confirmed System One call of 1,000,000 input tokens on "decision-1.1" or "Microsoft-Decision-1.1"
    When the spend is rated against the model registry
    Then it costs 0.05 USD, and output tokens cost nothing
    And no "spend rated at zero" fault is raised

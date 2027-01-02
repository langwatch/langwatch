Feature: Gateway Decisions endpoint, OpenAI Decisions API through a virtual key
  As a developer asking a model typed questions about an input
  I want the gateway to serve POST /v1/decisions with a virtual key
  So that decision calls get the same budgets, spend and tracing as /v1/embeddings
  And so pointing an OpenAI client's base URL at the gateway is all a caller changes

  # Bifrost has no typed Decisions request, so the body goes through its OpenAI
  # passthrough lane. The provider's base URL decides the region: an empty one
  # means api.openai.com, https://eu.api.openai.com (with or without /v1) means
  # the EU endpoint. An Azure OpenAI credential serves the same wire at the
  # resource's /openai/v1/decisions (rule below). Non-streaming only.

  Background:
    Given the gateway is running with a control plane
    And a virtual key "vk-lw-test" bound to a project with an OpenAI provider configured

  @unit
  Scenario: A decisions call is relayed and metered
    When the client POSTs /v1/decisions with model "openai/gpt-6-luna", an input and typed questions
    Then the provider receives the body at /v1/decisions with the resolved model "gpt-6-luna"
    And the provider receives the provider API key, never the virtual key
    And the response is 200 with the provider's answer bytes unchanged
    And the spend record carries the usage input_tokens and output_tokens the provider reported
    And cached input tokens the provider states apart are recorded as cache reads

  @unit
  Scenario: A decisions call attributes spend to its safety_identifier
    When the client POSTs /v1/decisions with "safety_identifier" set and no end-user header
    Then the spend record names that identifier as the end user
    And an X-LangWatch-End-User-Id header still wins over the body field

  @unit
  Scenario: The provider's base URL decides where a decisions call goes
    Given the OpenAI provider has a base URL, written with or without a trailing /v1
    When the client POSTs /v1/decisions
    Then the provider at that base URL receives the call at /v1/decisions
    And with no base URL the call goes to the stock OpenAI endpoint

  @unit
  Scenario: An exhausted budget blocks a decisions call before the provider
    Given the virtual key's budget is exhausted
    When the client POSTs /v1/decisions
    Then the response is 402 with error type "budget_exceeded"
    And the provider is never called

  @unit
  Scenario: A provider error on a decisions call keeps its status
    Given the provider answers /v1/decisions with 400 and an OpenAI error body
    When the client POSTs /v1/decisions
    Then the response is 400, never 200
    And the provider's error message reaches the caller

  @unit
  Scenario: A decisions call on a key without an OpenAI or Azure OpenAI provider is refused
    Given the virtual key holds only an Anthropic provider
    When the client POSTs /v1/decisions
    Then the request is refused with an error naming "openai" and "azure" as the providers the route needs
    And no provider is called

  @unit
  Scenario: A decisions call naming a model the key does not allow is refused
    Given the virtual key allows only "openai/gpt-5-mini"
    When the client POSTs /v1/decisions with model "openai/gpt-6-luna"
    Then the response is 400 with error type "model_not_allowed"
    And no provider is called

  @unit
  Scenario: A decisions call with no model is refused
    When the client POSTs /v1/decisions with no "model" field
    Then the response is 400 naming POST /v1/decisions and the missing "model" field

  @unit
  Scenario: A decisions span carries usage and cost but no input or answers
    When a decisions call completes
    Then the customer trace span carries the model, provider, token usage and cost
    And it carries neither the request input, the questions nor the answers

  Rule: An Azure OpenAI credential serves the Decisions route

    Azure OpenAI serves the Decisions API for gpt-6-luna at the resource's
    /openai/v1/decisions. The v1 API takes no api-version, the key travels in
    the api-key header, and the model field names the deployment. Which vendor
    answers is decided by the credential the virtual key resolves to.

    @unit
    Scenario: A decisions call on an Azure OpenAI credential goes to the resource's v1 Decisions route
      Given the virtual key holds only an Azure OpenAI provider
      When the client POSTs /v1/decisions with model "azure/gpt-6-luna" or "gpt-6-luna"
      Then the resource receives the body at /openai/v1/decisions with no api-version
      And it receives the resource key in the api-key header, never the virtual key
      And the model field names the deployment, which defaults to the model id
      And the spend record carries the usage the resource reported under model "gpt-6-luna"
      And OpenAI is never called

    @unit
    Scenario: An Azure deployment named apart from the model is what the resource is asked for
      Given the Azure provider maps "gpt-6-luna" to the deployment "luna-eu-datazone"
      When the client POSTs /v1/decisions with model "azure/gpt-6-luna"
      Then the resource receives "luna-eu-datazone" in the model field
      And the spend record still names "gpt-6-luna"

    @unit
    Scenario: An Azure endpoint copied with a trailing slash still reaches the route, and a proxy keeps its own path
      Given the Azure provider's endpoint ends in "/"
      When the client POSTs /v1/decisions
      Then the resource receives the call at /openai/v1/decisions
      And an endpoint on a host that is not an Azure resource keeps its /openai prefix as its own route
      And on an Azure resource host a copied "/openai" or "/openai/v1/" suffix is dropped

    @unit
    Scenario: An Azure error on a decisions call keeps its status
      Given the resource answers 404 with code "DeploymentNotFound"
      When the client POSTs /v1/decisions
      Then the response is 404 with error code "DeploymentNotFound"

    @unit
    Scenario: A provider prefix pins a decisions call when the key holds both OpenAI and Azure
      Given the virtual key holds an OpenAI provider and an Azure OpenAI provider
      When the client POSTs /v1/decisions with model "openai/gpt-6-luna"
      Then only OpenAI receives the call, at /v1/decisions
      And with model "azure/gpt-6-luna" only the Azure resource receives it, at /openai/v1/decisions

  # LangWatch models on the Decisions wire (preview). A LangWatch key, or a body naming a langwatch/*
  # model, goes to the LangWatch models door as operation "decisions"; any other call is relayed to
  # OpenAI or Azure OpenAI as above. Score questions, unknown fields and end-user ids are refused on LangWatch models.
  # Every refusal before the judge is free; a stopped paid call answers 422 with its charge in usage.
  Rule: A LangWatch key's decisions call is answered by LangWatch models

    Background:
      Given the release flag "release_langwatch_models_api" is on for the organization
      And a LangWatch API key that may call LangWatch models

    @unit
    Scenario: A decisions call on Instant answers each question on the Decisions wire
      When the client POSTs /v1/decisions with model "langwatch/instant-preview", an input, a predicate and a choice question
      Then the call goes to the control plane's LangWatch models door as operation "decisions", with its body
      And the response holds one answer per question, in the order asked, each with its type and name
      And the predicate answer carries a probability and the choice answer a choice and its probabilities, with no confidence
      And the response has the header "x-langwatch-route" set to "decision" and usage with input_tokens, output_tokens and cost_usd

    @unit
    Scenario: A decisions call on the old Instant id is answered as Instant
      When the client POSTs /v1/decisions with model "langwatch/instant-evals"
      Then the call is answered on the classifier as "langwatch/instant-preview"

    @unit
    Scenario: A decisions call on Evals goes through the judge router
      When the client POSTs /v1/decisions with model "langwatch/evals-preview" and a predicate question
      Then the judge router answers the question
      And the response holds the answer and its usage cost

    @unit
    Scenario: A choice keeps its descriptions and its typed values
      When the client POSTs /v1/decisions on a LangWatch model with a choice whose values are true and false
      Then the judge receives each choice's description
      And the answer's choice and probabilities name the values as the caller typed them

    @unit
    Scenario: Choice values that read the same as text are refused
      When the client POSTs /v1/decisions on a LangWatch model with a choice whose values are true and "true", or 1 and "1"
      Then the response is 400 with code "invalid_request" naming the question
      And nothing is charged

    @unit
    Scenario: A question name or choice value the judge cannot carry is refused
      When the client POSTs /v1/decisions on a LangWatch model with a question named "__proto__", or a choice value "__proto__"
      Then the response is 400 with code "invalid_request" naming the question
      And nothing is charged

    @unit
    Scenario: A score question on a LangWatch model is refused by name
      When the client POSTs /v1/decisions on a LangWatch model with a score question "q1"
      Then the response is 400 with code "operation_unsupported" naming score question "q1"
      And nothing is charged

    @unit
    Scenario: A decisions call on a LangWatch model is charged once, under that model
      # The judge names the spend model by route: modules/instant-eval-judge/process/src/rules/instant-eval-judge-spend.rules.ts
      When a decisions call on Instant with 600 input tokens is answered
      Then the metered judge is asked exactly once for the key's project, with no route while routed Instant is off
      And a decisions call on Evals asks the metered judge exactly once, through the judge router
      And each response's usage cost is the price the judge charged
      And the gateway writes no dispatch spend row for either call

    # ADR-190 decision 14: yes or no calls on Instant send the search route behind the routed flag.
    @unit
    Scenario: With routed Instant on, a predicate-only decisions call on Instant sends the search route
      Given the routed Instant flag is on for the key's project within its organization
      And the judge says the call routes: every question yes or no, at most 20, a table that reaches an LLM
      When a decisions call on Instant with only predicates is answered
      Then the metered judge is asked once with the "search" route and the call's text and questions
      And the response has the same fields, model id and route header as an unrouted one
      And its usage is what the judge charged, input tokens summing every check

    @unit
    Scenario: With the every-call flag, a choice or score on Instant sends the search route
      Given the every-call routed Instant flag is on for the key's project and the routed flag is off
      When a decisions or System One call on Instant asks a choice or a score
      Then the judge is asked whether it routes as every call
      And the metered judge is asked once with the "search" route

    @unit
    Scenario: A decisions call with a choice, or the routed flag off, keeps today's single call
      Given the routed Instant flag is on for the key's project
      When a decisions call on Instant with a choice is answered
      Then the metered judge is asked with no route
      And a call with only predicates is asked with no route while the flag is off
      And a decisions call on Evals keeps the llm_judge route whatever the flag says

    @unit
    Scenario: A failing routed Instant read leaves the call unrouted
      Given the routed Instant flag or the judge's routed read throws
      When a decisions call on Instant with only predicates is answered
      Then it is answered as an unrouted call, never refused for the read

    @unit
    Scenario: A routed Instant read that does not answer in time leaves the call unrouted
      Given the routed flag's store takes the question and never answers
      When a predicate decisions call on Instant arrives
      Then the door waits two seconds for it, then answers the call unrouted
      And where the every-call flag is read apart and is on, the call is still routed

    @unit
    Scenario: A decisions call on a LangWatch model carrying an Idempotency-Key is refused before it runs
      When the client POSTs /v1/decisions on a LangWatch model with the header "Idempotency-Key"
      Then the response is 400 with code "operation_unsupported"
      And the message names Idempotency-Key
      And LangWatch is not called and nothing is charged

    @unit
    Scenario: A virtual key cannot call a LangWatch model on the Decisions route
      Given a virtual key that is not a LangWatch API key, with LangWatch models switched off
      When the client POSTs /v1/decisions with model "langwatch/instant-preview"
      Then the call is refused with code "model_not_allowed"
      And neither LangWatch nor OpenAI is called

    @unit
    Scenario: A decisions call's spend row names the public model the client called
      When a decisions call on Instant, on its old id "langwatch/instant-evals", or on Evals is answered
      Then the judge is asked to record its spend under "langwatch/instant-preview", "langwatch/instant-preview" or "langwatch/evals-preview"

    @unit
    Scenario: A LangWatch model that answers no Decisions questions is refused
      When the client POSTs /v1/decisions with model "langwatch/pii-redaction-1" or "langwatch/judge-preview"
      Then the call is refused with code "model_not_allowed"
      And nothing is charged

    @unit
    Scenario: A malformed decisions body on a LangWatch model is refused and not charged
      When the client POSTs /v1/decisions on a LangWatch model with no questions, a question of an unknown type, or a field the route does not know
      Then the response is 400 naming the problem, or the unknown field, in Decisions terms, never "System One"
      And nothing is charged

    @unit
    Scenario: An end-user id on a LangWatch model is refused, not dropped
      When the client POSTs /v1/decisions on a LangWatch model with "safety_identifier" set or an X-LangWatch-End-User-Id header
      Then the response is 400 with code "unsupported_parameter" naming the field or header to drop
      And nothing is charged

    @unit
    Scenario: A decisions call on a LangWatch model asking to stream is refused
      When the client POSTs /v1/decisions on a LangWatch model with "stream" true
      Then the call is refused with code "operation_unsupported"
      And nothing is charged

    @unit
    Scenario: A decisions call over the free allowance is refused as for System One
      Given the organization has used its free LangWatch models allowance
      And the release flag "release_model_credits" is off for the organization (credits-required.feature covers it on)
      When the client POSTs /v1/decisions on a LangWatch model
      Then the response is 402 with code "budget_exceeded"
      And nothing is charged

    @unit
    Scenario: A decisions call the judge could not finish names what it was charged
      Given the judge router paid for some calls before the door's time limit
      When the client POSTs /v1/decisions with model "langwatch/evals-preview"
      Then the response is 422 with code "model_call_incomplete"
      And the refusal's usage carries the cost_usd that was charged

    @unit
    Scenario: A decisions call that could not be answered and cost nothing can be retried
      Given the judge could not answer the call and spent nothing
      When the client POSTs /v1/decisions on a LangWatch model
      Then the call is refused with code "hosted_service_unavailable"
      And nothing is charged

    @unit
    Scenario: A plain Instant call answers 200 with a refusal for each refused question
      Given a call on Instant that one model answers, and that model refused some or all questions
      When the client POSTs /v1/decisions
      Then the response is 200 with the answers of the other questions and the usage
      And each refused question is answered as type "refusal" under its name

    @unit
    Scenario: A decisions call on Evals is capped at 20 questions
      When the client POSTs /v1/decisions with model "langwatch/evals-preview" and 21 questions
      Then the response is 400
      And nothing is charged

    @unit
    Scenario: The release flag off keeps the Decisions route closed to LangWatch models
      Given the release flag "release_langwatch_models_api" is off for the organization
      When the client POSTs /v1/decisions with a LangWatch key
      Then the key is refused before any model is called

    @unit
    Scenario: The router's own Decisions leg never names a LangWatch model
      When the judge router's hosted Decisions leg is asked to call a "langwatch/" model
      Then it sends nothing and skips the call as not configured

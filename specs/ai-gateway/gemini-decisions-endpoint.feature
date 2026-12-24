Feature: Gateway Gemini Decisions endpoint, Google's Decisions API through a virtual key
  As a developer asking a Gemini Decision model typed questions about an input
  I want the gateway to serve POST /v1beta/decisions with a virtual key
  So that Gemini decision calls get the same budgets, spend and tracing as POST /v1/decisions
  And so pointing a Google client's base URL at the gateway is all a caller changes

  # Google's Decisions API (gemini-decision-1, gemini-decision-2) takes the model in the JSON body, unlike
  # the rest of /v1beta, where it sits in the URL path. Bifrost has no typed Decisions request, so the body
  # goes through its Gemini passthrough lane. Only a Gemini credential serves it: Vertex does not list the
  # models. The answer carries usage.total_input_tokens and no output tokens. Non-streaming only.

  Background:
    Given the gateway is running with a control plane
    And a virtual key "vk-lw-test" bound to a project with a Gemini provider configured

  @unit
  Scenario: A Gemini decisions call is relayed and metered
    When the client POSTs /v1beta/decisions with model "gemini-decision-2", an input and typed questions
    Then the provider receives the body at /v1beta/decisions with the resolved model "gemini-decision-2"
    And the provider receives the Gemini API key in x-goog-api-key, never the virtual key
    And the response is 200 with the provider's answer bytes unchanged
    And the spend record carries the usage total_input_tokens as input tokens and no output tokens

  @unit
  Scenario Outline: The caller may present the virtual key either way the Gemini surface accepts
    When the client POSTs /v1beta/decisions presenting the virtual key as <credential>
    Then the response is 200
    And the provider receives the Gemini API key in x-goog-api-key, never the virtual key

    Examples:
      | credential               |
      | an x-goog-api-key header |
      | a Bearer token           |

  @unit
  Scenario: A Gemini decisions call is priced from input tokens only
    When a Gemini decisions call that reports 1234 total_input_tokens is answered
    Then the spend record names the model "gemini-decision-2" with 1234 prompt tokens
    And it carries 0 completion tokens, so no output charge is made

  @unit
  Scenario: A Gemini decisions call is priced at $0.10 per million input tokens in the price catalogue
    Given the control plane's price catalogue
    When a call on "gemini-decision-1" or "gemini-decision-2" is costed
    Then each input token costs $0.10 / 1,000,000
    And an output token costs nothing

  @unit
  Scenario: An exhausted budget blocks a Gemini decisions call before the provider
    Given the virtual key's budget is exhausted
    When the client POSTs /v1beta/decisions
    Then the response is 402 with error type "budget_exceeded"
    And the provider is never called

  @unit
  Scenario: A provider error on a Gemini decisions call keeps its status
    Given the provider answers /v1beta/decisions with 400 and a Google error body, as for an unknown model or one that is not a decision model
    When the client POSTs /v1beta/decisions
    Then the response is 400, never 200
    And the provider's error message reaches the caller

  @unit
  Scenario: A Gemini decisions call on a key without a Gemini provider is refused
    Given the virtual key holds only an Anthropic provider
    When the client POSTs /v1beta/decisions with model "gemini-decision-2"
    Then the request is refused with error type "model_provider_not_bound" naming "gemini" as the provider the route needs
    And no provider is called

  @unit
  Scenario: A Gemini decisions call naming a model the key does not allow is refused
    Given the virtual key allows only "gemini/gemini-decision-1"
    When the client POSTs /v1beta/decisions with model "gemini/gemini-decision-2"
    Then the response is 400 with error type "model_not_allowed"
    And no provider is called

  @unit
  Scenario: A Gemini decisions call with no model is refused
    When the client POSTs /v1beta/decisions with no "model" field
    Then the response is 400 with error type "missing_model"
    And the message names POST /v1beta/decisions and the "model" field in the body
    And no provider is called

  @unit
  Scenario: A Gemini decisions span carries usage and cost but no input or answers
    When a Gemini decisions call completes
    Then the customer trace span carries the model, provider, token usage and cost
    And it carries neither the request input, the questions nor the answers

  @unit
  Scenario: A Gemini decisions call's request span is named as a decisions call
    When the client POSTs /v1beta/decisions
    Then the gateway's request span is named "lw_gateway.decisions", as on /v1/decisions

  @unit
  Scenario: A LangWatch API key cannot reach the Gemini decisions route
    Given a LangWatch API key that may call LangWatch models
    When the client POSTs /v1beta/decisions
    Then the call is refused with code "model_not_allowed"
    And neither LangWatch nor Google is called

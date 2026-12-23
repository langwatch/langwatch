Feature: The Responses API answers for every chat provider
  As a developer using an OpenAI SDK or agent that speaks the Responses API
  I want /v1/responses to work with any model my virtual key can reach
  So that I can change model without changing my client

  OpenAI, Azure OpenAI and xAI serve this route themselves and get the caller's
  body as written. For every other provider the gateway converts the request to
  that provider's own call, and the answer back to a response.

  Bindings: services/aigateway/adapters/providers/responses_every_provider_test.go
  and responses_stream_events_test.go

  @unit
  Scenario Outline: A provider without a Responses route gets its own request shape
    Given a virtual key whose model resolves to <provider>
    When a /v1/responses request with instructions and a forced tool is dispatched
    Then the provider receives its own request shape on its own route
    And the caller gets the tool call back as a Responses function_call with its usage

    Examples:
      | provider                    |
      | Gemini                      |
      | Vertex                      |
      | Bedrock                     |
      | a custom provider           |
      | Anthropic behind a base URL |

  @unit
  Scenario: A provider with its own Responses route gets the body as written
    Given a virtual key whose model resolves to OpenAI, xAI or an Azure OpenAI deployment
    When a /v1/responses request is dispatched
    Then the body is not converted
    And a Claude deployment on Azure is converted, because Azure serves it on another route

  @unit
  Scenario: A converted stream carries every event an OpenAI SDK reads
    Given a provider whose converted stream leaves out the opening events, the message around the text, or the final output
    When the caller streams a /v1/responses request
    Then the stream opens with response.created and response.in_progress
    And every text delta belongs to an item and a content part that were announced
    And the final event holds the whole output
    And the events are numbered in order

  @unit
  Scenario: Streamed reasoning can be sent back in the next turn
    Given a Claude model that signs its reasoning
    When the caller streams a /v1/responses request with a reasoning effort
    Then the finished reasoning item holds its text and its signature

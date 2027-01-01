Feature: The Responses API answers for every chat provider
  As a developer using an OpenAI SDK or agent that speaks the Responses API
  I want /v1/responses to work with any model my virtual key can reach
  So that I can change model without changing my client

  OpenAI, Azure OpenAI and xAI serve this route themselves and get the caller's
  body as written. For every other provider the gateway converts the request to
  that provider's own call, and the answer back to a response.

  Bindings: responses_every_provider_test.go, responses_stream_events_test.go,
  responses_chat_stream_test.go, responses_answer_shapes_test.go,
  responses_bedrock_test.go, schema_tool_test.go and schema_tool_asked_test.go in
  services/aigateway/adapters/providers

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

  @unit
  Scenario: Streamed Claude reasoning goes back signed with the tool result
    Given Claude on the Anthropic API or Vertex AI, which ends a thinking block like an empty message
    When the caller streams a /v1/responses request with a reasoning effort, and the model thinks before it answers or calls a tool
    Then each output_item.done and the final event hold a reasoning item with its text and signature, in the place of the thinking block
    And redacted thinking stays a reasoning item with its encrypted content
    And a message with no reasoning events stays a message, even when it is empty
    And when the caller sends the output back with the tool's result, the assistant turn starts with the signed thinking block

  @unit
  Scenario: Reasoning from a private Bedrock endpoint goes back unchanged
    Given a Claude model on a Bedrock credential with a private endpoint
    When it answers with signed reasoning and a tool call, and the caller sends both back with the tool's result
    Then Bedrock receives the reasoning with its signature before the tool call
    And another model that takes over the conversation does not receive Claude's signature

  @unit
  Scenario: A private Bedrock endpoint streams the same events as public Bedrock
    Given a Bedrock credential with a private endpoint, or an OpenAI model on Bedrock
    When the caller streams a request that is answered with text and a tool call
    Then the final event holds the text and the tool call in order
    And the usage is counted, cached tokens included

  @unit
  Scenario: A tool choice of none keeps the model from calling a tool
    Given a model on Bedrock, which has no tool choice of none
    When a request with tools and a tool choice of none is dispatched
    Then Bedrock receives no tools
    And when the conversation already holds tool calls, a Claude or OpenAI model receives its own none
    And any other model is refused on /v1/responses, because it could still call a tool
    And on chat that model gets the request without the caller's tools, as before
    And a deployment name counts as the model it stands for

  @unit
  Scenario: An image or file reaches a Bedrock model, or the model reads that it is missing
    Given a Bedrock credential, with a private endpoint or without
    When the caller sends two files of the same name, and a tool result with an image
    Then a Claude model receives both files under names of their own, and the image in the tool result
    And a model that takes no images reads in the tool result that an image is missing

  @unit
  Scenario: A field the answer would silently lack is refused by name
    Given a model that is served by a converted request
    When the caller asks for log probabilities, for a JSON object without a schema where the provider cannot ensure it, or sends a compaction item, which only OpenAI can read
    Then the request is refused and the message names the field

  @unit
  Scenario: A parameter a converted request drops is reported or refused
    Given a model on Anthropic, Bedrock, Gemini or Vertex
    When the caller sends a parameter that provider has no equivalent for
    Then the answer names it on the dropped-parameters header
    And with drop_tuning_params false the request is refused instead
    And a value that changes nothing, such as store false, is neither

  @unit
  Scenario: An answer that is cut off does not read as whole
    When a converted answer ends at the token limit
    Then its status is incomplete with the reason max_output_tokens
    And a streamed one ends with response.incomplete
    And when the provider's stream breaks off or closes before its end, the stream ends with an error

  @unit
  Scenario: A converted answer reads the same from every provider
    Given a model on Anthropic, Bedrock, Gemini, Vertex, Mistral or a chat completions endpoint
    When it answers with text and a tool call, is cut off by the token limit, or is stopped by the provider's filter
    Then the answer has an id, the text and the tool call as separate items, and a status with its reason
    And a tool call without parameters has the arguments {}
    And a streamed answer ends with the same content

  @unit
  Scenario: Several tool calls in one streamed chunk all arrive
    Given a chat completions endpoint that streams two tool calls together
    When the converted stream is read
    Then each call is an item of its own with its own arguments

  @unit
  Scenario: The first words of a Mistral answer are kept on a converted stream
    Given a Mistral reasoning model that streams its first words as a list
    When the converted stream is read
    Then the reasoning and the whole answer arrive

  @unit
  Scenario: A JSON schema holds beside any tool choice
    Given a model whose schema is sent as a tool it must call, on Bedrock or for Claude on Vertex
    When the caller sends the schema with tools and a tool choice of none
    Then the schema's tool is the only one the model can call, with tool calls in the conversation or without
    And the model must call it, unless it is thinking or refuses a forced tool
    And with a required or named tool the model must call a tool of the caller
    And on Vertex a choice of auto lets the model call a tool or answer in the schema
    And a Claude model that refuses a forced tool keeps the choice of auto

  @unit
  Scenario: A Claude model that refuses a forced tool is asked for the schema
    Given Opus 5.5 or Sonnet 5.5, on Bedrock without a private endpoint or on Vertex
    When a chat or Responses request asks for a JSON schema with a tool choice of auto, none or unset
    Then the model gets the schema as a tool it may call, and an instruction to answer with it
    And the arguments of that call are the answer, whole and streamed, in place of any words beside it
    And a call to a tool of the caller stays a tool call
    And when the model calls no tool at all, its words are the answer
    And a conversation of system messages alone keeps its last one as the user's turn

  @unit
  Scenario: A streamed answer in the schema is the same as a whole one
    Given Opus 5.5 or Sonnet 5.5 answering with words, the schema and tool calls in any order
    When the same answer is streamed
    Then it ends with the same items in the same order, and the same stop reason
    And a schema call without arguments is an empty object in both
    And words that were held back are sent before a stream that is cut off ends

  @unit
  Scenario: A required tool is refused on a model that cannot be forced
    Given Opus 5.5 or Sonnet 5.5 on Anthropic, Bedrock or Vertex
    When a chat or Responses request has a required or named tool choice
    Then the request is refused, and the error says to send "auto"

  @unit
  Scenario: Closing a converted stream stops the provider's stream
    Given a caller that stops reading a streamed answer from Bedrock
    When the stream is closed
    Then the request to Bedrock is cancelled

  @unit
  Scenario: A Bedrock credential without a key pair signs as the gateway where that is allowed
    Given a Bedrock credential with a private endpoint and no access key
    When the operator allows the gateway's own AWS identity
    Then the request is signed with it
    And without that setting the request is refused

Feature: Anthropic Messages translation: reaching non-Anthropic providers from an Anthropic-shaped client

  Claude Code speaks the Anthropic Messages API and nothing else. Pointed at the
  gateway with ANTHROPIC_BASE_URL and a virtual key, it could previously only
  reach Anthropic: the gateway raw-forwarded POST /v1/messages to whatever
  provider the credential named, without parsing or translating it.

  Against OpenAI or Gemini that failed twice over. Non-streaming returned the
  upstream's own parse error, because the Anthropic body arrived verbatim
  ("Unknown parameter: 'system'", "Unknown name \"messages\""). Streaming, which
  is the only path Claude Code actually uses, did something worse than fail: it
  hung. Zero bytes, no headers, no error frame, the gateway logging status=200
  while the client sat in `requesting` and eventually gave up with
  `api_retry error: "unknown"`. A silent stall is not an error a user can act on.

  So /v1/messages now routes on the resolved provider family. A destination that
  speaks the Anthropic wire format keeps the raw-forward path untouched, byte for
  byte, because that is what preserves prompt-cache prefixes, `thinking` blocks
  and cache-token telemetry. Every other destination is translated: the body
  becomes a neutral request, reaches the provider in that provider's own shape,
  and the response is reassembled into the Anthropic event union on the way back.

  The union is validated strictly by clients, so sequence correctness is the
  whole job. A malformed frame is a hard client failure, not a degraded one, and
  a missing terminal frame is indistinguishable from the hang this replaces.

  See _shared/contract.md and streaming.feature for the SSE byte-preservation
  rules that continue to apply to the raw-forward lane.

  Background:
    Given a virtual key whose credential resolves to a specific provider
    And the client sends an Anthropic-shaped POST /v1/messages body

  # ==========================================================================
  # Routing by provider family
  # ==========================================================================

  @bdd @messages-translation @unit
  Scenario: An Anthropic destination keeps the untouched raw-forward path
    Given the virtual key resolves to the Anthropic provider
    When the gateway builds the dispatch for the request
    Then the request body is forwarded byte-for-byte with no translation
    And the translated lane is not used

  @bdd @messages-translation @unit
  Scenario: A non-Anthropic destination is translated instead of raw-forwarded
    Given the virtual key resolves to a provider that does not speak the Anthropic wire format
    When the gateway builds the dispatch for the request
    Then the body is parsed into a neutral request and translated for that provider
    And no Anthropic-shaped bytes are sent to the provider

  @bdd @messages-translation @unit
  Scenario: A custom endpoint never receives parameters only Anthropic understands
    Given a Claude Code request that carries context_management
    When it is translated for an OpenAI-compatible endpoint
    Then the outgoing request has no context_management
    And the parameters the endpoint may understand are kept
    And a provider that hosts Claude models still receives context_management

  @bdd @messages-translation @unit
  Scenario: Providers that host Anthropic models but expose a different API are translated
    Given the virtual key resolves to a provider that serves Anthropic models over its own protocol
    When the gateway builds the dispatch for the request
    Then the translated lane is used
    And the request no longer depends on an Anthropic-native passthrough that provider does not implement

  # ==========================================================================
  # Streaming: the event union Claude Code validates
  # ==========================================================================

  @bdd @messages-translation @integration
  Scenario: A translated stream opens with message_start and closes with message_stop
    Given the destination is a non-Anthropic provider
    When the client streams a request that produces a text answer
    Then the first event is `message_start`
    And the last event is `message_stop`
    And exactly one `message_delta` precedes the final `message_stop`

  @bdd @messages-translation @integration
  Scenario: Every content block delta arrives inside a matching start and stop pair
    Given the destination is a non-Anthropic provider
    When the client streams a request that produces a text answer
    Then every `content_block_delta` falls between a `content_block_start` and a `content_block_stop` for its own index
    And no content block is left open when the message ends

  @bdd @messages-translation @integration
  Scenario: Content block indices are contiguous from zero
    Given the destination is a non-Anthropic provider
    When the client streams a request that produces both text and a tool call
    Then the content block indices start at 0 and increase by one with no gaps

  @bdd @messages-translation @integration
  Scenario: A truncated answer still closes the message
    Given the destination is a non-Anthropic provider
    And the provider stops the answer because the token limit was reached
    When the client streams the request
    Then the stream still ends with `message_delta` and `message_stop`
    And the reported stop reason is `max_tokens`

  @bdd @messages-translation @integration
  Scenario: A provider that stops sending without a terminal event does not hang the client
    Given the destination is a non-Anthropic provider
    And the provider ends the stream without announcing completion
    When the client streams the request
    Then the gateway closes any open content blocks
    And the stream ends with an Anthropic-shaped error, never a normal `message_stop`

  @bdd @messages-translation @unit
  Scenario: The stop reason survives translation
    Given the destination is a non-Anthropic provider
    When the provider finishes for a given reason
    Then the reason is reported in the vocabulary the Anthropic client expects

  # ==========================================================================
  # Tool calls: the loop Claude Code runs on
  # ==========================================================================

  @bdd @messages-translation @integration
  Scenario: A tool call streams as a tool_use block with its arguments
    Given the destination is a non-Anthropic provider
    When the model calls a tool
    Then a `tool_use` content block is opened carrying the tool's id and name
    And the tool arguments arrive as `input_json_delta` updates on that block
    And the block is closed before the message ends

  @bdd @messages-translation @integration
  Scenario: Parallel tool calls each get their own block
    Given the destination is a non-Anthropic provider
    When the model calls two tools in one turn
    Then each call occupies its own content block at its own index
    And each block carries its own tool id, name and arguments

  @bdd @messages-translation @integration
  Scenario: Tool results sent back by the client reach the provider
    Given the destination is a non-Anthropic provider
    And a previous turn produced a tool call
    When the client sends the tool result back in the next request
    Then the provider receives the result associated with the call it belongs to
    And the conversation continues rather than restarting

  # ==========================================================================
  # Reasoning: encrypted reasoning returns under the id it was issued with
  # ==========================================================================

  @bdd @messages-translation @integration
  Scenario: Reasoning from a previous turn returns to the provider under its own item id
    Given the destination is an OpenAI Responses provider
    And a previous turn returned encrypted reasoning as a `redacted_thinking` block
    When the client sends that block back in the next request
    Then the provider receives a reasoning item with the id it issued
    And the encrypted content arrives unchanged

  @bdd @messages-translation @integration
  Scenario: A non-streaming reply keeps the encrypted reasoning
    Given the destination is an OpenAI Responses provider
    When the provider answers with an encrypted reasoning item and no summary
    Then the reply carries a `redacted_thinking` block the client can send back

  @bdd @messages-translation @unit
  Scenario: Redacted thinking the gateway did not mint passes through unchanged
    Given a `redacted_thinking` block whose data the gateway did not produce
    When the client sends it in a request
    Then its data reaches the provider as it arrived

  # ==========================================================================
  # Non-streaming
  # ==========================================================================

  @bdd @messages-translation @integration
  Scenario: A non-streaming translated response is a complete Anthropic message
    Given the destination is a non-Anthropic provider
    When the client sends a non-streaming request
    Then the response carries an id, the model, the assistant role, content blocks, a stop reason and usage
    And the client can decode it without knowing which provider served it

  # ==========================================================================
  # Failure is always actionable, never a stall
  # ==========================================================================

  @bdd @messages-translation @integration
  Scenario: A request that cannot be served fails with an Anthropic-shaped error
    Given the destination is a non-Anthropic provider
    When the request cannot be translated or the provider rejects it
    Then the client receives an Anthropic-shaped error naming the failure
    And the client is never left waiting with no bytes and no error

  @bdd @messages-translation @unit
  Scenario: Error types are named in the client's own vocabulary
    When the gateway reports a failure on the translated lane
    Then the error type is one the Anthropic client recognises for that status

  @bdd @messages-translation @integration
  Scenario: A provider failure mid-stream reaches the client as an error frame
    Given the destination is a non-Anthropic provider
    And the stream has already started
    When the provider fails part-way through
    Then any open content blocks are closed
    And the client receives a terminal error frame rather than a truncated stream

  @bdd @messages-translation @unit
  Scenario: A managed-Bedrock private endpoint is honored on the translated lane
    Given a Bedrock credential configured with a private runtime endpoint
    When the client sends a /v1/messages request
    Then the request is dispatched through the private endpoint, never the public Bedrock host
    And an invalid private endpoint fails closed with an actionable error

  @bdd @messages-translation @unit
  Scenario: Closing an abandoned stream releases the provider
    Given the destination is a non-Anthropic provider
    And the client goes away before the stream finishes
    When the gateway closes the stream
    Then the provider is released rather than left waiting to send

  @bdd @messages-translation @unit
  Scenario: A system message between turns on Bedrock stays in place with its cache breakpoint
    Given the virtual key resolves to Bedrock
    And a /v1/messages request carries role system messages after the conversation started
    When the gateway translates the request to Converse
    Then each of those messages stays at its position as text of a user turn
    And the roles keep alternating
    And a cache breakpoint on one of them stays on the conversation, not in the system prompt
    And the system prompt and history of one request are a prefix of the next

  @bdd @messages-translation @unit
  Scenario: System messages ahead of the conversation stay in the Bedrock system prompt
    Given the virtual key resolves to Bedrock
    And a /v1/messages request has a role system message before any other turn
    When the gateway translates the request to Converse
    Then that message is part of the top-level system prompt

  @bdd @messages-translation @unit
  Scenario: System messages between turns reach other translated providers unchanged
    Given the virtual key resolves to a provider other than Bedrock
    And a /v1/messages request carries role system messages after the conversation started
    When the gateway translates the request
    Then those messages keep their system role

  @bdd @messages-translation @unit
  Scenario: An hour-long cache breakpoint keeps its lifetime on Bedrock
    Given the virtual key resolves to Bedrock
    And a /v1/messages request carries cache_control with ttl 1h
    When the gateway translates the request to Converse
    Then the matching cache points carry ttl 1h
    And later cache points without that ttl stay at the default lifetime

  @bdd @messages-translation @unit
  Scenario: A Bedrock model that refuses the hour-long lifetime keeps the default one
    Given the virtual key resolves to a Bedrock model other than Claude Opus, Sonnet or Haiku 4.5 and later
    And a /v1/messages request carries cache_control with ttl 1h or 5m
    When the gateway translates the request
    Then the cache points carry no ttl, so Bedrock does not refuse the request

  @bdd @messages-translation @unit
  Scenario: A chat request keeps an hour-long cache breakpoint only on Bedrock models that take it
    Given the virtual key resolves to Bedrock
    And a /v1/chat/completions request carries cache_control with ttl 1h
    When the gateway translates the request to Converse
    Then the cache point carries ttl 1h for Claude Opus, Sonnet and Haiku 4.5 and later
    And it stays at the default lifetime for any other model

  @bdd @messages-translation @unit
  Scenario: A Responses request keeps a cache lifetime only on Bedrock models that take it
    Given the virtual key resolves to Bedrock
    And a /v1/responses request carries cache_control with a ttl on its tools, its input or a tool result
    When the gateway translates the request to Converse
    Then the cache points carry the ttl for Claude Opus, Sonnet and Haiku 4.5 and later
    And they carry no ttl for any other model, so Bedrock does not refuse the request

  @bdd @messages-translation @unit
  Scenario: Hour-long cache writes on the translated lane are counted apart
    Given a translated provider reports cache writes split by lifetime
    When the gateway reads the usage
    Then the hour-long writes are reported as hour-long writes, within the write total

  # ==========================================================================
  # Documents given as content blocks
  # ==========================================================================

  @bdd @messages-translation @unit
  Scenario: A document given as text blocks reaches every translated provider as its text
    Given a /v1/messages document whose source is "content", with two text blocks
    When the model is on Gemini, OpenAI, Azure OpenAI, a custom provider or DeepSeek, streamed or not
    Then the provider's request carries both texts, in order, where the document was
    And a document inside a tool result carries them inside the tool result
    And no empty file is sent in its place

  @bdd @messages-translation @unit
  Scenario: A document given as text blocks with a title and a context sends its text without them
    Given a document given as content blocks with a title and a context
    When it is sent to a translated provider
    Then its text reaches the provider before the text that follows it
    And the title and context are not sent, as on Bedrock and Mistral

  @bdd @messages-translation @unit
  Scenario: Bedrock and Mistral carry an image in a document in a tool result
    Given a tool result that holds a document given as a text and an image
    When it is sent to Bedrock or Mistral
    Then the provider's request carries the text and the image inside the tool result

  @bdd @messages-translation @unit
  Scenario: An image in a document given as content blocks reaches the model
    Given a document given as content blocks that holds a text and an image, in a user message
    When it is sent to a translated provider
    Then the provider's request carries the text and the image

  @bdd @messages-translation @unit
  Scenario: A document given as content blocks that cannot be carried is refused by name
    Given a document given as content blocks that is empty, has no content, holds a text block without text, an image without data or a URL, a block other than text or image, or holds an image inside a tool result on a provider other than Bedrock or Mistral
    When it is sent to any translated provider, Bedrock and Mistral included
    Then the request is refused with a 400 in the Anthropic error shape
    And the message names the part by its path in the body, never by its title
    And nothing is sent to the provider
    And the refusal leaves the credential's circuit breaker and fallback chain untouched

  # ==========================================================================
  # Server tools
  # ==========================================================================

  @bdd @messages-translation @unit
  Scenario: A server tool the provider does not run is refused
    Given a Claude model on Bedrock, Vertex or Azure
    When a /v1/messages request carries a server tool that provider does not run, such as web search on Bedrock
    Then the request is refused with a 400 that names the tool
    And the model behind a deployment name decides, not the name
    And no answer is given without the tool

  # ==========================================================================
  # Non-goals: what this deliberately does not change
  # ==========================================================================

  @bdd @messages-translation @integration @unimplemented
  Scenario: Prompt caching on the Anthropic lane is unaffected
    Given the virtual key resolves to the Anthropic provider
    When the client repeats a request with a cache breakpoint
    Then the cache-token telemetry is reported exactly as before

  @bdd @messages-translation @integration @unimplemented
  Scenario: Extended thinking on the Anthropic lane is unaffected
    Given the virtual key resolves to the Anthropic provider
    When the client sends a request with extended thinking enabled
    Then the thinking blocks reach the client unchanged


  @bdd @messages-translation @integration
  Scenario: A translated content document reaches the provider as text
    Given an Anthropic document uses a content source containing text blocks
    When the gateway translates the request for Gemini, OpenAI or a custom endpoint
    Then each document text block reaches the provider in order

  @bdd @messages-translation @integration
  Scenario: A translated content document with an unsupported block is refused
    Given an Anthropic document uses a content source containing an unsupported block
    When the gateway translates the request for Gemini, OpenAI or a custom endpoint
    Then the gateway returns a bad request naming the document
    And no request reaches the provider

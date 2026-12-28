Feature: Mistral model provider

  A project adds Mistral with an API key and calls its models through a
  virtual key as "mistral/<model>", for example "mistral/mistral-5-nano".

  The AI gateway sends Mistral calls to Mistral's EU endpoint,
  https://api.eu.mistral.ai, so processing stays in the EU. A base URL saved
  on the provider replaces that endpoint, the same way it does for OpenAI and
  Anthropic.

  Evaluators and topic clustering call Mistral through langevals, whose
  litellm would pick the global api.mistral.ai on its own. The app hands
  langevals the EU endpoint as the base URL whenever the provider has none
  saved, so these calls keep the same promise as the gateway's.

  The model catalog prices Mistral 5 Nano and Mistral 5 Flash at the EU
  endpoint rate, which is Mistral's list price plus 10 percent.

  @unit
  Scenario: A Mistral credential reaches the gateway with its API key
    Given a Mistral model provider saved with an API key
    When the gateway configuration is built for it
    Then the provider slot carries that API key and no base URL

  @unit
  Scenario: A saved Mistral base URL reaches the gateway
    Given a Mistral model provider saved with an API key and a base URL
    When the gateway configuration is built for it
    Then the provider slot carries that base URL

  @unit
  Scenario: The gateway knows which models a Mistral key serves
    Given a virtual key holding a Mistral credential
    When the gateway configuration is built
    Then the Mistral slot declares the catalog's Mistral models by their bare ids

  @unit
  Scenario: A mistral/ model spelling routes to the Mistral provider
    When a caller asks for "mistral/mistral-5-nano"
    Then the provider is Mistral
    And the model sent to Mistral is "mistral-5-nano"

  @unit
  Scenario: A Mistral credential without a base URL dials the EU endpoint
    Given a Mistral credential with an API key and no base URL
    When the gateway dispatches a call with it
    Then the call goes to api.eu.mistral.ai and never to api.mistral.ai

  @unit
  Scenario: A Mistral credential with a base URL reaches that host instead
    Given a Mistral credential whose base URL names a local server
    When the gateway dispatches a chat call with it
    Then the call reaches that server's /v1/chat/completions with the API key as a bearer token

  @unit
  Scenario: A Responses call to Mistral is converted to a chat completion
    Given a Mistral credential
    When the gateway dispatches a /v1/responses call with a forced tool, streaming or not
    Then Mistral receives a chat completion with messages, the developer turn as system, and only the forced tool
    And the caller gets the tool call back as a Responses function_call with its usage
    And a stream ends on the response.completed event

  @unit
  Scenario: A Responses call to Mistral keeps the caller's instructions
    Given a Mistral credential
    When the gateway dispatches a /v1/responses call with instructions
    Then Mistral receives the instructions as the first system message, before the input turns

  @unit
  Scenario: A Responses call to Mistral refuses the fields a chat completion cannot carry
    Given a Mistral credential
    When a /v1/responses call sets previous_response_id, conversation, background true, max_tool_calls, a stored prompt, an item_reference input, a hosted tool, a hosted or allowed_tools tool_choice, or a named tool_choice that matches no tool
    Then the gateway answers 400 unsupported_parameter naming the field, streaming or not
    And the call never reaches Mistral

  @unit
  Scenario: A Responses call to Mistral keeps the caller's tool_choice mode
    Given a Mistral credential
    When a /v1/responses call sets tool_choice to auto, none or required, as a string or as an object
    Then Mistral receives that mode as a string tool_choice

  @unit
  Scenario: The credential check asks the models route the gateway will call
    Given a Mistral credential whose base URL is "https://mistral-proxy.internal"
    When the credential is checked
    Then the check asks "https://mistral-proxy.internal/v1/models"
    And a credential without a base URL is checked at "https://api.eu.mistral.ai/v1/models"

  @unit
  Scenario: A Mistral 5 call is priced at the EU endpoint rate
    When a span for "mistral/mistral-5-nano" or "mistral/mistral-5-flash" reports its token usage
    Then its cost uses Mistral's list price plus 10 percent

  @unit
  Scenario: A file reaches Mistral as a document
    Given a Mistral credential, with or without a base URL
    When a chat or Responses call sends a PDF as an OpenAI file part, whole or streamed
    Then Mistral receives it as a document_url part with the same data and file name
    And this holds for every model Mistral serves, its own or not

  @unit
  Scenario: A file sent to /v1/messages reaches Mistral as a document
    Given a Mistral credential, with or without a base URL
    When a /v1/messages call sends a document as data, a URL or text, or inside a tool result, whole or streamed
    Then Mistral receives it as a document_url part

  @unit
  Scenario: A named tool choice reaches Mistral as that tool
    Given a Mistral credential, with or without a base URL
    When a chat, Responses or /v1/messages call names the tool to use among several
    Then Mistral receives that tool as the choice, and never "any"

  @unit
  Scenario: Every part Mistral can read reaches it in its own shape
    Given a Mistral credential
    When a chat call sends a file by URL, bare base64, an image as a file, audio, a file uploaded to Mistral, Anthropic's document part, or Mistral's own document or file part
    Then Mistral receives the part its API has for it, with nothing it would refuse

  @unit
  Scenario: An attachment Mistral cannot read is refused with the reason
    Given a Mistral credential
    When a call sends a file id from another provider, an empty file, a video or audio as a file, or a file in a system message
    Then the gateway answers 400 and says what to send instead
    And the call never reaches Mistral
    And the answer quotes no file name, title or id, so none of them is logged

  @unit
  Scenario: Earlier turns keep only what Mistral reads
    Given a conversation with a developer turn, a named user, reasoning, a refusal and a file in a tool result
    When the gateway dispatches it to Mistral
    Then the developer turn is a system message, the refusal is text and the file is a document
    And the user name, "reasoning_content" and another provider's tool call fields, which Mistral refuses, are left out
    And a thinking part, a prefix and a tool name, which are Mistral's own, are kept
    And a turn that held reasoning alone is left out

  @unit
  Scenario: A seed reaches Mistral under its own name
    Given a Mistral credential
    When a chat call sets a seed
    Then Mistral receives it as "random_seed", the name its API has for it

  @unit
  Scenario: Parameters Mistral refuses are dropped and named
    Given a Mistral credential
    When a call sets "user" or "logit_bias"
    Then Mistral receives neither
    And the dropped-parameters header names each one the caller set
    And a chat answer names them in its body too

  @unit
  Scenario: Parameters Mistral refuses are refused in strict mode
    Given a Mistral credential
    When a call sets "user" and turns dropping parameters off
    Then the gateway answers 400 and names the parameter
    And the call never reaches Mistral

  @unit
  Scenario: A whole Mistral answer has its content as a string
    Given Mistral answers a whole chat call with a list of thinking and text parts, or with thinking and a tool call
    When the gateway returns the chat completion
    Then the content is a string with the text alone
    And the thinking text is the message's reasoning
    And the token counts are those Mistral reported

  @unit
  Scenario: The thinking in a whole Mistral answer is reasoning on every endpoint
    Given Mistral answers a whole call with a list of thinking and text parts
    When the gateway returns it on /v1/responses or /v1/messages
    Then the thinking and the text each appear once

  @unit
  Scenario: A file streamed over a private endpoint reaches Mistral as a document
    Given a Mistral credential bound to a private endpoint
    When a streamed chat, Responses or /v1/messages call sends a PDF
    Then the endpoint receives it as a document

  @unit
  Scenario: Mistral's own string forms are kept behind a base URL
    Given a chat call whose image_url or input_audio is a string, as Mistral's API also takes them
    When the credential has a base URL
    Then the server receives the caller's bytes
    But without a base URL the gateway answers 400, since it reads OpenAI's object there

  @unit
  Scenario: A converted call keeps its other parameters
    Given a chat, Responses or /v1/messages call that sends a PDF with tools, limits and sampling parameters
    When the gateway fits it to Mistral's schema
    Then Mistral receives every one of those parameters
    And on Mistral's own endpoint the output limit is "max_tokens"

  @unit
  Scenario: Behind a base URL the caller's limits and effort go out as sent
    Given a Mistral credential with a base URL
    When a call sets "max_tokens", "max_completion_tokens" and a reasoning effort
    Then the server receives all three with the caller's values

  @unit
  Scenario: A base URL on Mistral's own API gets the limit under Mistral's name
    Given a Mistral credential whose base URL names a mistral.ai host
    When a call sets "max_completion_tokens", or a /v1/messages call sets "max_tokens"
    Then Mistral receives that limit as "max_tokens" alone
    But a server on any other host receives the limit as it was sent before

  @unit
  Scenario: A failed whole call returns the server's own error
    Given a Mistral credential, with or without a base URL
    When the server refuses a whole chat or Responses call
    Then the caller receives the server's status and error body

  @unit
  Scenario: A cache marker on a whole message is left out
    Given a system and a user message with a string content and their own cache marker
    When the gateway dispatches the call to Mistral
    Then Mistral receives their text without the marker

  @unit
  Scenario: A request that already fits reaches Mistral unchanged
    Given a Mistral credential with a base URL
    When a chat call holds only what Mistral reads
    Then the server receives the caller's bytes

  @unit
  Scenario: A streamed Mistral reply keeps its first words
    Given Mistral streams a reply whose first chunks carry the content as a list of thinking and text parts
    When the gateway streams a chat completion from it
    Then the caller receives every word of the reply, the first ones included
    And the thinking text arrives as reasoning, not as reply content

  @unit
  Scenario: The app lists the catalogue's Mistral models for the Mistral provider
    Given an enabled Mistral provider with no custom models
    When a user opens a chat model picker
    Then Mistral 5 Nano and Mistral 5 Flash are listed

  @unit
  Scenario: The Mistral provider's available models include its embedding models
    Given an enabled Mistral provider with no custom models
    When a user opens its list of available models
    Then the catalogue's Mistral chat and embedding models are shown
  Scenario: A streamed Mistral reply keeps its first words on the Responses and Messages routes
    Given Mistral streams a reply whose first chunks carry the content as a list of thinking and text parts
    And the credential is the stock Mistral provider or has its own base URL
    When the gateway streams the reply on /v1/responses or /v1/messages
    Then the caller receives every word of the reply, the first ones included
    And the usage and the finish reason are those Mistral reported
    And a tool call still streams back as a tool call

  @unit
  Scenario: A Mistral base URL gets the same address checks on every stream route
    Given a Mistral credential whose base URL names a customer host
    When the gateway streams a call with it on /v1/chat/completions, /v1/responses or /v1/messages
    Then a host that resolves to a refused address at connect time is not reached
    And a plain HTTP base URL is refused when HTTPS is required
    And a redirect is not followed, so the API key never reaches another host
    And a host bound to a private endpoint is reached at its registered address and never looked up in DNS

  @unit
  Scenario: A Mistral stream on /v1/messages that cannot open says why in Anthropic's shape
    Given a Mistral credential
    When the caller hangs up while the stream opens, or the connection to Mistral fails
    Then a caller who hung up keeps its own error and never counts against the credential
    And a failed connection answers 502 with a readable sentence, never the dial error

  @unit
  Scenario: A langevals call for a Mistral provider without a base URL goes to the EU endpoint
    Given a Mistral model provider saved with an API key and no base URL, or an empty one
    When an evaluator or topic clustering call to a Mistral chat or embeddings model is prepared for langevals
    Then the call's base URL is "https://api.eu.mistral.ai/v1"
    And the same holds when the provider is addressed by its own id

  @unit
  Scenario: A langevals call for a Mistral provider keeps its saved base URL
    Given a Mistral model provider saved with an API key and a base URL
    When an evaluator or topic clustering call is prepared for langevals
    Then the call's base URL is the saved one

  @unit
  Scenario: A langevals call to a bound Mistral EU host goes through nlpgo
    Given a Mistral model provider without a base URL
    And the project's organization bound the host api.eu.mistral.ai as a private endpoint
    When a langevals call is prepared for it
    Then the call goes to nlpgo's proxy with the EU endpoint in the signed parameters

  @unit
  Scenario: A langevals call for another provider is left as it was
    Given an OpenAI model provider saved with an API key and no base URL
    When a langevals call is prepared for it
    Then the call carries no base URL

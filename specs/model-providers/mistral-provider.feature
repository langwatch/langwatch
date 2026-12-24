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
  Scenario: A streamed Mistral reply keeps its first words
    Given Mistral streams a reply whose first chunks carry the content as a list of thinking and text parts
    When the gateway streams a chat completion from it
    Then the caller receives every word of the reply, the first ones included
    And the thinking text arrives as reasoning, not as reply content

  @unit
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

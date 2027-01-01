Feature: Azure OpenAI behind an own address
  Some Azure OpenAI providers are not reached at the resource itself but at an
  API Management gateway, a proxy or a full deployment address. Many of those
  serve only the deployment route, /openai/deployments/<deployment>/<operation>
  with an api-version, and refuse the /openai/v1 route. Others serve only
  /openai/v1. Judges, the
  Playground, workflows and gateway calls must reach the model at such an
  address with the version, the key header and the extra headers the provider
  was saved with.

  A plain Azure resource (*.openai.azure.com, *.cognitiveservices.azure.com,
  *.services.ai.azure.com) and an address ending in /openai/v1 keep the v1 route.

  Rule: The deployment route is called where the address serves it

    @unit
    Scenario: A judge call behind an API Management gateway reaches the deployment route
      Given "Use API Gateway" is on and the gateway address ends in "/openai/"
      When a chat completion is dispatched
      Then the gateway receives it at /openai/deployments/<deployment>/chat/completions
      And the saved api-version is in the query
      And the key is sent as "Authorization: Bearer"

    @unit
    Scenario: A gateway address without /openai is called as saved
      Given "Use API Gateway" is on and the gateway address has no /openai part
      When a chat completion is dispatched
      Then the gateway receives it at the saved address followed by /chat/completions
      And the saved api-version is in the query

    @unit
    Scenario: A full deployment address is used as written
      Given the endpoint is a full /openai/deployments/<name> address on a gateway or proxy
      When a chat completion is dispatched
      Then it arrives at that address followed by /chat/completions with the saved api-version
      And the key is sent as "api-key"

    @unit
    Scenario: A full link copied from Azure is called at the address it names
      Given the endpoint ends in /openai/deployments/<name>/chat/completions?api-version=<version>
      When a chat completion is dispatched
      Then it arrives at that address once, with the version of the link

    @unit
    Scenario: A full link without a version gets the saved one, or the default
      Given the endpoint ends in /openai/deployments/<name>/chat/completions with no api-version
      When a chat completion is dispatched
      Then it carries the api-version saved with the provider, or the default when none is saved

    @unit
    Scenario: An address ending in /openai/v1 is called there once
      Given a gateway or proxy address ending in /openai/v1, with or without a slash
      When a chat completion is dispatched, with "Use API Gateway" on or off
      Then it arrives once at /openai/v1/chat/completions

    @unit
    Scenario: A chat completion with tools stays one on the deployment
      Given an address that is called on its deployment route
      When a gpt-6-luna chat completion with a tool the model must call is dispatched
      Then the deployment receives one chat completion with the tool, never a Responses call
      And the tool call comes back to the caller

    @unit
    Scenario: A resource saved with a deployment behind its host
      Given an Azure resource saved with /openai/deployments/<name> behind its host
      And the address may end in a slash, /chat/completions or an api-version
      When a chat completion is dispatched
      Then it is tried on the resource's v1 route with the deployment of the chosen model
      And only when Azure answers 404 there, at the deployment the address names

    @unit
    Scenario: A plain Azure resource stays on the v1 route
      Given the endpoint is a plain Azure resource, with any path that names no deployment, or ends in /openai/v1
      When the route of a call is chosen
      Then it is the /openai/v1 route, with the switch on or off

    @unit
    Scenario: A streamed answer behind an own address
      When a streamed chat completion is dispatched to an address that serves only the deployment route
      Then the chunks reach the caller

    @unit
    Scenario: Embeddings behind an own address
      When an embeddings call is dispatched to an address that serves only the deployment route
      Then it arrives at /openai/deployments/<deployment>/embeddings with the saved api-version

    @unit
    Scenario: Responses and Messages calls behind an own address become chat completions
      Given an address that serves only the deployment route
      When a /v1/responses or a /v1/messages call is dispatched, streamed or not
      Then the address receives a chat completion
      And the caller gets the answer in the shape of its own route

  Rule: An address that may serve either route is tried on both, once

    @unit
    Scenario: An own address that serves only the v1 route still answers
      Given "Use API Gateway" is off and the address answers 404 on the deployment route
      When two chat completions are dispatched
      Then the first is tried on the deployment route and then answered on the v1 route
      And the second goes to the v1 route at once

    @unit
    Scenario: A kept route that stops answering is looked for again
      Given the v1 route was kept for an address
      When the address answers 404 there
      Then the next call tries the deployment route again

    @unit
    Scenario: A Responses call looks for its route again when the kept one answers 404
      Given Responses calls to an address were kept as chat completions
      When the address answers 404 to one of them
      Then the next Responses call tries the Responses route again

    @unit
    Scenario: An address that serves only the v1 route may refuse the other one in any way
      Given an address that serves only /openai/v1, with "Use API Gateway" on or off
      And it answers any other path with a redirect, 400, 401, 403, 404, 405 or a 5xx
      When a chat completion is dispatched, streamed or not
      Then it is answered on the v1 route, and the next one goes there at once

    @unit
    Scenario: An address that serves only the deployment route may refuse the Responses one with a 403
      Given an address that serves only the deployment route and answers 403 or 405 elsewhere
      When a /v1/responses or a /v1/messages call is dispatched
      Then it is answered as a chat completion

    @unit
    Scenario: When no route answers the error of the route that exists is returned
      Given an address where every route fails
      When a chat completion is dispatched, streamed or not
      Then a rate limit, an overload, a model error or a server error is returned before a 401, 403, 404 or 405 of the other route
      And a 400 that names no error type or code, of a deployment address, is returned only when no other route says more
      And a refused key is returned only when the other route refuses the key too or is missing
      And no route is kept

    @unit
    Scenario: Retry-After comes from the route whose error is returned
      Given an address where both routes fail with a Retry-After of their own
      When a chat completion is dispatched, streamed or not
      Then the caller gets the Retry-After of the route whose error is returned

    @unit
    Scenario: A 200 that is no API answer does not count as one
      Given an address that answers 200 with a page, plain text or nothing on the first route
      When a chat, Responses or Messages call is dispatched, streamed or not
      Then it is answered on the other route
      And the route that showed the page is not kept

    @unit
    Scenario: An API answer with another content type still counts
      Given an address that sends JSON or an event stream without the content type of it
      When a chat completion is dispatched, streamed or not
      Then it is answered with one call

    @unit
    Scenario: A rate limit or a timeout is not tried elsewhere
      Given an address that answers 429, 408 or 504 on the first route, or does not answer in time
      When a chat completion is dispatched
      Then the address is called once and that error is returned

    @unit
    Scenario: JSON after a byte order mark is an answer
      Given an address that sends a byte order mark before its JSON
      When a chat completion or a Responses call is dispatched
      Then the caller gets the JSON without the mark after one call, and its tokens are counted

    @unit
    Scenario: A chat answer to a Responses call is never passed on as it is
      Given an address that serves only the deployment route
      When it answers a Responses call with a chat completion the gateway cannot read at once
      Then the caller gets a Responses object when only a byte order mark was in the way
      And the caller gets an error when the answer cannot be read at all

    @unit
    Scenario: Messages calls keep a route of their own
      Given an address that serves /openai/v1/responses and the deployment route
      When /v1/messages calls and chat completions follow each other
      Then each is answered
      And an address that serves only /openai/v1/chat/completions answers Messages calls too

    @unit
    Scenario: Many own addresses at once do not push each other out
      Given more own addresses in use at once than the gateway keeps open
      When each gets chat completions
      Then every call is answered

    @unit
    Scenario: A long call does not hold up others when its address is pushed out
      Given a call to an address that is still running
      When more addresses are used than the gateway keeps open, and then the first one again
      Then the new calls to it are answered while the long one still runs

    @unit
    Scenario: Two credentials on one address do not share a kept route
      Given two Azure credentials with different keys on one address
      When the v1 route is kept for the first
      Then the second still starts with the deployment route
      And so does the first after "Use API Gateway" is turned on or off

  Rule: A deployment name never changes the address that is called

    @unit
    Scenario: A deployment name that would change the address is refused before any call
      Given a model name with a dot segment, a backslash, ?, #, % or a control character
      When any call with it is dispatched to an Azure provider
      Then it is refused with a 400
      And the address receives nothing

    @unit
    Scenario: A model name with a slash is only sent in the body
      Given a model named "acme/luna" on an address that could be called on its deployment route
      When a chat completion is dispatched
      Then it is called on the v1 route only, with the name in the body

  Rule: The call and its answer are those of an Azure provider

    @unit
    Scenario: Answers of an own address name Azure and keep every parameter
      Given a chat completion with store, prompt_cache_key and verbosity
      When it is dispatched to an address that serves only the deployment route
      Then the address receives all three
      And the answer names the provider azure, streamed or not

    @unit
    Scenario: A Messages call sent as a chat completion keeps its user and cache key
      Given an address that takes only chat completions
      When a /v1/messages call with a user id is dispatched, streamed or not
      Then the address receives the user and the prompt_cache_key a Responses call would carry

    @unit
    Scenario: A Messages call sent as a chat completion keeps its stop sequences
      Given an address that takes only chat completions
      When a /v1/messages call with stop_sequences is dispatched, with or without a user id
      Then the address receives them as stop

    @unit
    Scenario: The settings the NLP service gets decide the address that is called
      Given a provider's address, version, switch and extra headers as the headers of a proxied call
      When the call goes through the NLP service
      Then it arrives at that address with the version, the key header and the extra headers

  Rule: Extra headers go with every call to Azure

    @unit
    Scenario: Extra headers reach a plain resource and an own address
      Given an Azure provider with an extra header
      When calls are dispatched on the v1 route and on the deployment route
      Then both carry the extra header
      And both carry the key once under its own header
      And of two spellings of one header name, the one saved last is sent

    @unit
    Scenario: Extra headers that would change the request itself are not sent
      Given extra headers named Host, Content-Length and Transfer-Encoding, and one with a line break
      When the headers of a call are built
      Then none of them is sent

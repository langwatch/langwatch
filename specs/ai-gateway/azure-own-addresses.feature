Feature: Azure OpenAI behind an own address
  Some Azure OpenAI providers are not reached at the resource itself but at an
  API Management gateway, a proxy or a full deployment address. Many of those
  serve only the deployment route, /openai/deployments/<deployment>/<operation>
  with an api-version, and answer 404 on the /openai/v1 route. Judges, the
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
    Scenario: With the switch on a 404 is not tried elsewhere
      Given "Use API Gateway" is on and the gateway answers 404
      When a chat completion is dispatched
      Then the gateway is called once and its 404 is returned

    @unit
    Scenario: Two credentials on one address do not share a kept route
      Given two Azure credentials with different keys on one address
      When the v1 route is kept for the first
      Then the second still starts with the deployment route

  Rule: Extra headers go with every call to Azure

    @unit
    Scenario: Extra headers reach a plain resource and an own address
      Given an Azure provider with an extra header
      When calls are dispatched on the v1 route and on the deployment route
      Then both carry the extra header
      And both carry the key once under its own header

    @unit
    Scenario: Extra headers that would change the request itself are not sent
      Given extra headers named Host, Content-Length and Transfer-Encoding, and one with a line break
      When the headers of a call are built
      Then none of them is sent

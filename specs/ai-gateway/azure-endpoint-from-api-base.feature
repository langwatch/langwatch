Feature: Azure OpenAI provider routing through in-app dispatch paths
  Customers who configure an Azure OpenAI provider in LangWatch (resource
  endpoint + API key + a deployed model) must be able to use it from every
  in-app feature — the Scenario User Simulator, the playground, and
  prompt-testing — not only from virtual-key gateway traffic. Those in-app
  features dispatch through the nlp-service /go/proxy path, which carries the
  Azure endpoint under the litellm-era name "api_base". The gateway must
  resolve that endpoint and the model's deployment so the call reaches Azure,
  instead of failing before any request leaves the box.

  Regression context (issue #5760): Azure calls through /go/proxy failed on
  every attempt with a 502 dispatcher_error whose inner reason was
  "endpoint not set", because the endpoint arrived under "api_base" but the
  gateway's Azure key-builder read only "endpoint".

  Background:
    Given a project with an Azure OpenAI provider configured
    And its resource endpoint and API key are correct
    And the requested model is a deployed Azure deployment

  Scenario: Scenario User Simulator against an Azure model completes
    When a scenario run whose User Simulator uses the Azure model is executed
    Then the User Simulator's completion reaches the Azure endpoint
    And the run does not fail with "endpoint not set"

  Scenario: Playground chat completion against Azure reaches the resource endpoint
    When the playground dispatches a chat completion using the Azure provider
    Then the upstream request is sent to the configured Azure resource endpoint
    And the gateway does not return a dispatcher_error

  Scenario: The Azure deployment is resolved for the requested model
    When a chat completion for the Azure model is dispatched through /go/proxy
    Then the request targets the model's Azure deployment
    And the dispatch does not fail with "deployments not set"

  Scenario: An explicit deployment name different from the model id is honored
    Given the provider maps the model to a deployment name that differs from the model id
    When a chat completion for that model is dispatched through /go/proxy
    Then the request targets the mapped deployment name

  Scenario: Custom OpenAI-compatible providers still reach their endpoint
    Given a custom OpenAI-compatible provider whose endpoint arrives under "api_base"
    When a chat completion is dispatched through /go/proxy
    Then the upstream request is still sent to the customer's endpoint

  Scenario: Virtual-key gateway Azure traffic still resolves the endpoint
    Given an Azure provider slot on a virtual key whose endpoint arrives under "endpoint"
    When a chat completion is sent through the gateway
    Then the upstream request is sent to the configured Azure resource endpoint

  Rule: The gateway resolves the Azure deployment the same way the in-app paths do

    An Azure provider row names a deployment explicitly only when that name
    differs from the model id, which is the exception rather than the rule; by
    default the model id is the deployment name. The in-app dispatch paths fill
    that gap, and gateway traffic must resolve the deployment identically, on
    the streaming lane as well as the plain one. A customer whose deployment is
    named differently from the model must not have that name dropped on the way
    out: Azure has no such deployment and refuses the call.

    A deployment belongs to the credential that named it. Dispatch retries walk
    a chain of credentials over one request, so a deployment resolved for one
    attempt must not decide what a later attempt sends: the next resource, or a
    provider that is not Azure at all, would be asked for a deployment it does
    not have.

    Background:
      Given an Azure provider credential with a correct endpoint and API key reaches dispatch

    @integration
    Scenario: Gateway chat completion for an Azure model reaches the deployment named by the model id
      Given the provider names no deployment of its own
      When a chat completion for that model is dispatched
      Then the upstream request targets the deployment named by the model id
      And the request the customer sent is forwarded unaltered

    @integration
    Scenario: Gateway streaming chat completion for an Azure model reaches the deployment named by the model id
      Given the provider names no deployment of its own
      When a streaming chat completion for that model is dispatched
      Then the upstream request targets the deployment named by the model id
      And the stream drains without error

    @integration
    Scenario: An explicit deployment mapping still decides the deployment on the gateway lane
      Given the provider maps the model to a deployment name that differs from the model id
      When a chat completion for that model is dispatched
      Then the upstream request targets the mapped deployment name

    @integration
    Scenario: The streaming lane honors an explicit deployment name too
      Given the provider names a deployment that differs from the model id
      When a streaming chat completion for that model is dispatched
      Then the upstream request targets that deployment name

    @integration
    Scenario: A deployment resolved for one credential does not leak into the next attempt
      Given the provider maps the model to a deployment name that differs from the model id
      And a second Azure credential that names no deployment of its own follows it in the chain
      When the request fails over to that second credential
      Then the second resource is asked for the deployment named by the model id
      And the request the customer sent is left unaltered for the next attempt

    @integration
    Scenario: An Azure deployment does not leak into a non-Azure fallback
      Given the provider maps the model to a deployment name that differs from the model id
      And a credential for a provider that is not Azure follows it in the chain
      When the request fails over to that credential
      Then that provider is asked for the model id and not the Azure deployment name

  Rule: gpt-6-luna on an Azure OpenAI resource is served through the v1 API

    The Azure portal shows the v1 base URL, https://<resource>.openai.azure.com/openai/v1/,
    so an operator may paste it as the endpoint. The gateway joins every route to the
    resource root: a trailing slash is dropped, and on an Azure resource host (*.openai.azure.com,
    *.cognitiveservices.azure.com, *.services.ai.azure.com) so is any path or query after the host.
    A proxy or API Management host keeps its path, since /openai may be its own prefix; only
    /openai/v1 is dropped there. The other addresses are in azure-own-addresses.feature.

    @unit
    Scenario: A gpt-6-luna chat completion on an Azure credential reaches the resource's v1 chat route
      Given an Azure credential whose endpoint ends in "/openai/v1/" and maps "gpt-6-luna" to "luna-eu-datazone"
      When a chat completion for "azure/gpt-6-luna" with max_completion_tokens is dispatched
      Then the resource receives it at /openai/v1/chat/completions with the api-key header
      And the model field is "luna-eu-datazone" and max_completion_tokens arrives as sent
      And the usage the resource reported is recorded

    @unit
    Scenario: A gpt-6-luna Responses call on an Azure credential reaches the resource's v1 Responses route
      Given an Azure credential that maps "gpt-6-luna" to "luna-eu-datazone"
      When a Responses call for "azure/gpt-6-luna" with reasoning effort "high" is dispatched
      Then the resource receives it at /openai/v1/responses with the api-key header
      And the model field is "luna-eu-datazone" and the reasoning effort arrives as sent
      And the answer and its usage come back to the caller

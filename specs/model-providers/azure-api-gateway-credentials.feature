Feature: An Azure API gateway is called with the provider's own key

  An Azure provider can route its traffic through an API Management gateway
  (AZURE_API_GATEWAY_BASE_URL). A call to that gateway carries the key saved
  with the provider, and only that key.

  Rule: Evaluator calls

    @unit
    Scenario: An evaluator call through an Azure gateway carries the provider's key
      Given the server has its own OpenAI key, organisation and project
      And an Azure provider with a gateway URL and its own key
      When an evaluator calls the model, synchronously or asynchronously
      Then the gateway receives the provider's key as the bearer token
      And it receives no OpenAI organisation or project header
      And it receives the provider's extra headers and the gateway api-version

    @unit
    Scenario: An evaluator call through an Azure gateway with no key is refused
      Given the server has its own OpenAI key
      And an Azure provider with a gateway URL and no key, an empty key or a blank key
      When an evaluator calls the model, synchronously or asynchronously
      Then the call is refused for a missing credential
      And no request reaches the gateway

    @unit
    Scenario: A gateway call takes no key named for another call
      Given an Azure gateway call with no key of its own
      And the request carries an unprefixed Azure key, as an embeddings model's settings add
      When an evaluator calls the model
      Then the call is refused for a missing credential
      And no request reaches the gateway

    @unit
    Scenario: A gateway the server's own environment sets keeps that environment's key
      Given the server's own environment sets an Azure gateway URL and its key
      When an evaluator calls the model with no request settings
      Then the gateway receives that key
      And a gateway URL a request names is still refused that server key

    @unit
    Scenario: Gateway parameters passed as call arguments follow the same rule
      Given gateway parameters given as call arguments rather than request settings
      When the model is called with and without a key
      Then the call with a key sends only that key
      And the call without a key is refused before any request

  Rule: Topic clustering calls

    @unit
    Scenario: A clustering model endpoint without a key is refused
      Given the server has its own OpenAI key
      And a clustering request whose naming model names its own endpoint and no key
      When the clustering runs
      Then the request is answered as a missing model provider key
      And no naming request is sent

    @unit
    Scenario: A clustering call through an Azure gateway carries the row's key
      Given a clustering request whose naming model is an Azure gateway row with its key
      When the clustering runs
      Then every naming request carries the row's key

    @unit
    Scenario: A clustering endpoint the outbound policy refuses is answered as an error
      Given the instance blocks local calls
      And a clustering request whose naming model names a private endpoint with its key
      When the clustering runs
      Then the request is answered as a refused model provider endpoint, without retrying
      And no naming request is sent

    @unit
    Scenario: A clustering endpoint whose name does not resolve is retried
      Given the instance blocks local calls
      And a clustering naming model whose endpoint name does not resolve
      When the call fails
      Then the failure is retried like any other, not answered as a refused endpoint

    @unit
    Scenario: Clustering through the engine proxy keeps working under a blocking policy
      Given the instance blocks local calls
      And the clustering request's calls go to the engine proxy the server names
      When the clustering runs
      Then the embedding and naming requests reach the engine proxy

    @unit
    Scenario: Azure clustering embeddings are not sent the dimensions the route strips
      Given a clustering request with Azure embeddings and a dimensions setting
      When the clustering runs
      Then no embedding request carries dimensions

  Rule: Execution parameters the app prepares

    @unit
    Scenario: A gateway provider's saved api-key header is its key
      Given the deployment environment holds an Azure OpenAI key
      And an Azure provider that saved a gateway URL, no key and an api-key header in any letter case
      When the model call parameters are prepared, or the AI gateway's credential is built
      Then the key is the header's value
      And the header is still sent
      And with several api-key headers saved, the last one is both the key and the one header sent

    @unit
    Scenario: A gateway saved without a version gets the default one
      Given an Azure provider that saved a gateway URL and no version
      When the model call parameters are prepared, or the AI gateway's credential is built
      Then they carry the api-version 2024-05-01-preview

    @unit
    Scenario: A gateway URL saved on the provider is never paired with a deployment key
      Given the deployment environment holds an Azure OpenAI key
      And an Azure provider that saved a gateway URL, no key and no api-key header
      When the model call parameters are prepared
      Then they carry no API key

  Rule: Saving the provider

    @unit
    Scenario: A gateway URL the outbound policy refuses cannot be saved
      Given the instance blocks local calls
      When an Azure provider is saved with a gateway URL on a private address
      Then the save is refused for its endpoint

    @unit
    Scenario: Testing the connection judges the gateway URL's bound host too
      Given an Azure provider with a gateway URL whose host is bound to a private endpoint
      When its connection is tested
      Then the test is refused for its endpoint

    @unit
    Scenario: A kept gateway URL whose host was bound since is refused on save
      Given an Azure provider saved with a gateway URL
      And that URL's host has since been bound to a private endpoint
      When the provider is saved again with its keys unchanged
      Then the save is refused for its endpoint

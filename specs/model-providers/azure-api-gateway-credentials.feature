Feature: An Azure API gateway is called with the provider's own key

  An Azure provider can route its traffic through an API Management gateway
  (AZURE_API_GATEWAY_BASE_URL). A call to that gateway carries the key saved
  with the provider, and only that key.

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

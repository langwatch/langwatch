Feature: The api-version saved on an Azure OpenAI provider
  An Azure provider saves an api-version for the resource and one for an API
  Management gateway. The /openai/v1 route of a plain Azure resource takes no
  dated version, so the saved one has no effect there. It is sent on the
  deployment route of every other address (azure-own-addresses.feature) and on
  audio transcription. The settings form says where each value is used.

  @integration
  Scenario: The Azure provider drawer says where the api-version is used
    When a customer opens the Azure OpenAI provider settings drawer
    Then the api-version field explains that it is used when the endpoint is a
      gateway or a full deployment address, and not by a plain Azure resource
    And the API Management gateway api-version field explains that it is sent
      with every call to the gateway

  @integration
  Scenario: A non-Azure provider drawer shows no api-version note
    When a customer opens a non-Azure provider's settings drawer
    Then no api-version note appears

  @unit
  Scenario: Direct-mode Azure dispatch uses the customer's configured api-version
    Given an Azure provider configured for direct dispatch with an explicit
      AZURE_OPENAI_API_VERSION
    When the litellm dispatch parameters are prepared for that provider
    Then the resolved api_version equals the customer's configured value

  @unit
  Scenario: Azure API Management gateway mode defaults its own api-version
    Given an Azure provider configured with an API Management gateway base
      URL and no explicit gateway api-version
    When the litellm dispatch parameters are prepared for that provider
    Then the resolved api_version falls back to the gateway-mode default
    And use_azure_gateway is set

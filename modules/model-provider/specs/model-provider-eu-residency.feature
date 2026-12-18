Feature: The platform provider chain keeps LangWatch's own model calls in the EU

  As the operator of LangWatch Cloud
  I want the providers LangWatch dispatches to on its own keys to run only in the EU
  So that the subprocessor list holds: our model calls never leave the EU

  MODEL_DATA_RESIDENCY is an operator setting, "any" by default. With "eu" the platform chain
  keeps only providers it can pin to an EU region: Bedrock in an EU AWS region (AWS_REGION_NAME,
  eu-central-1 when unset) and Vertex AI in an EU location (VERTEXAI_LOCATION). EU means the EU
  member states: London and Zurich regions are left out. OpenAI goes to OpenAI's EU host unless
  OPENAI_BASE_URL names another https endpoint, and Azure stays only with an https
  AZURE_OPENAI_ENDPOINT. Every other provider is left out with a warning at startup.
  A self-hosted install that sets nothing keeps the providers it has today.

  @unit
  Scenario: Without a residency setting the chain is unchanged
    Given MODEL_DATA_RESIDENCY is unset
    When the platform chain is built from the deployment's credentials
    Then every provider holding a credential is offered, as before
    And the Bedrock row names its region, AWS_REGION_NAME or us-east-1, since the gateway needs one

  @unit
  Scenario: EU residency sends the OpenAI and Azure rows to the endpoint the operator placed
    Given MODEL_DATA_RESIDENCY is "eu"
    When the platform chain is built with OpenAI and Azure keys
    Then the OpenAI row carries OPENAI_BASE_URL, OpenAI's EU host when none is set
    And the Azure row stays only when AZURE_OPENAI_ENDPOINT is an https URL, and carries it

  @unit
  Scenario: EU residency drops Anthropic direct and every provider with no EU pin
    Given MODEL_DATA_RESIDENCY is "eu"
    And the deployment holds Anthropic, Gemini and OpenAI keys
    When the platform chain is built
    Then Anthropic and Gemini are left out and named with why
    And OpenAI stays

  @unit
  Scenario: EU residency pins the Bedrock row to an EU region
    Given MODEL_DATA_RESIDENCY is "eu" and the deployment holds a Bedrock key
    When the platform chain is built
    Then the Bedrock row carries AWS_REGION_NAME, eu-central-1 when none is set
    And a configured region outside the EU leaves the Bedrock row out

  @unit
  Scenario: EU residency keeps the Vertex row only in an EU location
    Given MODEL_DATA_RESIDENCY is "eu" and Google service account credentials are set
    When the platform chain is built
    Then the Vertex row stays only when VERTEXAI_LOCATION is an EU location, and carries it
    And with no location or a location outside the EU the Vertex row is left out

  @unit
  Scenario: The gateway row carries the pin beside the credential
    Given a platform chain entry pinned to a region
    When the gateway builds its provider rows
    Then the row's keys hold the credential and the pinned region

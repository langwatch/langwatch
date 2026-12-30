Feature: The gateway keeps the platform's own Bedrock calls in the allowed regions

  As the operator of LangWatch Cloud
  I want the gateway to refuse a platform Bedrock call that could run outside the EU
  So that a missing region or a cross-region model id never sends our traffic to the US

  A platform credential is one the control plane synthesized from LangWatch's own keys (its id
  starts "platform-"). BEDROCK_ALLOWED_REGIONS (comma-separated, set to EU regions on Cloud)
  bounds those credentials only; a customer's own Bedrock credential is never bound by it.
  Without a region Bifrost would sign for us-east-1, so a platform credential must name one.

  @unit
  Scenario: A platform Bedrock credential with no region is refused
    Given a platform Bedrock credential that names no region
    When a request is dispatched on it
    Then it is refused before dispatch as a provider configuration problem

  @unit
  Scenario: A customer's Bedrock credential is never bound by the platform's residency
    Given BEDROCK_ALLOWED_REGIONS is eu-central-1
    And a customer's Bedrock credential with no region or in us-east-1
    When a request for a us. model is dispatched on it
    Then the residency check lets it through

  @unit
  Scenario: With allowed regions a platform credential in another region is refused
    Given BEDROCK_ALLOWED_REGIONS is eu-central-1
    And a platform Bedrock credential in us-east-1
    When a request is dispatched on it
    Then it is refused before dispatch

  @unit
  Scenario: With allowed regions only models that stay inside them are sent
    Given BEDROCK_ALLOWED_REGIONS is eu-central-1,eu-west-1
    And a platform Bedrock credential in eu-central-1
    When the model, or the deployment it maps to, is a us., global. or apac. profile or an ARN in another region
    Then it is refused before dispatch
    And eu. profiles, plain foundation model ids and ARNs in an allowed region are sent

  @unit
  Scenario: Without allowed regions a platform credential with a region is sent
    Given BEDROCK_ALLOWED_REGIONS is unset
    And a platform Bedrock credential in any region
    When a request is dispatched on it
    Then the residency check lets it through

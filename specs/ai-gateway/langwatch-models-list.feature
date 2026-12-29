Feature: A signed-in person lists the LangWatch models and their prices
  As a person connected to the hosted MCP server by signing in
  I want to see which LangWatch models I may call and what each costs
  So that the platform_list_models tool works without an API key

  # The gateway takes API keys and licence tokens, never a person's access token, so the
  # platform answers the same list on GET /api/gateway/v1/langwatch-models (issue 11017).

  @integration
  Scenario: A signed-in person who may call models lists the LangWatch models and their prices
    Given LangWatch models are on for the organization
    And a person whose project role holds models:call, signed in with an access token for that project
    When they ask for the LangWatch models list
    Then each LangWatch model offered on the gateway is listed with its price
    And the list has the gateway's /v1/models shape: object "list", each model object "model" with created 0
    And the list is read for the person's own organization

  @integration
  Scenario: The LangWatch models list asks models:call at the caller's project
    When a caller asks for the LangWatch models list
    Then the door asks models:call at the caller's own reach, never at the organization

  @integration
  Scenario: The LangWatch models list is empty while LangWatch models are off
    Given LangWatch models are off for the organization
    When a person who may call models asks for the list
    Then the list is empty

  @unit
  Scenario: A person without models:call is refused the LangWatch models list
    Given a person whose project role does not hold models:call
    When they ask for the LangWatch models list with their access token
    Then they are refused with "permission_denied" at the project and nothing is listed

  @unit
  Scenario: A person removed from the project is refused with the token they signed in with
    Given a person who signed in while their role held models:call
    And they were removed from the project since
    When they ask again with the same access token
    Then they are refused, their role read again rather than kept from sign-in

  @unit
  Scenario: An expired access token is refused the LangWatch models list
    Given an access token that has expired
    When it asks for the LangWatch models list
    Then it is refused with "invalid_credentials" before any permission is asked

  @unit
  Scenario: An access token never reaches another organization's LangWatch models list
    Given a person's access token bound to a project in their organization
    When the request names another organization's project
    Then the door still acts in the token's own project and organization

@unit
Feature: MCP tools for LangWatch models and credits
  As a coding agent using the LangWatch MCP server
  I want to see which LangWatch models a key can call, what each does and costs, and the credits left
  So that I can pick a model and know whether a call will be paid for before I make it

  Background:
    Given the MCP server is configured with a LangWatch API key, unless a scenario says otherwise

  Scenario: platform_list_models lists each LangWatch model with what it does and its price
    Given the gateway lists "langwatch/instant-preview" and "langwatch/pii-redaction-1" with their pricing
    When the agent calls platform_list_models
    Then the response names each model id
    And says what each model does and which routes answer it
    And shows each model's price in its own unit

  Scenario: platform_list_models calls the gateway that matches the endpoint
    Given the endpoint is LangWatch Cloud and no gateway URL is set
    When the agent calls platform_list_models
    Then the request goes to https://gateway.langwatch.ai/v1/models with the key as a bearer token

  Scenario: platform_list_models refuses to guess the gateway of a self-hosted install
    Given the endpoint is a self-hosted install and no gateway URL is set
    When the agent calls platform_list_models
    Then no request is sent
    And the response says to set LANGWATCH_GATEWAY_URL

  Scenario: platform_list_models shows every price tier with where it applies and when it starts
    Given a LangWatch model priced in tiers by input tokens, one of them charged from a later date
    When the agent calls platform_list_models
    Then each tier shows its input price, its input token boundary and the date it is charged from

  Scenario: platform_list_models refuses a gateway answer with no model list
    Given the gateway answers 200 without a list of models
    When the agent calls platform_list_models
    Then the error has the code "gateway_unexpected_response" and names the gateway URL

  Scenario: platform_list_models reports a gateway refusal by its code
    Given the gateway refuses the key with 400 "project_required"
    When the agent calls platform_list_models
    Then the error names the status and the code "project_required"

  Scenario: platform_list_models lists the models to a signed-in person through the platform
    Given the MCP server runs on a signed-in person's access token
    When the agent calls platform_list_models
    Then the request goes to the platform's LangWatch models route with the token, not to the gateway
    And the response names each model with its price
    And it says calling a model needs a LangWatch API key with models:call, since the gateway does not take the sign-in

  Scenario: platform_list_models asks the platform in a hosted session's project
    Given a hosted MCP session opened with an API key for one of the projects it reaches
    When the agent calls platform_list_models
    Then the platform's models route is asked with that key and that project, never the gateway

  Scenario: platform_list_models explains a caller without models:call
    Given the platform refuses the caller with "permission_denied"
    When the agent calls platform_list_models
    Then the response says models:call is needed in the project, for a person and for a key

  Scenario: platform_get_credits shows the balance, auto top-up and monthly limit
    Given the organization has credits with auto top-up on and a monthly limit
    When the agent calls platform_get_credits
    Then the response shows the balance and who pays
    And shows the auto top-up amount and threshold
    And shows the monthly limit and what was charged this month

  Scenario: platform_get_credits explains a key without organization:view
    Given the key does not hold organization:view at the organization
    When the agent calls platform_get_credits
    Then the response says the key needs organization:view at the organization

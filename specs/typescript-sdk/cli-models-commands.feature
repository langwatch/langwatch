Feature: langwatch models lists LangWatch models, shows credits and tries a model
  As a developer in a terminal
  I want langwatch models list, credits and try
  So that I can see the models, their prices and my balance, and try one, without opening the app

  # Beside `langwatch model-provider`. list and try use the SDK's models helper
  # (specs/typescript-sdk/models-helper.feature) on the AI gateway; credits reads GET /api/credits
  # (enterprise/modules/billing/specs/credits-api.feature). Every command takes -f table|json.
  # The gateway is LANGWATCH_GATEWAY_URL, else the one a login saved for the endpoint in use,
  # else the helper's rule. Issue #10860.

  @unit
  Scenario: models list prints each LangWatch model with its price
    Given the gateway lists "langwatch/evals-preview" at $0.37 per 1M input tokens and "langwatch/pii-redaction-1" at $0.50 per 1M characters
    When I run "langwatch models list"
    Then a table shows each model with its price in its own unit
    And with "-f json" the same models are printed as JSON

  @unit
  Scenario: models credits prints the balance, auto top-up and the monthly limit
    Given the organisation has $18.40 of credits and auto top-up on at $25 below $5 with a $100 monthly limit
    When I run "langwatch models credits"
    Then it prints the balance, that auto top-up is on with its amount and threshold, and the monthly limit
    And with "-f json" the credits read is printed as JSON

  @unit
  Scenario: models credits explains a key that cannot read the organisation's credits
    Given the key is refused with 403 naming organization:view
    When I run "langwatch models credits"
    Then it says the key needs the organization:view permission at the organisation to read credits
    And it exits with code 1

  @unit
  Scenario: models credits says when credits are not offered
    Given the credits read says credits are not available for this organisation, with $3 left
    When I run "langwatch models credits"
    Then it says credits are not available for this organisation
    And it still prints the $3 balance

  @unit
  Scenario: models try asks a model one yes or no question and prints its answer
    When I run "langwatch models try langwatch/evals-preview \"Did the agent answer?\" --input \"The parcel arrives Friday.\""
    Then one Decisions call is sent with the input and the question as one predicate
    And it prints the model's probability for yes

  @unit
  Scenario: models try on the PII model redacts the text
    When I run "langwatch models try langwatch/pii-redaction-1 \"Write to ada@example.com\""
    Then the text is sent to PII redact
    And it prints the redacted text

  @unit
  Scenario: models try prints a gateway refusal in plain words
    Given the gateway refuses with 402 "credits_exhausted" and a message
    When I run "langwatch models try langwatch/evals-preview \"Did the agent answer?\""
    Then it prints the code and the gateway's message
    And it exits with code 1

  @unit
  Scenario: models list sends the key to LANGWATCH_GATEWAY_URL over a saved gateway
    Given a login saved "https://gateway.langwatch.ai" for "https://app.langwatch.ai"
    And LANGWATCH_GATEWAY_URL is "https://gateway.example.com"
    When I run "langwatch models list"
    Then the request goes to "https://gateway.example.com/v1/models"

  @unit
  Scenario: models list ignores a gateway saved for another endpoint
    Given a login saved "https://gateway.langwatch.ai" for "https://app.langwatch.ai"
    And LANGWATCH_ENDPOINT is "https://langwatch.example.com" and LANGWATCH_GATEWAY_URL is unset
    When I run "langwatch models list"
    Then no request is sent to "https://gateway.langwatch.ai"
    And it says to set LANGWATCH_GATEWAY_URL
    And it exits with code 1

  @unit
  Scenario: models try refuses --input on the PII model
    When I run "langwatch models try langwatch/pii-redaction-1 \"Write to ada@example.com\" --input \"other text\""
    Then nothing is sent
    And it says the PII model redacts the text passed as its argument
    And it exits with code 1

  @unit
  Scenario: models try prints a refusal's code on stdout under -f json
    Given the gateway refuses with 402 "credits_exhausted" and a message
    When I run "langwatch models try langwatch/evals-preview \"Did the agent answer?\" -f json"
    Then stdout is one JSON error document whose error code is "credits_exhausted"
    And it exits with code 1

  @unit
  Scenario: models list refuses a named project the gateway would not see
    Given I run "langwatch models list --project other-project"
    Then nothing is sent
    And it says the gateway reads the project from the API key
    And it exits with code 1

  @unit
  Scenario: models try refuses a named project the gateway would not see
    Given I run "langwatch models try langwatch/instant-preview \"Is it urgent?\" --project other-project"
    Then nothing is sent
    And it says the gateway reads the project from the API key
    And it exits with code 1

  @unit
  Scenario: models try says it cannot ask the Judge model
    When I run "langwatch models try langwatch/judge-preview \"Did the agent answer?\""
    Then nothing is sent
    And it says the Judge model answers in a JSON schema on chat completions or Responses
    And it exits with code 1

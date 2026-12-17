Feature: Routing the judge's backend calls through the LangWatch gateway

  As the platform
  I want the router's decisions and LLM legs to call providers through the gateway with one key
  So that model traffic, spend and budgets are central, while the judge's charges stay as they are

  The gateway is optional. It is on only when INSTANT_EVAL_GATEWAY_BASE_URL and the secret
  INSTANT_EVAL_GATEWAY_API_KEY are both set. The hosted classifier leg never uses it. Charges and
  recorded spend come from the judge's pricing table, never from the gateway's own spend.

  @unit
  Scenario: The gateway origin must be https
    Given a deployment names a gateway origin
    When the origin is plaintext
    Then the judge refuses to boot, because the virtual key would travel in clear

  @unit
  Scenario: Both settings route every backend leg through the gateway
    Given the gateway origin and the gateway key are both set
    When the judge's channels are built
    Then the decisions leg and every LLM leg use the gateway key and origin
    And the four provider keys are not used

  @unit
  Scenario: Each leg calls the gateway's matching surface with the virtual key
    Given the gateway is configured
    When the decisions, OpenAI responses, Anthropic messages and Gemini legs are sent
    Then they go to /v1/decisions, /v1/responses, /v1/messages and /v1beta/models/{model}:generateContent
    And each carries the virtual key in the header its surface uses

  @unit
  Scenario: Either setting missing keeps today's direct calls
    Given only one of the gateway origin and the gateway key is set
    When the judge's channels are built
    Then every leg calls its provider with the provider keys, exactly as before

  @unit
  Scenario: A gateway failure is a skip, and the leg timeout still applies
    Given the gateway is configured
    When the gateway answers with an error or does not answer in time
    Then the leg is skipped with the platform's reason and keeps no gateway text

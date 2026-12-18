Feature: Routing the judge's backend calls through the LangWatch gateway

  As the platform
  I want the router's decisions and LLM legs to call providers through the gateway with one key
  So that model traffic, spend and budgets are central, while the judge's charges stay as they are

  The gateway is optional. It is on when INSTANT_EVAL_GATEWAY_BASE_URL and the secret
  INSTANT_EVAL_GATEWAY_API_KEY are both set and the gateway shows the key as not revoked and
  minted with traceContent "structural". The hosted classifier leg never uses it. Charges and
  recorded spend come from the judge's pricing table, never from the gateway's own spend.

  @unit
  Scenario: The gateway origin must be https
    Given a deployment names a gateway origin
    When the origin is plaintext
    Then the judge refuses to boot, because the virtual key would travel in clear

  @unit
  Scenario: Both settings and a structural key route every backend leg through the gateway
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
  Scenario: No gateway setting keeps today's direct calls
    Given neither the gateway origin nor the gateway key is set
    When the judge's channels are built
    Then every leg calls its provider with the provider keys, exactly as before

  @unit
  Scenario: A half-set gateway or a key that is not structural refuses boot
    Given the gateway is asked for but only one setting is set, or the host does not run the judge
    Or the gateway shows the key as unknown, revoked or not minted structural
    When the judge's channels are built, or the key is first checked once the judge has started
    Then boot is refused and no leg falls back to the provider keys

  @unit
  Scenario: The judge boots with the gateway configured, and checks the key once it has started
    Given the gateway origin and a structural gateway key are both set
    When the process builds the judge while its feature APIs are still constructing
    Then the judge is built without reading the key
    And every gateway leg skips until the key is first checked
    And the key is first checked when the process starts, after which the legs send

  @unit
  Scenario: The judge starts while the gateway is unreachable, and its gateway legs open once the key reads as structural
    Given the gateway origin and a structural gateway key are both set
    When the key cannot be read as the process starts
    Then the judge starts, logs the key as unreadable at error, and every gateway leg skips
    And once a read a minute later finds the key structural, the legs send

  @unit
  Scenario: A key lookup that never answers is unreadable, so it cannot hold up start
    Given the gateway origin and a structural gateway key are both set
    When the gateway's key lookup does not answer within its deadline
    Then the key is read as unreadable, the error is logged, and the judge starts with its gateway legs shut

  @unit
  Scenario: The key is read again while the judge runs
    Given the gateway legs are built on a structural key
    When the key is changed to traceContent "content"
    Then within a minute every gateway leg skips and an error is logged

  @unit
  Scenario: A refused gateway key is logged at error
    Given the gateway is configured
    When the gateway answers a leg with 401, 402 or 403
    Then an error naming the gateway key is logged, not only the leg's warning

  @unit
  Scenario: A gateway failure is a skip, and the leg timeout still applies
    Given the gateway is configured
    When the gateway answers with an error or does not answer in time
    Then the leg is skipped with the platform's reason and keeps no gateway text

  @unit
  Scenario: A gateway redirect is never followed
    Given the gateway answers a leg with a redirect
    Then the leg is skipped and the virtual key is sent to no other host

Feature: Routing the judge's backend calls through the LangWatch gateway

  As the platform
  I want the router's decisions and LLM legs to call providers through the gateway with one key
  So that model traffic, spend and budgets are central, while the judge's charges stay as they are

  The gateway is optional. It is on when INSTANT_EVAL_GATEWAY_BASE_URL and the secret
  INSTANT_EVAL_GATEWAY_API_KEY are both set and the gateway shows the key as not revoked and
  minted with traceContent "structural". The hosted classifier leg never uses it. Charges and
  recorded spend come from the judge's pricing table, never from the gateway's own spend.

  No gateway setting, key or outage ever stops LangWatch from starting. A gateway the judge cannot
  use is logged at error under its problem code, and its legs skip without ever calling providers
  directly. A prod secret that set the key before the origin crash-looped the app this way once
  (langwatch-saas #2096).

  @unit
  Scenario: The app starts with a plaintext gateway origin and its gateway legs stay shut
    Given both gateway settings are set
    When the origin is not an https URL
    Then the judge starts and logs "base_url_not_https" at error, because the key would travel in clear
    And every gateway leg skips without sending, and no leg uses the provider keys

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
  Scenario: The app starts with a half-set gateway config and its gateway legs stay shut
    Given the gateway is asked for but only the origin or only the key is set
    When the judge starts
    Then it logs "half_set" at error, and every gateway leg skips without sending
    And no leg uses the provider keys, and a later minute never opens the legs

  @unit
  Scenario: The app starts with the gateway set on a host that does not run the judge, and its gateway legs stay shut
    Given both gateway settings are set on a host that does not run the judge
    When the judge starts
    Then it logs "not_a_judging_host" at error, and every gateway leg skips without sending

  @unit
  Scenario: The app starts with a non-structural key and its gateway legs stay shut until a re-read finds it structural
    Given both gateway settings are set
    When the gateway shows the key as unknown, revoked or not minted structural at start
    Then the judge starts, logs "key_not_structural" at error, and every gateway leg skips without sending
    And once a read a minute later finds the key structural, the legs send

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
    Then the judge starts, logs "key_unreadable" at error, and every gateway leg skips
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
  Scenario: LangWatch's own spent gateway budget is told apart from a busy model
    Given the gateway is configured
    When the gateway answers a leg with 402 "budget_exceeded"
    Then the leg is skipped as "classifier_hosted_limit_reached", never as a rate limit
    And an error naming the spent budget is logged for the operator
    And an evaluation on it is an error that says the fault is LangWatch's, filed under evaluator_internal_error

  @unit
  Scenario: A gateway failure is a skip, and the leg timeout still applies
    Given the gateway is configured
    When the gateway answers with an error or does not answer in time
    Then the leg is skipped with the platform's reason and keeps no gateway text

  @unit
  Scenario: A gateway redirect is never followed
    Given the gateway answers a leg with a redirect
    Then the leg is skipped and the virtual key is sent to no other host

  # The search bar's sentences are free to customers, so LangWatch pays for them. Their own key,
  # INSTANT_EVAL_SEARCH_GATEWAY_API_KEY, carries its own budget in the gateway. With it set they
  # leave the hosted classifier too, whatever the table sends there for other calls.

  @unit
  Scenario: Search bar sentences go on their own gateway key
    Given the gateway origin, the gateway key and a structural search key are set
    And the route table names no hosted classifier
    When a search bar sentence and a check are judged
    Then the sentence is sent with the search key and the check with the gateway key

  @unit
  Scenario: A spent search limit stops only the searches
    Given the gateway origin, the gateway key and a structural search key are set
    And the route table names the hosted classifier and its key is set
    When the gateway answers the search key with 402 "budget_exceeded"
    Then a search bar sentence is skipped as "classifier_hosted_limit_reached"
    And it is never retried on the gateway key nor on the hosted classifier
    And a check is still answered on the gateway key
    And the operator reads a warning that searches reached their own limit, not the checks' spent budget

  @unit
  Scenario: With no search key a search bar sentence goes on the gateway key
    Given the gateway origin and the gateway key are set, and no search key
    When a search bar sentence is judged
    Then it is sent with the gateway key

  @unit
  Scenario: A search key the judge cannot use shuts only the searches
    Given the gateway origin and the gateway key are set
    And the route table names the hosted classifier and its key is set
    When the search key is unknown, revoked, unreadable or not minted structural
    Then a search bar sentence is skipped without being sent on either key or to the hosted classifier
    And a check is still answered on the gateway key

  @unit
  Scenario: A search key moves search bar sentences off the hosted classifier
    Given the route table names the hosted classifier for other calls and its key is set
    When a search bar sentence and a check with no route are judged with a search key set
    Then the sentence is sent with the search key and the hosted classifier is not called for it
    And the hosted classifier answers the check

  @unit
  Scenario: A hosted classifier step is left out of a search bar sentence's route
    Given the route table sends category questions to the hosted classifier first and to another model next
    When a search bar sentence is judged with a search key set
    Then only the other model is asked, with the search key

  @unit
  Scenario: A search bar sentence whose models are down is skipped
    Given the route table names the hosted classifier and its key is set
    When the gateway fails every call made with the search key
    Then a search bar sentence is skipped and neither the hosted classifier nor the gateway key is used

  @unit
  Scenario: With no search key a search bar sentence stays on the hosted classifier
    Given the route table names the hosted classifier and its key is set, and no search key
    When a search bar sentence is judged
    Then the hosted classifier answers it and the gateway is not called

  @unit
  Scenario: A route table that leaves searches no other model skips them and says so at start
    Given a search key is set
    When the route table, or its absence, leaves category questions to the hosted classifier alone
    Then the judge starts and logs "smart_search_unanswered" at error
    And a search bar sentence is skipped and the hosted classifier is not called for it

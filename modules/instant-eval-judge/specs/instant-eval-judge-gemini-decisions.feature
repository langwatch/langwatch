Feature: A route table backend may be a Gemini decisions model

  As the platform
  I want a decisions backend that names a Gemini model to post to the gateway's Gemini surface
  So that Gemini Decision 2 can answer a routed slot, with the same key, guard and skip rules

  A `decisions` backend whose model is a Gemini id (`gemini-` prefix) speaks the Gemini decisions
  wire to the gateway's /v1beta/decisions, with the model in the JSON body. Any other decisions
  model keeps the OpenAI wire to /v1/decisions. Prices come from the route pricing entry. There
  is no direct Gemini key for this leg, so the gateway must be configured (ADR-190 decision 16).

  @unit
  Scenario: A Gemini decisions backend is accepted and a bad model is refused
    Given a route table with a decisions backend naming a Gemini model
    When the table is parsed
    Then it is accepted
    And a model with a path, a query or a parent directory in it is refused, naming the backend

  @unit
  Scenario: The Gemini decisions wire is posted to the gateway's Gemini surface
    Given the gateway is configured
    When a Gemini decisions backend answers a leg
    Then the call goes to /v1beta/decisions with the model, input and questions in the body
    And the virtual key travels in x-goog-api-key
    And the answer and its input tokens are read back

  @unit
  Scenario: A gateway error on the Gemini surface is a skip
    Given the gateway is configured
    When it answers a Gemini decisions leg with a budget, key, unknown model or outage error
    Then the leg is skipped with the platform's reason, as on the other gateway legs

  @unit
  Scenario: A Gemini decisions backend without the gateway starts with that leg shut
    Given a route table with a Gemini decisions backend
    When neither gateway setting is set, whatever decisions or OpenAI key the install holds
    Then the judge starts and logs "route_needs_gateway" at error, naming the backend and the gateway settings
    And that backend is switched off and calls nothing; a decisions key never counts as holding it

  @unit
  Scenario: A route table naming gateway backends starts on a gateway the settings cannot honour, with its gateway legs shut
    Given a route table with a Gemini decisions backend and an Anthropic backend with no provider key
    When only the gateway key is set, or the gateway origin is plaintext
    Then the judge starts, logging the gateway problem, and the Gemini backend as needing the gateway
    And every gateway leg skips as unavailable

  @unit
  Scenario: The GD2-first table routes through its Gemini backend
    Given the GD2-first route table and pricing
    When they are checked for boot with the gateway on
    Then there are no issues
    And a balanced scenario judgement plans the Gemini decisions backend first

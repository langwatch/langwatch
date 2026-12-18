Feature: The judge's own model calls stay in the EU

  As the platform
  I want every routed leg the judge sends on LangWatch's keys to be processed in the EU
  So that the subprocessor list holds: model calls made for a customer never leave the EU

  Off the gateway, only OpenAI has an EU host the judge can call directly. The Anthropic and
  Gemini legs reach the EU only through the LangWatch gateway, whose virtual key holds EU
  credentials (Bedrock in an EU region, Vertex in an EU location). A leg with no EU endpoint
  skips; it never stops the app from starting.

  @unit
  Scenario: The OpenAI legs call OpenAI's EU host by default
    Given no gateway and no OpenAI origin setting
    When the OpenAI Responses and decisions legs are sent
    Then they go to https://eu.api.openai.com

  @unit
  Scenario: An operator may name the OpenAI origin the direct legs use
    Given INSTANT_EVAL_OPENAI_BASE_URL is an https URL
    When the OpenAI legs are sent without the gateway
    Then they go to that origin

  @unit
  Scenario: An unusable OpenAI origin falls back to the EU host
    Given INSTANT_EVAL_OPENAI_BASE_URL is not an https URL
    When the judge's channels are built
    Then an error is logged and the OpenAI legs use https://eu.api.openai.com
    And the app still starts

  @unit
  Scenario: The Anthropic and Gemini legs never call their vendors directly
    Given no gateway is configured
    And the judge holds an Anthropic or a Gemini key
    When an Anthropic messages or Gemini generateContent leg is sent
    Then it skips as not configured without sending anything
    And a warning names the leg

  @unit
  Scenario: Through the gateway the Anthropic and Gemini legs still run
    Given the gateway is configured
    When an Anthropic messages or Gemini generateContent leg is sent
    Then it goes to the gateway's matching surface, never to the vendor's own host

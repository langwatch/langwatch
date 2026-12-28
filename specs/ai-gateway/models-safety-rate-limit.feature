Feature: A safety limit per organisation on LangWatch models calls
  As LangWatch
  I want one organisation's calls to LangWatch models capped at a requests-per-minute ceiling
  So that a runaway client cannot flood the models every other organisation shares

  # LangWatch models calls (System One, Decisions, PII detect and redact) take the
  # hosted path, not the dispatch pipeline, so a virtual key's rate limit never
  # applied to them. The ceiling is per organisation and per gateway replica, held
  # in memory: with N replicas an organisation can send up to N times it.
  # LW_GATEWAY_MODELS_ORG_RPM sets it; 0 turns it off.

  Background:
    Given the gateway's LangWatch models limit is 3 requests per minute
    And an organisation whose project key may call LangWatch models

  @unit
  Scenario: calls within the limit are served
    When the organisation makes 3 LangWatch models calls in a minute
    Then all 3 reach the models

  @unit
  Scenario: a call over the limit is refused with 429 rate_limited before it reaches the models
    Given the organisation made 3 LangWatch models calls this minute
    When it makes a 4th
    Then the gateway answers 429 with the code "rate_limited"
    And the message names the organisation's LangWatch models limit
    And the call is not sent to the models, so it is not charged

  @unit
  Scenario: the limit is shared by every project, not counted per key
    Given two projects of the same organisation, each with its own key
    When together they make 4 LangWatch models calls in a minute
    Then the 4th is refused with 429 rate_limited
    And another organisation's call in the same minute is served

  @unit
  Scenario: the limit applies only to LangWatch models calls
    Given the organisation is at its LangWatch models limit
    When a virtual key of the same organisation asks for an Instant Evals judgement
    Then the call is served

  @unit
  Scenario: a limit of 0 turns the safety limit off
    Given the gateway's LangWatch models limit is 0
    When an organisation makes 10 LangWatch models calls in a minute
    Then all 10 reach the models

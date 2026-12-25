Feature: The gateway's PII endpoints find and mask personal data with PII Redaction 1
  As a developer handling customer text
  I want POST /v1/pii/detect and /v1/pii/redact on the gateway with my LangWatch API key
  So that personal data is found or masked by LangWatch's PII model
  And so I pay per character only after my organization accepted the price

  # New code: pii_price_not_accepted. The in-product redaction falls back to
  # Presidio silently; the public endpoints refuse instead.
  # A free organization past its first $1.00 of Strict is refused with pii_free_allowance_used
  # (402): modules/data-privacy/specs/pii-strict-free-allowance.feature.

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization
    And a LangWatch API key that may call LangWatch models
    And an organization admin accepted the PII Redaction 1 price

  @unit
  Scenario: Detect returns each piece of personal data with its type and place
    When the client POSTs /v1/pii/detect with a text holding a name, an email and a phone number
    Then the call goes to the control plane's LangWatch models door as operation "pii-detect"
    And the response lists each entity with its type, start and end

  @unit
  Scenario: Redact returns the text with personal data masked by type
    When the client POSTs /v1/pii/redact with a text holding a name and an email
    Then the response text has the name and the email replaced by their type markers
    And the rest of the text is unchanged

  @unit
  Scenario: A PII call is charged per character
    When the client POSTs /v1/pii/redact with a 2,000 character text
    Then exactly one priced fact is recorded at 2,000 characters times the PII price per character

  @unit @regression
  Scenario: A PII call whose charge cannot be recorded answers no cost
    Given the priced fact is refused on every retry, with no write left that could still land
    When the client POSTs /v1/pii/redact
    Then the response text is redacted as usual
    And the response usage reports a cost of 0, since nothing is billed
    And no priced fact is recorded

  @unit
  Scenario: A PII call is refused until the price is accepted
    Given no organization admin accepted the PII Redaction 1 price
    When the client POSTs /v1/pii/detect
    Then the call is refused with code "pii_price_not_accepted"
    And nothing is charged

  @unit
  Scenario: A malformed PII body is refused and not charged
    When the client POSTs /v1/pii/redact with no text
    Then the response is 400
    And nothing is charged

  @unit
  Scenario: A redact call the model could not answer is not charged
    Given the PII model returns no redacted text
    When the client POSTs /v1/pii/redact
    Then the call is refused with code "hosted_service_unavailable"
    And nothing is charged

  @unit
  Scenario: A detect call the model could not answer is not charged
    Given the PII model returns no list of findings
    When the client POSTs /v1/pii/detect
    Then the call is refused with code "hosted_service_unavailable"
    And nothing is charged

  @unit
  Scenario: A PII call the model failed on is not charged
    Given the PII model fails or times out
    When the client POSTs /v1/pii/redact
    Then the call is refused with code "hosted_service_unavailable"
    And nothing is charged

  @unit
  Scenario: A PII text longer than one model call takes is refused and not charged
    When the client POSTs /v1/pii/redact with a text of 8,001 characters
    Then the response is 413 with code "payload_too_large"
    And nothing is charged

  @unit
  Scenario: A PII call is refused while the PII model is off for the organization
    Given the PII model is switched off for the organization
    When the client POSTs /v1/pii/detect
    Then the call is refused with code "hosted_service_unavailable"
    And nothing is charged

  @unit
  Scenario: A PII call carrying an Idempotency-Key is refused before it runs
    When the client POSTs /v1/pii/detect or /v1/pii/redact with the header "Idempotency-Key"
    Then the response is 400 with code "operation_unsupported"
    And the message names Idempotency-Key and says replay is not supported yet
    And the PII model is not called and nothing is charged

  @unit
  Scenario: The same PII call sent twice without an Idempotency-Key runs and is charged twice
    When the client POSTs the same /v1/pii/redact call twice without an Idempotency-Key
    Then the model answers both calls
    And two priced facts are recorded

Feature: PII Redaction in Trace Processing

  Background:
    Given the trace processing pipeline is running

  @unit
  Scenario: Redacts PII from known attribute keys
    Given a span with attribute "gen_ai.prompt" containing "user@email.com"
    When the span is processed with PII redaction level "STRICT"
    Then the attribute value is redacted

  @unit
  Scenario: Operator kill switch skips the strict analysis-service redaction
    Given the strict PII analysis-service redaction is turned off by the operator
    And a span with no resolvable privacy policy
    When the span is processed at any PII redaction level
    Then no redaction occurs

  @unit
  Scenario: Skips redaction when level is DISABLED
    Given a span with PII-bearing attributes
    When the span is processed with PII redaction level "DISABLED"
    Then no redaction occurs

  @unit
  Scenario: Scans all string attributes for PII
    Given a span with attribute "custom.sdk.input" containing PII
    When the span is processed with PII redaction level "STRICT"
    Then the attribute value is redacted

  @unit
  Scenario: Redacts PII from resource attributes
    Given a span with resource attribute "langwatch.metadata.custom" containing PII
    When the span is processed with PII redaction level "STRICT"
    Then the resource attribute value is redacted

  @unit
  Scenario: Sends all string values in a single batch call
    Given a span with multiple string attributes containing PII
    When the span is processed with PII redaction level "STRICT"
    Then a single batch PII detection call is made for all values

  @unit
  Scenario: Does not mutate original command data
    Given a command with span data
    When the command is handled with PII redaction
    Then the original command data is unchanged

  @unit
  Scenario: An attribute past the span's limit keeps its redacted head and the truncation marker
    Given a span with one normal attribute and one attribute that crosses the max PII redaction length
    When the span is processed with PII redaction level "STRICT"
    Then the normal attribute is redacted
    And the crossing attribute is stored as its redacted head followed by "[TRUNCATED]"
    And the span does NOT have attribute "langwatch.reserved.pii_redaction_status"

  @unit
  Scenario: Does not mark span when all attributes are within size
    Given a span with attribute "gen_ai.prompt" within the max PII redaction length
    When the span is processed with PII redaction level "STRICT"
    Then the span does NOT have attribute "langwatch.reserved.pii_redaction_status"

  @unit
  Scenario: Strips user-submitted langwatch.reserved.* attributes from spans
    Given a span with user-submitted attribute "langwatch.reserved.pii_redaction_status"
    When the span is recorded
    Then the attribute is stripped before processing
    And an error is logged

  @unit
  Scenario: Trace summary separates partial and fully-skipped span IDs
    Given a trace with spans where:
      | span    | pii_redaction_status |
      | span-1  | partial              |
      | span-2  | none                 |
      | span-3  | (not set)            |
    When the trace summary is computed
    Then the trace summary attributes contain:
      | attribute key                                        | span IDs  |
      | langwatch.reserved.pii_redaction_partial_span_ids    | ["span-1"] |
      | langwatch.reserved.pii_redaction_skipped_span_ids    | ["span-2"] |

Feature: Redacting values in a numbered list
  As a privacy-conscious customer
  I want personal data in a numbered list redacted
  So that the number in front of a value does not keep it readable

  # "1 4111 1111 1111 1111" reads as one long number, which fails the card
  # check. Each line is now also read without its list number.
  #
  # Bindings: packages/redaction/src/__tests__/listNumbers.unit.test.ts and
  # modules/data-privacy/process/src/rules/__tests__/pii-national-id-findings.rules.unit.test.ts

  @unit
  Scenario: A value after a list number is redacted
    When a trace is ingested or a session report written whose text is a numbered
      list of card numbers, phone numbers or national IDs they each look for
    Then every value is redacted
    And the rest of the list stays, but a phone number may take a leading 1 with it

  @unit
  Scenario: Numbers that are not personal data stay in a list
    When the lines of a list hold timestamps, dates, versions or counts
    Then they are redacted no more than they are outside a list

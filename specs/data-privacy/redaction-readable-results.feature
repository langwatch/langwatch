Feature: Redacted text that still reads right
  As someone who reads a redacted trace
  I want each marker whole and in its place
  So that I can tell what was there and nothing else is lost with it

  # Bindings: packages/redaction/src/__tests__/redactionReadability.unit.test.ts

  @unit
  Scenario: Members named by personal data keep names of their own
    When a trace is ingested whose input is a JSON object with two email
      addresses as member names
    Then the first name is stored as "[EMAIL_ADDRESS]" and the second as "[EMAIL_ADDRESS_2]"
    And so are those of JSON inside a JSON string
    And a reader of the stored JSON sees every member

  @unit
  Scenario: A marker in place of a whole array keeps its brackets
    Given a project with a custom secret pattern that matches a JSON array of numbers
    When a trace is ingested whose input holds such an array
    Then each number is stored as a quoted "[SECRET]"

  @unit
  Scenario: The second half of a login is redacted with the credential before it
    When a trace is ingested whose text joins a credential and more text with a colon
    Then both are redacted
    And a line number, a port or a short word after the colon stays

  @unit
  Scenario: A card number that touches a letter is redacted whole
    When a trace is ingested whose text has a card number in groups directly
      against a letter
    Then the whole card number is redacted and the letter stays
    And the digits of an id that look like a card number stay

  @unit
  Scenario: Digits are left to an IBAN only when its country has such IBANs
    Given a policy with an exception for an IBAN whose digits hold a card number
    When JSON text holds that IBAN in groups
    Then it stays when its country has IBANs of that length
    And the card number is redacted when it does not

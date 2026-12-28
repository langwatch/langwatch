Feature: The support address in an error message is a link

  Error copy arrives as plain text. Where it names our support address, the
  reader can open an email from the message itself.

  @integration
  Scenario: The support address in a sentence opens a new email
    When a sentence that names "support@langwatch.ai" is shown
    Then the address is a link that opens an email to it
    And the rest of the sentence reads as written

  @integration
  Scenario: Other addresses stay plain text
    When a sentence that names another address is shown
    Then the sentence has no link

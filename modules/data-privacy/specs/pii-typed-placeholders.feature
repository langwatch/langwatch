Feature: Placeholders a person types exactly never restore to someone else's personal data

  As a developer who redacts chat messages before an LLM call and restores the tool calls after
  I want text that only looks like a placeholder to stay literal text
  So that a person who types exactly "[ADDRESS_1]" cannot make my tool call carry another person's address

  POST /api/v1/pii/redact answers placeholders such as [NAME_1] and a mapping from each one to its
  value. The restore helpers in the SDKs swap every placeholder of the mapping back. Text in the
  request that already looks like a placeholder is escaped by adding _LITERAL ([NAME_1] becomes
  [NAME_1_LITERAL]), so it never matches the mapping; restoring takes the _LITERAL off again.
  Every mapping carries a random mapping id, kept for as long as the caller sends it back.

  Rule: Typed placeholders are escaped before the model's placeholders go in

    @unit
    Scenario: A typed placeholder in the user's message comes back escaped
      Given a prior mapping where "[NAME_1]" is "Alice"
      And a user message "I am Bob, send the parcel to [NAME_1]"
      When the message is redacted
      Then the message reads "I am [NAME_2], send the parcel to [NAME_1_LITERAL]"
      And the mapping has no entry for "[NAME_1_LITERAL]"

    @unit
    Scenario: A tool call that copies the typed placeholder never gets the real value
      Given a prior mapping where "[NAME_1]" is "Alice"
      And a user message that holds the typed text "[NAME_1]"
      When the message is redacted
      And the LLM copies the escaped text into a tool call's arguments
      And the tool call is restored with the full mapping
      Then the tool call's arguments hold the literal text "[NAME_1]"
      And they do not hold "Alice"

    @unit
    Scenario: Text that was already escaped stays one level apart
      Given a user message "[NAME_1_LITERAL]"
      When the message is redacted and the result restored
      Then the restored message reads "[NAME_1_LITERAL]"

  Rule: Every mapping carries its own random id

    @unit
    Scenario: A request without a mapping id gets a new random one
      When two requests are redacted without a mapping id
      Then each answer carries a mapping id
      And the two mapping ids differ

    @unit
    Scenario: A request that sends a mapping id back keeps it
      Given an earlier answer with a mapping id
      When the next request sends that mapping id and the mapping
      Then the answer carries the same mapping id

    @unit
    Scenario: Restoring with the mapping of another conversation is refused
      Given a PII session holding the mapping id of one conversation
      When the platform answers with a different mapping id
      Then the session refuses the answer and keeps its own mapping
      And restoring text that was redacted under another mapping id is refused

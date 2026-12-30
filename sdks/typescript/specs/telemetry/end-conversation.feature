# Decisions: dev/docs/adr/260-online-evaluation-conversation-level.md, decision 3.
# The platform side: modules/trace/specs/conversation-ended-attribute.feature.
# The Python SDK asserts the same behaviour with langwatch.end_conversation().

@telemetry
Feature: The SDK marks the trace that ends a conversation
  As a developer whose agent knows when a conversation is over
  I want one call that marks the current trace as the end of its conversation
  So that a conversation-level online evaluation judges it without waiting for the quiet minutes

  @unit
  Scenario: Ending the conversation on a span sets the reserved attribute
    Given a LangWatch span
    When endConversation is called on it
    Then the span carries langwatch.conversation.ended set to true

  @unit
  Scenario: Ending the conversation without a span reference marks the active span
    Given an active span
    When the exported endConversation function is called
    Then the active span carries langwatch.conversation.ended set to true

  @unit
  Scenario: Ending the conversation with no active span does nothing
    Given no span is active
    When the exported endConversation function is called
    Then nothing is recorded and no error is raised

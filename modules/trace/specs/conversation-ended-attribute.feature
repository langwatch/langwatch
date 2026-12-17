Feature: A span marks the end of its conversation

  A trace says its conversation is over by setting the reserved span attribute
  langwatch.conversation.ended to true (a boolean, or the string "true") on any of its spans.
  Ingestion keeps it as a plain span attribute; nothing is added to the trace tables.

  Online evaluation matching (phase 2) reads the tools a trace called and whether its
  conversation ended from the spans of the trace being matched, at match time, bounded by
  tenant and trace id. Storing a column for every trace of every project would cost more than
  that read, so no trace column holds either.

  Background:
    Given a project sending traces

  @unit
  Scenario: A span keeps the reserved conversation end mark
    Given a span with langwatch.conversation.ended set to true
    When its attributes are canonicalised
    Then the span still carries langwatch.conversation.ended as true

  @unimplemented
  Scenario: Online evaluation matching reads a trace's conversation end from its spans
    Given an online evaluation that runs only once a conversation has ended
    And a trace one of whose spans sets langwatch.conversation.ended to true
    When the online evaluation matches the trace
    Then it reads the mark from that trace's spans, filtered by tenant and trace id
    And the trace is matched

  @unimplemented
  Scenario: Online evaluation matching reads a trace's tool names from its spans
    Given an online evaluation that runs only on traces that called "issue_refund"
    And a trace with a tool span whose gen_ai.tool.name is "issue_refund"
    When the online evaluation matches the trace
    Then it reads the tool names from that trace's spans, filtered by tenant and trace id
    And the trace is matched

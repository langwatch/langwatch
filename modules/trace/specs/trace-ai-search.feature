Feature: AI search turns plain words into a trace query
  The explorer's Ask AI and Enter-on-a-sentence send the words to the
  project's `traces.ai_search` model and run the query it answers.
  Ported from main's tracesV2 aiQuery, aiAction and routeSearch.

  @unit
  Scenario: Ask AI answers a query the explorer applies
    Given a project whose AI search model answers "status:error" for "traces with errors"
    When a viewer asks AI for "traces with errors"
    Then the answer is a query to apply, "status:error"
    And the model was asked on the project's `traces.ai_search` feature

  @unit
  Scenario: The AI search procedures hand the viewer's proof to the trace module
    Given a viewer with `traces:view` on the project
    When they ask AI, compose a query or press Enter on a sentence
    Then the trace module answers each with the viewer's proof, protections and time window
    And the procedure returns its answer unchanged

  @unit
  Scenario: AI search never shows the model a facet value the viewer may not list
    Given a failed tool call whose error text is a trace's error message
    When a viewer who cannot see tool calls asks AI or composes a query
    Then the model's prompt holds no sample of that error text
    And for a viewer who can see tool calls the prompt still samples it

  @unit
  Scenario: AI search names no event to the model that is restricted from the viewer
    Given a rule restricts the type of an event, which tracked events are named by
    When a viewer it holds back presses Enter on a sentence
    Then the model's prompt holds no event name
    And for a viewer the rule does not hold back it lists the event names

  @unit
  Scenario: A process composed without a model refuses AI search by name
    Given a trace module composed with no model seam
    When a viewer asks AI for "traces with errors"
    Then the call is refused with `service_unavailable`

  @unit
  Scenario: The composed trace module carries the model seam
    Given the trace module composed from its peers
    Then AI search reaches the model provider peer

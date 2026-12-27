Feature: Dropping content from log records and metrics

  Coding agents send prompts, answers and tool runs as log records, and OpenTelemetry's GenAI
  events and Spring AI do the same. A category set to `drop`, or a custom attribute rule, removes
  that text before the record is prepared for storage, so no copy of it is ever written.

  Removing text cannot be undone, so only known places for content are emptied: an application's
  own log line keeps its text. What cannot be read well enough to be cut is removed whole.

  @unit
  Scenario: Dropped content leaves no copy in a coding agent's log records
    Given a project that drops every content category
    When Claude Code records carrying a prompt, an answer, a tool run and raw model bodies arrive
    Then none of that text is left on any record
    And each record says which categories were dropped

  @unit
  Scenario: A dropped record keeps its counts, cost and model
    Given a project that drops every content category
    When a model call's record and its raw answer arrive
    Then the tokens, cost, model, ids and event name are kept
    And the answer keeps its token usage without its text

  @unit
  Scenario: Records are untouched where nothing is dropped
    Given a project that captures every content category
    When coding agent records arrive
    Then they are exactly what was sent

  @unit
  Scenario: Each category removes only its own part of a coding agent's record
    Given a project that drops one content category
    When a prompt, an answer and a raw request with a system prompt and tool calls arrive
    Then only the text of that category is gone

  @unit
  Scenario: A raw body that cannot be read is removed whole
    Given a project that drops system instructions only
    When a raw request arrives cut off by the sender's size limit
    Then the whole body is removed

  @unit
  Scenario: A narrower rule that captures keeps the text of its own project
    Given an organization that drops input and a project whose own rule captures it
    When a prompt arrives for that project
    Then the prompt is kept

  @unit
  Scenario: Every coding agent's records lose dropped content
    Given a project that drops every content category
    When Codex, Gemini CLI, Grok and opencode records arrive under their own event and key names
    Then none of their text is left

  @unit
  Scenario: GenAI message events and Spring AI prompt logs lose their bodies
    Given a project that drops every content category
    When a GenAI message event and a Spring AI prompt log arrive
    Then their bodies are removed

  @unit
  Scenario: Dropped content is found inside lists and objects
    Given a project that drops a category and an attribute pattern
    When a record carries a conversation as a list and a matching attribute inside an object
    Then the dropped turns and the matching entry are gone
    And numbers and booleans beside them keep their type

  @unit
  Scenario: An application's own log line keeps its text
    Given a project that drops every content category
    When a service that is not a coding agent sends a log line
    Then its message and attributes are kept

  @unit
  Scenario: Metrics lose dropped attributes and keep their values
    Given a project that drops every content category and an attribute pattern
    When a coding agent's metric carries an error text and a matching attribute
    Then both are removed from its data points and exemplars
    And the value, the model and the other attributes are kept

  @unit
  Scenario: Records are refused when the drop rules cannot be read
    Given a project whose privacy policy cannot be read
    When log records or metrics arrive
    Then the drop fails instead of letting the content through

  @unit
  Scenario: The enforcement switch set to off leaves records whole
    Given a deployment that turned enforcement off
    When a record arrives for a project that drops input
    Then it is exactly what was sent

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
  Scenario: A role is read before a rule removes it
    Given a project that drops system prompts and the role of every message by a custom rule
    When a record carries a conversation as a list
    Then its system turn is gone
    And no role is left on the other turns

  @unit
  Scenario: A custom rule finds a turn at the number it was sent with
    Given a project that drops system prompts and the first message's content by a custom rule
    When a record carries a conversation whose first turn is a system prompt
    Then the system turn is gone
    And the turn after it keeps its content

  @unit
  Scenario: An application's own log line keeps its text
    Given a project that drops every content category
    When a service that is not a coding agent sends a log line
    Then its message and attributes are kept

  @unit
  Scenario: A logger named after an AI library is not a coding agent
    Given a project that drops every content category
    When an application logs under a scope such as "app.services.gemini_client"
    Then its message, errors and attributes are kept
    And the same is true of its metrics

  @unit
  Scenario: An application's own input and output fields are kept
    Given a project that drops every content category
    When a log that is not AI content carries the plain fields "input" and "output"
    Then both are kept
    And namespaced content such as "gen_ai.input.messages" is removed

  @unit
  Scenario: An event named twice loses what either name implies
    Given a project that drops output
    When a record's own field says it is a prompt and its "event.name" says it is a raw answer
    Then the raw answer is removed

  @unit
  Scenario: A name that says nothing about content does not widen the drop
    Given a project that drops only output
    When Codex sends a prompt whose own field names a place in its source code
    Then the prompt is kept, as its "event.name" says where the content is
    And every content field is removed when neither name is known

  @unit
  Scenario: Only the event's own name is kept as a body
    Given a project that drops every content category
    When a prompt event arrives whose body is a text that ends with the event's name
    Then the body is removed

  @unit
  Scenario: A custom rule's removals are named on the record
    Given a project whose only drop rule is an attribute pattern
    When a record carries a matching attribute
    Then the record names the attribute that was removed, never its value

  @unit
  Scenario: Numbered turns are dropped by their role
    Given a project that drops system instructions and tool calls
    When a conversation arrives with one attribute per part of each turn
    Then every part of the system turn and of the tool calls is gone
    And the person's turn is kept

  @unit
  Scenario: Tool calls are dropped from a message sent as JSON text
    Given a project that drops tool calls
    When a GenAI message event arrives with its body as JSON text
    Then its tool calls are removed and its answer is kept
    And a body that was cut off is removed whole

  @unit
  Scenario: A malformed entry does not refuse the other records
    Given a project that drops system instructions
    When one record of a request has an entry whose key is not a text
    Then the other records still lose their dropped content

  @unit
  Scenario: Points that only dropped text told apart stay separate
    Given a project whose rule drops an attribute
    When a request carries two series that differ only by that attribute, their resource's or scope's
    Then the later series carries one number on all its points
    And the same point sent twice still counts once

  @unit
  Scenario: Long attributes do not make the numbering of series slow
    Given a resource with a very long attribute and thousands of points
    When their series are told apart
    Then each point is compared by a key whose length does not depend on the attributes

  @unit
  Scenario: A tool's output is not read as a conversation
    Given a project that drops only system prompts
    When Codex sends a tool result with one JSON object per line
    Then its output is kept as it was sent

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

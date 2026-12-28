Feature: Dropping the text of GenAI message events and Spring AI content logs

  Some SDKs send the conversation as GenAI message events, `gen_ai.user.message`,
  `gen_ai.choice` and the like, with the text in plain fields such as `content`
  and `message`. Strands Agents does this on span events, and the same events can
  arrive as log records. Spring AI writes prompts, answers, retrieved documents
  and image prompts as log lines, one logger each.

  A span event and a log record of the same name follow one table of event name
  to category, and each Spring AI logger has the categories of what it writes.
  The match is on the event or logger name only: a project's own event with a field called
  `content` keeps it.

  @unit
  Scenario: A GenAI message span event loses the text in its plain fields
    Given a project that drops every content category
    When a Strands span arrives whose message events hold their text in content and message
    Then no event keeps its text in any field the Strands or Logfire reading takes it from

  @unit
  Scenario: Every place the Strands SDK adds a message event loses its text by category
    Given each place the Strands tracer adds a message event, with every attribute it writes there
    When a project drops one content category at a time
    Then each attribute holding text or a tool value goes under its own categories
    And a tool's result goes when Output or Tool calls is dropped
    And the role, id and finish reason stay

  @unit
  Scenario: A message span event follows the category of its log version
    Given a project that drops one content category
    When a span arrives with one event of each GenAI message name
    Then only the events of that category lose their text

  @unit
  Scenario: A project's own span event keeps a field called content
    Given a project that drops every content category
    When a span arrives with an event of the project's own name holding content and message
    Then the event keeps both

  @unit
  Scenario: Message span events are stored as sent where nothing is dropped
    Given a project that drops no content category
    When a Strands span with message events arrives
    Then the span is exactly as it was sent

  @unit
  Scenario: A GenAI message log record loses the text in its content or message attribute
    Given a project that drops every content category
    When GenAI message log records arrive with their text as attributes
    Then no record keeps its text

  @unit
  Scenario: Every Spring AI content logger loses its body under its category
    Given a project that drops one content category
    When each Spring AI content logger sends a line
    Then only the lines of that category lose their body

  @unit
  Scenario: Stored GenAI message records are found by the text fields the drop removes
    Given records stored before a category was set to drop
    When the stored records are counted for that category
    Then a GenAI message record holding its text in content or message counts
    And an application's own record with those fields does not

  @unit
  Scenario: Spring AI content logs are stored as sent where nothing is dropped
    Given a project that drops no content category
    When each Spring AI content logger sends a line
    Then every line is exactly as it was sent

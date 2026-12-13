Feature: What to evaluate in the online evaluation editor
  Behind release_online_evaluations_editor the online evaluations page opens a new editor at
  /:project/online-evaluations/new. Its "What to evaluate" section shows one LangWatchQL
  statement three ways: Plain words (one sentence of tokens), Variables (filters and variables
  as rows) and Query (the statement itself). Every view edits the same statement. Each edit is
  parsed through monitor.describeQuery after a short pause (parse only, no ClickHouse), and the
  sentence and rows are drawn from that parse. A condition the vocabulary does not know shows as
  one "Custom condition" token. Under the section the cost strip shows matched traces, model
  calls and cost a day from evaluations.estimateOnlineEvaluationCost (ADR-243). ADR-235.

  Background:
    Given a project with release_online_evaluations_foundations and release_online_evaluations_editor on

  @integration
  Scenario: The online evaluations page opens the new editor
    When a member who manages evaluations opens the online evaluations page
    Then the header offers the new editor beside "New online evaluation"
    And choosing it opens /<project>/online-evaluations/new

  @integration
  Scenario: Without the flag the page offers only the drawer
    Given release_online_evaluations_editor is off for the project
    When a member opens the online evaluations page
    Then the header offers no new editor
    And opening the editor address shows that the editor is not on for this project

  @integration
  Scenario: A new evaluation starts from a statement that reads the input and the output
    When the editor opens
    Then Plain words reads "Every trace, the judge reads the input and the output."
    And the Query tab holds the same statement over traces

  @integration
  Scenario: Typing in the Query tab is parsed after a pause
    Given the Query tab is open
    When the member types a condition on a metadata attribute
    Then monitor.describeQuery is asked once, for the last statement typed, after the pause
    And Plain words reads the condition as a token, such as "Metadata channel = web"

  @integration
  Scenario: A condition the vocabulary does not know is one Custom condition token
    When the statement holds a condition that describe marks as custom
    Then Plain words shows it as one "Custom condition" token
    And the token shows the condition's SQL

  @integration
  Scenario: Adding a condition in Plain words prints it into the query
    When the member adds the condition "Input mentions refund" from the sentence
    Then the Query tab holds "positionCaseInsensitive(CapturedInput, 'refund') > 0" in its WHERE
    And the sentence shows the new token at once, before describe answers

  @integration
  Scenario: Removing a filter in Variables removes it from the query
    Given a statement with two conditions
    When the member removes one in the Variables tab
    Then the Query tab keeps only the other condition

  @integration
  Scenario: Adding a variable in Variables selects it in the query
    When the member adds "The trace as readable text" as a variable
    Then the Query tab selects "llm_readable_trace(TraceId, 8000) AS trace"
    And Plain words reads it among what the judge reads

  @integration
  Scenario: A statement that does not parse keeps the last good sentence and names the issue
    When the member types a statement that describe refuses with an issue at a line and column
    Then the Query tab shows the issue's message and its line and column
    And Plain words and Variables keep the last statement that parsed and ask to fix the query first

  @integration
  Scenario: A statement written in words that does not parse names the issue where it was written
    Given the editor is open in Plain words
    When a variable is added that the parse refuses
    Then Plain words says the query cannot be saved and names the issue
    And the sentence stays editable so the variable can be removed
    And the cost strip waits for a statement that parses
    And Open Query shows the same issue in the Query tab

  @integration
  Scenario: An empty statement is not sent
    When the member clears the Query tab
    Then nothing is sent to describe
    And the editor asks for a statement

  @integration
  Scenario: A parse that fails to answer says so and offers a retry
    When monitor.describeQuery fails
    Then the section says the query could not be checked and offers Retry

  @integration
  Scenario: The cost strip estimates the statement after a pause
    When a statement parses
    Then the strip shows matched traces, model calls and cost a day, and the window they were counted on

  @integration
  Scenario: The cost strip says when it cannot estimate
    When the estimate answers an issue, or fails
    Then the strip shows no figures and says why

  @unit
  Scenario: Each vocabulary condition reads as plain words and prints back to the same condition
    When a condition on metadata, a model, the trace name, the cost, the duration, a text search or a span name is read as words
    Then it reads as its field, operator and value
    And printing those words gives back the condition

  @unit
  Scenario: A value with a quote prints as a safe string literal
    When the member writes the value "it's" for a metadata condition
    Then the printed condition escapes the quote

  @unit
  Scenario: Variables print as aliased selections and keep their names unique
    When a variable is added whose name is already taken
    Then it gets the next free name
    And the statement selects TraceId first, then each variable as "<expression> AS <name>"

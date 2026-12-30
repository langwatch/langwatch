Feature: Describe a stored LangWatchQL statement

  AnalyticsApi.describeLangWatchQLStatement judges a statement with the project's own protections,
  tool calls included, and describes it: the one view it reads, its WHERE split on
  the top-level ANDs into conditions with their source text and structure, and its projection
  with the app function each alias calls. It only parses; nothing runs on ClickHouse. A refusal is
  an answer with issues, never a thrown error. See dev/docs/adr/235-online-evaluation-query.md.

  @unit
  Scenario: A statement over traces is described condition by condition
    Given the statement "SELECT llm_readable_trace(TraceId) AS conversation FROM traces WHERE Attributes['metadata.channel'] = 'web' AND TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'issue_refund')"
    When it is described
    Then it reads the view "traces"
    And it has two conditions, the metadata comparison and the spans subquery
    And the spans subquery names the view "spans" and its own condition on SpanName
    And the alias "conversation" calls the app function "llm_readable_trace"

  @unit
  Scenario: Period parameters are listed and bind without a window
    Given a statement whose WHERE reads OccurredAt from the dashboard period parameters
    When it is described
    Then it is valid and lists both parameters

  @unit
  Scenario: SQL that does not parse is refused with the parser's issue
    Given the statement "SELECT FROM WHERE"
    When it is described
    Then it is not valid and the issue code is "PARSE_FAILED"

  @unit
  Scenario: A refusal for hidden content names what the project lacks
    Given a project whose data privacy rules restrict captured input
    When a statement reading captured input is described
    Then the refusal names input as what is missing

  @unit
  Scenario: A statement described as a saved query's background run reads tool calls
    Given a project whose data privacy rules restrict tool calls and nothing else
    When a statement that reads tool calls is described for whoever saves it
    Then it is refused
    When it is described as the saved query's own background run
    Then it is valid, and a saver who may not see cost is still refused the cost

  @unit
  Scenario: A statement LangWatch wrote itself is described whatever the privacy rules say
    Given a project whose data privacy rules restrict input, output and tool calls
    When a statement reading input is described as LangWatch's own
    Then it is valid, also while the privacy policy cannot be read
    And the same statement described for whoever saves it is refused

  @unit
  Scenario: A column the view does not have is refused by name
    Given the statement "SELECT TraceId FROM traces WHERE NoSuchColumn = 'x'"
    When it is described
    Then it is not valid and the issue code is "UNKNOWN_COLUMN"
    And the same holds for a projection aliased with its own name and for a WITH expression

  @unit
  Scenario: PREWHERE conditions are described with the WHERE ones
    Given the statement "SELECT TraceId FROM traces PREWHERE TraceName = 'web' WHERE has(Models, 'gpt-6-luna')"
    When it is described
    Then its conditions are the PREWHERE condition followed by the WHERE one

  @unit
  Scenario: A statement that also groups is described by its WHERE alone
    Given the statement "SELECT TraceId FROM traces WHERE TraceName = 'web' GROUP BY TraceId"
    When it is described
    Then its only condition is the WHERE text, so a consumer can tell the GROUP BY was left out

  @unit
  Scenario: The GROUP BY expressions are listed as written
    Given the statement "SELECT TraceName, count() AS value FROM traces WHERE SpanCount > 1 GROUP BY TraceName"
    When it is described
    Then it lists "TraceName" as its GROUP BY
    And a statement with GROUP BY ALL lists "ALL", and one without a GROUP BY lists none

  @unit
  Scenario: Clauses that cut rows past the WHERE are told apart
    Given the statement "SELECT TraceId FROM evaluations WHERE Passed = 0 GROUP BY TraceId HAVING count() > 5"
    When it is described
    Then it lists "count() > 5" as filtering after the WHERE
    And a subquery with its own LIMIT or HAVING is marked as narrowed, and one without is not

  @unit
  Scenario: An integer literal keeps the digits it was written with
    Given a condition comparing with 9007199254740993, past the largest exact number
    When it is described
    Then the literal is the text 9007199254740993, while a small integer stays a number

  @unit
  Scenario: A column a subquery's view does not have is refused too
    Given a spans subquery that names a column spans does not have
    When it is described
    Then it is not valid and the issue code is "UNKNOWN_COLUMN"

  @unit
  Scenario: A statement reading more than one view is refused
    Given a statement that joins traces with spans
    When it is described
    Then it is not valid and the issue code is "NOT_ONE_VIEW"

  @unit
  Scenario: A table that is not a LangWatchQL view is refused by the policy
    Given a statement that reads system.tables
    When it is described
    Then it is not valid and the issue carries the policy's code

  @unit
  Scenario: The statements an online evaluation's follow-up actions write are valid
    Given the every-fail, dataset and pass-rate statements the follow-up actions row writes
    When each is described
    Then each is valid over the evaluations view

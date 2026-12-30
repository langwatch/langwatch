Feature: Setting up an online evaluation's query without the editor
  A coding agent sets up an online evaluation over the REST API, the CLI or the MCP server. It
  asks for the query the editor would start with, checks its own query before saving it and counts
  what it matches, with the same checks and the same limits as the editor. Create and update keep
  the meaning they had: a create without a query applies no default.

  @unit
  Scenario: The default query is the one the editor starts with
    Given the levels trace, conversation and batch
    When the default query is asked for at each level
    Then it is the statement the editor prints for a new online evaluation at that level
    And it keeps application traffic only
    And at conversation level it comes with the editor's own end rule

  @unit
  Scenario: The older level name thread asks for the conversation default
    When the default query is asked for at level thread
    Then the answer is the one of level conversation

  @integration
  Scenario: The REST API answers the default query of a level
    Given a project with release_online_evaluations_editor on
    When the defaults of level conversation are read over REST
    Then the answer carries the query, the names it selects and the end rule
    And it says the project can save a query

  @integration
  Scenario: The defaults say when the project cannot save a query yet
    Given a project with release_online_evaluations_editor off
    When the defaults of level trace are read over REST
    Then the answer says the project cannot save a query

  @unit
  Scenario: Each kind of evaluator says which names it reads from the query
    Given an LLM judge, PII detection, a deterministic, a code and a workflow evaluator
    When what each reads from the query is asked for
    Then a judge reads the names in its prompt, except system_instructions
    And PII detection reads input or output, one being enough
    And a deterministic evaluator reads its column
    And a code or workflow evaluator reads its required inputs
    And each answers the engine its calls are priced as
    And each answers the checkType its online evaluation is saved with

  @unit
  Scenario: A built-in evaluator with only optional inputs reads any one of them
    Given a built-in evaluator that requires no input, such as langevals/competitor_blocklist
    When what it reads from the query is asked for
    Then it reads its optional inputs, one being enough
    And a query that selects none of them is said to miss them

  @unit
  Scenario: A judge whose prompt names no variable reads the trace's content
    Given an LLM or decision judge whose prompt has no {{name}}
    When what it reads from the query is asked for
    Then it reads input, output or contexts, one being enough

  @unit
  Scenario: A judge written as messages reads the names its messages hold
    Given an LLM judge whose user message names a variable its system prompt does not
    When what it reads from the query is asked for
    Then it reads that variable

  @unit
  Scenario: A judge's nested settings replace its older top-level ones
    Given a judge with both nested settings and older top-level fields
    When what it reads from the query is asked for
    Then only the nested settings count

  @unit
  Scenario: A decision model is priced for every question it asks
    Given a decision judge with four extra questions and reason codes
    When what it reads from the query is asked for
    Then its engine asks six questions
    And the estimate accepts them

  @integration
  Scenario: The defaults answer what an evaluator reads
    When the defaults are read over REST with an evaluator id
    Then the answer carries that evaluator's checkType and the names it reads
    And it names the ones the default query does not select

  @integration
  Scenario: The defaults for an evaluator the project does not have are refused
    When the defaults are read over REST with an unknown evaluator id
    Then the request is refused with 404 evaluator_not_found

  @integration
  Scenario: The defaults of a level that does not exist are refused
    When the defaults of level "session" are read over REST
    Then the request is refused with 422 validation_error

  @integration
  Scenario: The REST API checks a query without saving it
    Given a project with release_online_evaluations_editor on
    When a valid query is sent to be checked over REST
    Then the answer is valid with its match plan
    And no online evaluation is created

  @integration
  Scenario: The REST check answers every issue of an invalid query
    When a query that does not parse is sent to be checked over REST
    Then the request succeeds with valid false
    And the issue names its field, its code and the line and column

  @integration
  Scenario: Checking a query needs permission to view evaluations
    Given a key that cannot view evaluations
    When the defaults are read or a query is checked over REST
    Then each request is refused with 403

  @integration
  Scenario: A create without a query applies no default
    Given a project with release_online_evaluations_editor on
    When an online evaluation is created over REST without a query
    Then it is stored without a query or an end rule, as before

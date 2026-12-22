Feature: The upgrade moves online evaluations onto LangWatch engines and queries
  The tenant step monitor:move-to-queries walks one organization at a time. For each online
  evaluation it moves its evaluator onto a LangWatch engine (EvaluatorApi.moveToEngines), lets the
  stored check type follow the evaluator type of the version the monitor runs, and, only where the
  preconditions judge every trace, writes the query that judges exactly the same traces. Everything
  else stays on its preconditions with a reason. It never changes enabled, preconditions, mappings,
  sample or parameters. ADR-271 (dev/docs/adr/271-online-evaluations-move-to-engines-and-queries.md).

  Background:
    Given an organization with a project holding online evaluations

  @unit
  Scenario: A trace-level evaluation with empty preconditions gets the every-trace query
    Given an enabled trace-level online evaluation whose preconditions are an empty list
    When the move runs for the organization
    Then its query reads "SELECT TraceId FROM traces" as the editor prints it
    And its match plan is a version 2 streaming plan with no conditions and no variables
    And its enabled state, preconditions, mappings, sample and parameters are unchanged

  @unit
  Scenario: The every-trace statement passes the real statement describer
    Given the real LangWatchQL statement describer
    When the moved query is described for a trace-level evaluation
    Then it is valid and derives a streaming plan with no conditions and no variables

  @unit
  Scenario: Preconditions that do not judge every trace stay with a reason
    Given trace-level online evaluations whose first precondition is metadata.user_id is "Alice", input matches_regex "^refund", input contains "refund", or the legacy {} some monitors stored
    When the move runs for the organization
    Then their queries stay empty
    And the report leaves them with "case_insensitive_match", "regex_match", "field_without_query_form" and "preconditions_unreadable"

  @unit
  Scenario: A conversation-level evaluation stays on its preconditions
    Given an online evaluation at conversation level with empty preconditions
    When the move runs for the organization
    Then its query stays empty
    And the report leaves it with the reason "conversation_runtime_differs"

  @unit
  Scenario: Guardrails and manual evaluations are reported but get no query
    Given a guardrail and a manually run evaluation with empty preconditions
    When the move runs for the organization
    Then neither gets a query
    And the report leaves both with the reason "not_online"

  @unit
  Scenario: An evaluation with its own query settings or a query engine stays
    Given a trace-level evaluation with a daily cap and no query
    And a trace-level evaluation whose evaluator runs the query engine
    When the move runs for the organization
    Then neither gets a query
    And the report leaves them with "query_settings_present" and "runs_query_engine"

  @unit
  Scenario: The check type follows a moved evaluator
    Given a monitor whose language detection evaluator the move turns into a yes or no question
    When the move runs for the organization
    Then the monitor's check type reads "langevals/llm_boolean"
    And a monitor whose evaluator the move left keeps its check type

  @unit
  Scenario: Moved evaluations keep their enabled state
    Given one enabled and one disabled trace-level evaluation with empty preconditions
    When the move runs for the organization
    Then both get the every-trace query
    And the first stays enabled and the second stays disabled

  @unit
  Scenario: On Cloud a project waits for the editor flag
    Given LangWatch Cloud
    And a project with release_online_evaluations_editor off
    When the move runs for the organization
    Then nothing in that project is written, its evaluators included
    And the report lists the project as held with "editor_flag_off"
    And the step holds the organization for a person

  @unit
  Scenario: On Cloud an unreadable editor flag keeps the organization pending
    Given LangWatch Cloud
    And a project whose release_online_evaluations_editor cannot be read
    When the move runs for the organization
    Then nothing in that project is written
    And the report lists the project as held with "editor_flag_unreadable"
    And the step keeps the organization pending, so the next pass asks again

  @unit
  Scenario: Self-hosted moves whatever the editor flag says
    Given a self-hosted install with release_online_evaluations_editor off
    When the move runs for the organization
    Then the every-trace query is written
    And the step finalizes the organization

  @unit
  Scenario: Running the move twice is running it once
    Given the move ran for the organization
    When it runs again
    Then nothing is written
    And the report shows the moved evaluations as already having a query

  @unit
  Scenario: A dry run writes nothing and reports what it would do
    When the move runs as a dry run
    Then no monitor and no evaluator changes
    And the report shows the statement each evaluation would get

  @unit
  Scenario: A monitor saved while the move runs is left for the next pass
    Given a monitor that is saved after the move read it
    When the move writes it
    Then the write is refused and the report holds it with "changed_during_move"
    And the step keeps the organization pending so the next pass retries it

  @unit
  Scenario: Editing the preconditions of a moved evaluation clears the moved query
    Given a moved evaluation
    When a write without a query sets preconditions that do not judge every trace
    Then its query and match plan are cleared, with the editor flag on or off
    And it runs on its new preconditions

  @unit
  Scenario: A write that keeps the preconditions keeps the moved query
    Given a moved evaluation
    When a write without a query renames it and keeps its preconditions
    Then its query and match plan stay as they were

  @unit
  Scenario: A moved query runs as its preconditions while the editor flag is off
    Given a monitor whose query is the move's mapping of its own preconditions, with no daily cap
    Then queryRunsAsPreconditions is true for it
    And it is false for a query the editor saved with a daily cap or other conditions

  @unit
  Scenario: The move's classifier decides from a dumped monitor row alone
    Given a monitor row as a JSON dump of the Monitor table holds it, with the evaluator it runs when known
    When classifyMonitorMove reads it
    Then it answers already_has_query, mapped with the statement, or left with the reason
    And the upgrade step reads the same answer for the same row

  @unit
  Scenario: The report names ids, types and reasons only
    When the move runs for the organization
    Then each report item carries the project, monitor and evaluator ids, the level, the execution mode, enabled, the check type before and after, the evaluator move item, and the query outcome with its reason and statement
    And no monitor or evaluator name

  @integration
  Scenario: The move's write on Postgres keeps everything else and refuses a stale revision
    Given a monitor row in Postgres without a query
    When the move records its check type and query at the row's revision
    Then only the check type, query and match plan change and updatedAt stays
    And a second write at that revision, or one over a stored query, is refused

  @unit
  Scenario: The monitor module declares the move as an organization tenant step
    When the worker collects the installed migration steps
    Then monitor:move-to-queries is a background tenant step on the organization axis
    And it runs automatically on self-hosted and is enrolled by an operator on Cloud

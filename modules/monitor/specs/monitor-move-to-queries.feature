Feature: The upgrade moves online evaluations onto LangWatch engines and queries
  The tenant step monitor:move-to-queries walks one organization at a time. For each online
  evaluation it moves its evaluator onto a LangWatch engine (EvaluatorApi.moveToEngines), lets the
  stored check type follow the evaluator type of the version the monitor runs, and writes the
  every-trace query (trace level) or the conversation statement with a quiet end (conversation
  level). The preconditions stay and the runtime checks them after the query matches, so they never
  block a move. What has no exact move stays with a reason. It never changes
  enabled, preconditions, mappings, sample or parameters, also for paid PII detection. ADR-274 (dev/docs/adr/274-online-evaluations-move-to-engines-and-queries.md).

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
  Scenario: A trace-level evaluation keeps its preconditions under the every-trace query
    Given trace-level online evaluations whose preconditions compare text, match a regex or read input
    When the move runs for the organization
    Then each gets the every-trace query and its preconditions are unchanged
    And the report shows each as mapped with no notes

  @unit
  Scenario: Preconditions the runtime cannot read stay with a reason
    Given a trace-level online evaluation storing the legacy {} or a rule the runtime does not parse
    When the move runs for the organization
    Then its query stays empty
    And the report leaves it with "preconditions_unreadable"

  @unit
  Scenario: A conversation-level evaluation gets the conversation statement and a quiet end
    Given an online evaluation at conversation level with preconditions and an idle timeout of 300 seconds
    When the move runs for the organization
    Then its query reads "SELECT TraceId, ConversationId FROM conversations" as the editor prints it
    And its end rule ends the conversation after 5 quiet minutes, with no end attribute and no condition
    And its match plan judges each conversation end with no conditions and no variables
    And its preconditions, idle timeout and sample are unchanged
    And the report notes "conversation_late_end" and "conversation_end_by_time", and "conversation_sample_subset" when the sample is below 1

  @unit
  Scenario: A conversation-level evaluation without an exact quiet end stays
    Given conversation-level evaluations with no idle timeout, an idle timeout of 0, one that is not whole minutes, and one over 7 days
    When the move runs for the organization
    Then their queries stay empty
    And the report leaves them with "conversation_idle_timeout_missing" or "conversation_idle_timeout_unsupported"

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
    And one with a stored end rule or schedule this release cannot read is left with "query_settings_present", the setting kept

  @unit
  Scenario: The check type follows a moved evaluator
    Given a monitor whose evaluator the move writes under another evaluator type
    When the move runs for the organization
    Then the monitor's check type reads the moved version's type
    And a monitor whose evaluator the move left keeps its check type
    And each monitor's report names the evaluator version it runs, its label's when that label stayed on an older version
    And while that move waits on a model or a licence, the monitor still gets its query
    And the organization ends migrated with no hold, the reason in its report, so a later pass updates the check type

  @unit
  Scenario: An unreadable PII model access keeps the organization pending
    Given a monitor whose PII detection evaluator the move cannot check against the PII model access
    When the move runs for the organization
    Then the evaluator is left with reason "pii_access_unreadable"
    And the step keeps the organization pending, so the next pass asks again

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
    Then no evaluator in that project moves and no evaluation there gets a query
    And the query-only precondition is the only thing the move writes there
    And the report lists the project as held with "editor_flag_off"
    And the step holds the organization for a person

  @unit
  Scenario: An organization without a project says so in its report
    Given LangWatch Cloud
    And an organization with no project yet
    When each monitor move step runs for it
    Then the step finishes, and its report counts no project
    And once it has a project with the editor flag off, the next run holds it for a person and counts that project

  @unit
  Scenario: On Cloud an unreadable editor flag keeps the organization pending
    Given LangWatch Cloud
    And a project whose release_online_evaluations_editor cannot be read
    When the move runs for the organization
    Then no evaluator in that project moves and no evaluation there gets a query
    And the query-only precondition is the only thing the move writes there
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
  Scenario: A patch that does not name the check type keeps the one the move wrote
    Given a member's patch that read an evaluation before the move changed its check type
    When the patch is written after the move
    Then the evaluation keeps the check type the move wrote
    And one the system created stays system-created
    And a patch that names a check type writes it

  @unit
  Scenario: An edit made while the move waits is carried over
    Given evaluations not moved yet, with the editor flag on
    When a member changes one's name, sample, conditions and mappings, and another's idle timeout
    And the move runs after that
    Then each moves with the values last saved, and its query and quiet end follow them

  @unit
  Scenario: Editing a moved evaluation so the move would not map it clears the moved query
    Given a moved trace-level and a moved conversation-level evaluation
    When a write without a query sets preconditions the runtime cannot read, or changes the idle timeout
    Then the query, its end rule and its match plan are cleared, with the editor flag on or off
    And the idle timeout stays as written, so it runs on its preconditions on the thread path
    And a write that sends an end rule of its own still needs the editor flag

  @unit
  Scenario: A write that keeps the preconditions keeps the moved query
    Given a moved evaluation
    When a write without a query renames it, or sets other preconditions the runtime reads
    Then its query and match plan stay as they were

  @unit
  Scenario: A write that names the preconditions makes a query match answer to them
    Given an evaluation that had a query before the move, with preconditions stored beside it
    When a patch renames it without naming the preconditions
    Then a query match still decides alone, as before (ADR-239)
    And once a write names the preconditions, or the move gives the evaluation its query, a match answers to them too
    And an evaluation without a query that a write gives its first query answers to its preconditions from then on

  @unit
  Scenario: An evaluation written with a query judges nothing on the old path
    Given an online evaluation saved with a query that is not the move's mapping of its preconditions
    When it is created, updated or patched
    Then its stored preconditions end with "traces.error is query_only", which no trace meets on any release from 3.18.1
    And the old path, on an older release or with release_online_evaluations_editor off, judges nothing for it
    And a reader never sees that precondition, and a later write keeps it once
    And a query match never reads it
    And a monitor without a query, or with the move's own mapping, never stores it
    And a write that keeps some of the query settings retries once when another write changed them after it read them
    And publishing its experiment again keeps that precondition, since the query stays

  @unit
  Scenario: The move marks an editor-saved query that predates the query-only precondition
    Given an online evaluation the editor saved with its own query and empty preconditions, without the query-only precondition
    When the move runs, on a project held for its editor flag too
    Then its stored preconditions become "traces.error is query_only" alone, its updatedAt kept
    And the report notes "query_only_marked" for it, and a dry run reports it without writing
    And a moved evaluation, or one with its own preconditions, is left as it is
    And a second pass changes nothing

  @unit
  Scenario: A moved query runs as its preconditions while the editor flag is off
    Given a monitor whose query and end rule are the move's mapping of its level, preconditions and idle timeout, with no daily cap
    Then queryRunsAsPreconditions is true for it
    And it is false for a query the editor saved with a daily cap or other conditions, or an end rule the idle timeout does not give

  @unit
  Scenario: The move's classifier decides from a dumped monitor row alone
    Given a monitor row as a JSON dump of the Monitor table holds it, with the evaluator it runs when known
    When classifyMonitorMove reads it
    Then it answers already_has_query, mapped with the statement, or left with the reason
    And the upgrade step reads the same answer for the same row

  @unit
  Scenario: A Data privacy rule does not hold the move
    Given a project whose data privacy rules restrict what the moved statement reads
    When the move runs for the organization
    Then its online evaluations are moved and the organization is settled

  @unit
  Scenario: A refused statement holds its own evaluation and no other project
    Given an organization with two projects, one of which refuses the moved statement
    When the move runs for the organization
    Then the online evaluations of the other project are moved
    And the report holds the refused one as "statement_refused" with its project and monitor
    And the organization is tried again on a later pass, which moves it once the statement is accepted

  @unit
  Scenario: An archived project does not stop the move of its organization's evaluations
    Given an organization with an online evaluation in a live project and one in an archived project
    When either monitor step runs for the organization
    Then the online evaluation of the live project is moved
    And the one of the archived project stays as it was
    And the organization is finalized

  @unit
  Scenario: The report names ids, types and reasons only
    When the move runs for the organization
    Then each report item carries the project, monitor and evaluator ids, the level, the execution mode, enabled, the check type before and after, the evaluator move item, and the query outcome with its reason, statement and notes
    And no monitor or evaluator name

  @integration
  Scenario: The move's write on Postgres keeps everything else and refuses a stale revision
    Given a monitor row in Postgres without a query
    When the move records its check type and query at the row's revision
    Then only the check type, query, match plan and end rule change and updatedAt stays
    And a second write at that revision, or one over a stored query, is refused
    And a write that read the check type before another pass moved it is refused, query or not

  @unit
  Scenario: The monitor module declares the move as an organization tenant step
    When the worker collects the installed migration steps
    Then monitor:move-to-queries, monitor:move-retired-evaluators and monitor:move-dropped-evaluators are background tenant steps on the organization axis
    And each runs automatically for every organization, on self-hosted and on Cloud
    And each waits until no process of an older release is running
    And each opens an organization again that finished before it had a project

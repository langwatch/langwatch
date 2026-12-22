Feature: A trace-level online evaluation's match plan decides which traces it judges
  Behind release_online_evaluations_editor, a trace-level monitor that carries a query is judged
  on a settled trace only when its stored match plan says so. Each plan condition is a filter in
  the trace filter language, checked in memory through TraceApi.matchesFilterQuery on the trace's
  summary and, when the plan needs them, its span names and types, bounded by tenant and trace id.
  A condition on another monitor's result waits for the micro-batch, since that run is usually not
  done when the trace settles. The query's variables fill the evaluator from what
  the arriving trace already has. Sampling stays a hash of the monitor and trace ids. Monitors with
  no query run on their preconditions as before. A monitor with a query judges nothing while the
  project has the flag off: the editor saves its preconditions empty, and empty preconditions
  would judge every trace with no daily cap. ADR-239 (dev/docs/adr/239-online-evaluation-trace-matching.md).

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: A trace that meets every condition of the plan is judged
    Given a trace-level monitor whose plan filters on a metadata attribute and a model
    And a settled trace with that attribute and that model
    When the evaluation is prepared
    Then it is ready to judge

  @unit
  Scenario: A trace that misses a condition of the plan is not judged
    Given a trace-level monitor whose plan filters on a metadata attribute and a model
    And a settled trace with that attribute but another model
    When the evaluation is prepared
    Then it is dropped because the query did not match
    And no result is recorded for it

  @unit
  Scenario: The plan decides instead of the preconditions
    Given a trace-level monitor with a query whose old preconditions would refuse the trace
    And a settled trace that meets every condition of the plan
    When the evaluation is prepared
    Then it is ready to judge

  @unit
  Scenario: Without the flag a monitor with a query judges nothing
    Given the project has release_online_evaluations_editor off
    And a trace-level monitor with a query and the empty preconditions the editor saves
    When the evaluation is prepared
    Then it is dropped because its query runs only while the editor is on
    And no trace summary is read for the plan and no result is recorded

  @unit
  Scenario: A query the upgrade moved from empty preconditions runs on them without the flag
    Given the project has release_online_evaluations_editor off
    And a trace-level online evaluation whose query is the every-trace query the upgrade wrote from its empty preconditions
    And it has no daily cap, end rule or schedule
    When the evaluation is prepared
    Then it is judged on its preconditions, as before the upgrade
    And a query the editor wrote, even one that starts the same, still judges nothing

  @unit
  Scenario: A flag that cannot be read judges nothing for a monitor with a query
    Given the editor flag cannot be read for the project
    And a trace-level monitor with a query and the empty preconditions the editor saves
    When the evaluation is prepared
    Then it is dropped because its query runs only while the editor is on

  @unit
  Scenario: A monitor without a query runs on its preconditions
    Given a trace-level monitor with no query
    When the evaluation is prepared
    Then its preconditions decide as before

  @unit
  Scenario: A conversation-level monitor keeps its own path
    Given a conversation-level monitor with a query
    When the evaluation is prepared
    Then its preconditions decide as before

  @unit
  Scenario: A span condition reads the span names of the matched trace
    Given a trace-level monitor whose plan needs a span named "issue_refund"
    And a settled trace with a span named "issue_refund"
    When the evaluation is prepared
    Then the trace's span names and types are read for that trace only
    And it is ready to judge

  @unit
  Scenario: A trace too large to read whole is not judged on part of its spans
    Given a trace-level monitor whose plan needs a span condition
    And the trace has more spans than the span read returns
    When the evaluation is prepared
    Then it is dropped because the trace's spans could not be read whole

  @unit
  Scenario: A plan without span conditions reads no span names
    Given a trace-level monitor whose plan filters on a metadata attribute only
    When the evaluation is prepared
    Then no span names are read

  @unit
  Scenario: A condition on another monitor's result waits for the micro-batch
    Given a trace-level monitor whose query needs evaluator "monitor-a" to have labelled the trace "refund"
    When the evaluation is prepared
    Then it is dropped because the plan waits for the micro-batch
    And no trace summary is read for the plan

  @unit
  Scenario: A plan that needs the micro-batch judges nothing on the arriving trace
    Given a trace-level monitor whose plan mode is microbatch
    When the evaluation is prepared on its first attempt
    Then it is dropped because the plan waits for the micro-batch
    And no result is recorded for it
    And no trace summary is read for the plan

  @unit
  Scenario: A plan derived before the trace filters judges nothing until the monitor is saved again
    Given a trace-level monitor whose stored plan has no trace filters
    When the evaluation is prepared
    Then it is dropped because the plan must be saved again

  @unit
  Scenario: A trace whose summary cannot be read is not judged
    Given a trace-level monitor with a streaming plan
    And the trace's summary cannot be found
    When the evaluation is prepared
    Then it is dropped because the trace could not be read

  @unit
  Scenario: The query's variables fill the evaluator
    Given a trace-level monitor whose query selects the captured input as "question" and the LLM-readable trace as "transcript"
    And a settled trace that meets the plan
    When the evaluation is prepared
    Then the evaluator reads "question" from the trace input and "transcript" from the formatted trace

  @unit
  Scenario: A readable trace with a literal token budget is judged on arrival
    Given a trace-level monitor whose query selects llm_readable_trace(TraceId, 8000) as "trace"
    And a settled trace that meets the plan
    When the evaluation is prepared
    Then it is judged on the arriving trace
    And the evaluator reads "trace" from the formatted trace with a budget of 8000 tokens

  @unit
  Scenario: A readable trace with a literal token budget renders under that budget
    Given an evaluator reading the formatted trace with a budget of 2000 tokens
    And a judge whose own budget is 8000 tokens
    When the evaluator's data is built
    Then the readable trace is rendered under 2000 tokens
    And a variable budget above the judge's is held to the judge's

  @unit
  Scenario: A plan without variables keeps the evaluator's own mappings
    Given a trace-level monitor whose query selects no aliased variable
    And a settled trace that meets the plan
    When the evaluation is prepared
    Then the evaluator reads the monitor's own mappings

  @unit
  Scenario: Sampling is decided by the trace id before anything is read
    Given a trace-level monitor with a streaming plan and a sample rate of one half
    When the same trace is prepared twice
    Then both times give the same sampling decision
    And a trace sampled out reads no trace summary, spans or results

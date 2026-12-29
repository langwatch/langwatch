Feature: An online evaluation is defined by a LangWatchQL query
  Behind release_online_evaluations_editor a monitor carries a query (one LangWatchQL
  statement over traces), a level (trace, conversation or batch), an end rule, a schedule and a
  daily cap in USD. The monitor module asks analytics to describe the statement
  (AnalyticsApi.describeLangWatchQLStatement) and derives a match plan from the conditions: which
  ones run on the arriving trace, which need a one-minute micro-batch, the conversation, or the
  scheduled window. Each condition also carries its form in the trace filter language, which the
  trace-level runtime checks on the arriving trace behind release_online_evaluations_editor.
  ADR-235 (dev/docs/adr/235-online-evaluation-query.md), ADR-239
  (dev/docs/adr/239-online-evaluation-trace-matching.md).

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: The query is stored with the match plan derived from it
    When a trace-level monitor is saved with a query filtering on a metadata attribute and a model
    Then the monitor stores the query
    And its match plan runs both conditions on the arriving trace in streaming mode

  @unit
  Scenario: A condition outside the vocabulary moves the plan to a micro-batch
    When a trace-level monitor is saved with a condition the vocabulary does not recognise
    Then that condition is kept as custom and runs on a one-minute trace micro-batch
    And the plan's mode is microbatch

  @unit
  Scenario: Each vocabulary condition carries its trace filter
    When a trace-level monitor is saved with conditions on a metadata attribute, the trace name, the cost, a model and a span name
    Then each condition carries the same condition in the trace filter language
    And the plan's mode is streaming
    And a condition on another evaluation's label carries its trace filter too, though it waits for the micro-batch

  @unit
  Scenario: A negated condition keeps a missing value out
    When a trace-level monitor is saved with "Attributes['metadata.channel'] != 'web'"
    Then the condition's trace filter negates the whole equality

  @unit
  Scenario: A vocabulary condition the trace filter language cannot say exactly runs in the micro-batch
    When a trace-level monitor is saved with a text search on the captured input, two conditions on one span, a list of scores, or two conditions on one result column of another evaluation
    Then that condition keeps its vocabulary kind
    And it has no trace filter and runs on a one-minute trace micro-batch

  @unit
  Scenario: A value the trace filter language would read differently is not translated
    When a trace-level monitor is saved with a model name holding a wildcard star, or a negative cost
    Then the condition has no trace filter and runs on a one-minute trace micro-batch

  @unit
  Scenario: A variable the arriving trace already has names where it is read from
    When a trace-level monitor is saved selecting the captured input, the captured output and the LLM-readable trace
    Then each variable names its source on the arriving trace
    And the plan's mode is streaming

  @unit
  Scenario: The LLM-readable trace with a literal token budget is read on arrival
    When a trace-level monitor is saved selecting llm_readable_trace(TraceId, 8000) as "trace"
    Then the variable's source is the LLM-readable trace, its budget of 8000 tokens read from its text
    And the plan's mode is streaming
    And the stored plan holds no field an earlier release would refuse

  @unit
  Scenario: A variable only ClickHouse can compute moves the plan to the micro-batch
    When a trace-level monitor is saved selecting llm_messages(TraceId), or llm_readable_trace(TraceId) with a budget that is not a whole-number literal, as a variable
    Then the variable has no source
    And the plan's mode is microbatch

  @unit
  Scenario: A micro-batch statement that does not output TraceId is refused
    When a trace-level monitor whose plan runs in the micro-batch is saved with a query selecting TraceId under another name
    Then the save is refused with query_trace_id_missing, since each run finds its matches by TraceId
    And the same statement selecting TraceId as its own column is saved

  @unit
  Scenario: A deterministic check whose query outputs no TraceId is refused on a streaming plan
    Given a trace-level query whose plan streams, selecting "CapturedOutput AS matched" and no TraceId
    When a monitor with the check type langwatch/query is saved with it
    Then the save is refused with query_trace_id_missing, since a deterministic check always runs on the micro-batch
    And the same query saved with a judge check type is accepted on its streaming plan
    And switching an existing judge monitor on that query to langwatch/query is refused the same way
    And a monitor whose check type names a judge but whose evaluator runs the query engine is refused the same way, on create and when only its evaluator changes

  @unit
  Scenario: An evaluation leaving the query engine is checked for the judge it names
    Given a deterministic monitor whose evaluator runs the query engine
    When it is updated for the same evaluator with a judge check type and a query with no TraceId
    Then the save is accepted, since the evaluator version for that judge is written right after it
    And saving it again before that version is written is accepted too
    And the same update moving it to another label is checked for the version that label names

  @unit
  Scenario: A patch is checked for the evaluator its monitor runs, whatever it repeats
    Given a monitor whose stored check type names a judge and whose evaluator runs the query engine
    When a PATCH sends a query with no TraceId, alone or with the same evaluator and a check type
    Then each is refused with query_trace_id_missing, since no evaluator version follows a PATCH

  @unit
  Scenario: A deterministic query may output TraceId through an alias or a star
    Given trace-level queries selecting "TraceId AS TraceId" or "*" beside the matched column
    When a monitor with the check type langwatch/query is saved with each
    Then each is saved

  @unit
  Scenario: A draft is described with what a deterministic check would refuse
    When the editor describes a valid draft whose query outputs no TraceId
    Then the answer is valid, with query_trace_id_missing among the deterministic issues
    And a draft that outputs TraceId has no deterministic issues

  @unit
  Scenario: A condition on another evaluation's result waits for the micro-batch
    When a trace-level monitor is saved with a condition on the label evaluator "monitor-a" gave
    Then the condition keeps its trace filter but runs on a one-minute trace micro-batch
    And the plan's mode is microbatch, since that monitor's run is usually not done when the trace settles

  @unit
  Scenario: A plan whose filter passes the node cap runs in the micro-batch
    When a trace-level monitor is saved with conditions whose joined trace filter has more than twenty nodes
    Then each condition keeps its trace filter
    And the plan's mode is microbatch

  @unit
  Scenario: A condition on another evaluation's result depends on that monitor
    When a monitor is saved with a condition on the evaluations of evaluator "monitor-a"
    Then the match plan reads evaluations and depends on "monitor-a"

  @unit
  Scenario: A span condition reads the spans of the matched trace
    When a monitor is saved with a condition on spans named "search"
    Then the match plan reads spans

  @unit
  Scenario: A conversation end rule reads its condition as one more condition
    When a conversation-level monitor is saved with an end rule on langwatch.conversation.ended and a condition
    Then the plan's mode is conversation_end
    And the plan's end carries the end condition, run on the arriving trace

  @unit
  Scenario: A batch evaluation runs over its scheduled window
    When a batch monitor is saved with a schedule and a query bounded by the period parameters
    Then the plan's mode is scheduled and every condition runs on the window

  @integration
  Scenario: A statement that does not parse is refused with every issue
    When a monitor is created over REST with a query that does not parse
    Then the request is refused with 422 validation_error
    And the error lists the query issue with its code

  @unit
  Scenario: A column the traces view does not have is refused
    When a monitor is saved with a query naming a column traces does not have
    Then the save is refused with validation_error and the issue code UNKNOWN_COLUMN

  @unit
  Scenario: A query reading content the project hides says who can change that
    Given the project's data privacy rules restrict captured input and output
    When a monitor is saved with a query that reads them
    Then the query field says the data privacy rules hide them from online evaluations
    And it says a project admin can change the rule in Settings > Data privacy

  @unit
  Scenario: A query LangWatch wrote is saved again under a privacy rule that restricts it
    Given the topic evaluation LangWatch made, or a conversation evaluation the upgrade moved
    And a rule that restricts what its query reads from the project
    When it is created by LangWatch, or a member renames it or saves it again with its query as it is
    Then it is saved

  @unit
  Scenario: The same query written by a member is judged by the project's own rules
    Given a rule that restricts what LangWatch's own query reads from the project
    When a member sends exactly that query in a new online evaluation, a draft, or a repurposed one
    Then it is refused with what the query may not read
    And an end condition that reads restricted content is refused beside LangWatch's own query too

  @unit
  Scenario: A page without the query on screen still says why a save was refused
    When a monitor is refused for its query
    Then the notice shows the first reason, not only "Some of the values aren't valid."

  @unit
  Scenario: An empty or overlong query is refused in plain words
    When a monitor is saved with an empty query, or one longer than 20,000 characters
    Then the query field says "Write a query." or "A query can be at most 20,000 characters. Shorten it and save again."

  @unit
  Scenario: A query reading another view is refused
    When a monitor is saved with a query over spans
    Then the save is refused with the issue code query_view_unsupported

  @unit
  Scenario: A conversation-level query reads FROM conversations
    When a conversation-level monitor is saved with a query over traces
    Then the save is refused with the issue code query_view_unsupported

  @unit
  Scenario: A conversation-level query outputs its end trace and its conversation
    When a conversation-level monitor is saved with a query over conversations that leaves out TraceId or ConversationId
    Then the save is refused with query_trace_id_missing or query_conversation_id_missing

  @unit
  Scenario: An enabled monitor says whether a conversation end reads arriving traces
    Given a conversation-level monitor with a query, ending on langwatch.conversation.ended or a condition
    When the enabled ON_MESSAGE monitors of the project are read
    Then its summary says it ends on arrival
    And a conversation-level monitor that ends only after quiet minutes does not

  @unit
  Scenario: An enabled monitor says whether it runs a conversation-level query
    Given a conversation-level monitor with a query and a trace-level monitor
    When the enabled ON_MESSAGE monitors of the project are read
    Then the conversation-level summary says it runs a conversation query
    And the trace-level summary says it does not

  @unit
  Scenario: A query with its own LIMIT or an unbound parameter is refused
    When a trace-level monitor is saved with a LIMIT, or with a period parameter
    Then the save is refused with query_has_limit or query_parameter_unbound

  @integration
  Scenario: The link of a monitor with a query opens its own page
    When a monitor with a query is read over REST
    Then its platformUrl opens the monitor's own page, which has its results and Edit
    And a monitor read without the query fields links to the online evaluation drawer

  @unit
  Scenario: The level thread is stored and read as thread
    When a monitor is saved with level "thread"
    Then it is stored with level "thread", so the evaluation runtime keeps treating it as a thread monitor
    And a reader of the project sees level "thread", the one the online evaluation drawer knows

  @unit
  Scenario: Level conversation is stored as thread
    When a monitor is saved with level "conversation"
    Then it is stored with level "thread"

  @integration
  Scenario: A daily cap of zero is refused
    When a monitor is created over REST with dailyCapUsd 0
    Then the request is refused with 422 validation_error

  @unit
  Scenario: A schedule on a trace-level monitor is refused
    When a trace-level monitor is saved with a schedule
    Then the save is refused with the issue code schedule_needs_batch_level

  @unit
  Scenario: A batch monitor needs a schedule and a query
    When a batch monitor is saved without a schedule or a query
    Then the save is refused with batch_level_needs_schedule and batch_level_needs_query

  @unit
  Scenario: An end rule belongs to a conversation-level monitor and must end it
    When a trace-level monitor is saved with an end rule, or a conversation one with an end rule that never ends
    Then the save is refused with end_rule_needs_conversation_level or end_rule_never_ends

  @unit
  Scenario: An end rule's quiet minutes set the conversation idle timeout
    When a conversation-level monitor is saved with an end rule of 30 quiet minutes and no idle timeout
    Then the monitor's thread idle timeout is 1800 seconds
    And a patch that sends only such an end rule sets it the same way

  @unit
  Scenario: An end rule without quiet minutes clears the idle timeout
    Given a conversation-level monitor whose end rule names 30 quiet minutes
    When a patch unticks the quiet minutes
    Then the monitor's thread idle timeout is cleared
    And moving that monitor to trace level clears it the same way

  @unit
  Scenario: A batch monitor is refused as a guardrail
    When a batch monitor is saved with executionMode AS_GUARDRAIL
    Then the save is refused with batch_level_not_guardrail

  @unit
  Scenario: Without the flag a level change leaves the stored query fields alone
    Given a monitor with a query and an end rule, on a project that then loses the flag
    When its level is changed to trace without any query field
    Then the save goes through without describing the query again
    And the stored query, end rule and match plan stay as they were

  @unit
  Scenario: An end condition is one condition, not a statement tail
    When a conversation-level monitor is saved with the end condition "1 = 1 GROUP BY TraceId"
    Then the save is refused with end_condition_not_single

  @unit
  Scenario: A write that leaves the query out keeps it
    Given a monitor with a query
    When it is updated without any of the query fields
    Then the query and its match plan stay as they were

  @unit
  Scenario: A write stores only the query settings it sends
    Given a conversation monitor with an end rule
    When it is updated with only a new daily cap
    Then the write leaves the stored end rule as it is

  @unit
  Scenario: An edit that would re-plan without a stored setting this release cannot read is refused
    Given a conversation monitor with a query whose stored end rule this release cannot read
    When it is updated with only a new daily cap
    Then the save is refused with query_setting_unreadable on endRule, so the plan never drops the end rule
    And the same edit is accepted once it sends the end rule again

  @integration
  Scenario: A schedule must be a five-field cron with every field in range
    When a batch monitor is created over REST with the schedule "99 99 99 99 99"
    Then the request is refused with 422 validation_error

  @unit
  Scenario: A copied monitor answers as the target project reads it
    Given the target project does not have release_online_evaluations_editor
    When a monitor with a query is copied into it
    Then the copy keeps the query but the answer carries no query fields

  # A saved query's background run is not held back by the tools category, so the copy is judged
  # as a save in the target project is, whether or not that project has the query fields yet.
  @unit
  Scenario: Copying a monitor whose query the target project would not save is refused
    Given a monitor whose query or end condition reads tool calls
    When it is copied into a project where a save may not read tool calls
    Then the copy is refused with the field and the reason a save there is refused with
    And no monitor is written and the copied evaluator is archived

  @unit
  Scenario: A copied query is stored with the match plan the target project derives
    Given a monitor whose query reads tool calls
    When it is copied into a project where a save may read tool calls
    Then the copy keeps the query and stores the match plan derived in that project

  @unit
  Scenario: A monitor without a query is copied without judging one
    Given a monitor with no query and no end condition
    When it is copied into a project where a save may not read tool calls
    Then the copy is written

  @unit
  Scenario: A draft query is described without saving it
    When the editor asks to describe a draft query
    Then it receives the match plan, or the issues the save would refuse with

  @unit
  Scenario: A draft query reading the LLM-readable trace with a literal budget runs on arrival
    When the editor asks to describe a trace-level query selecting llm_readable_trace(TraceId, 8000) as "trace"
    Then the match plan is streaming
    And "trace" is read from the LLM-readable trace

  @unit
  Scenario: Without the flag the query fields are neither read nor written
    Given a project with release_online_evaluations_editor off
    When a monitor with a stored query is read
    Then the reader sees no query fields and its level as stored
    And a write that sends a query is refused with query_fields_unavailable

  @integration
  Scenario: Without the flag the REST API answers monitors as before
    Given a project with release_online_evaluations_editor off
    When the monitors are listed over REST
    Then no answer carries query, endRule, schedule, dailyCapUsd or matchPlan

  @integration
  Scenario: The query fields are stored beside the monitor and read back as written
    When a monitor with a query, an end rule, a cap and a match plan is written to Postgres
    Then reading it back returns the same fields
    And an update that leaves a field out keeps it, while one that sends null clears it

  @integration
  Scenario: A batch online evaluation never runs on an arriving trace
    Given a batch monitor and a trace monitor in one project
    When the monitors that run on each message are read
    Then only the trace monitor is among them

  @integration
  Scenario: The batch clock lists only enabled per-message batch evaluations with a query
    Given batch monitors that are on, off, moved to trace level, or saved without a query
    When the batch clock lists the batch evaluations across projects
    Then only the one that is on, at batch level, with a query and a schedule is listed
    And the list comes in id order, a page after a given id at a time

  @integration
  Scenario: The batch clock pages past a schedule this release cannot read
    Given a batch monitor whose stored schedule has a shape a later release wrote
    And a batch monitor with a schedule this release reads, listed after it
    When the batch clock lists one batch evaluation after the id before them both
    Then it gets the readable one, so a skipped schedule never leaves a page short and ends the paging

  @unit
  Scenario: A batch statement reads FROM traces or FROM conversations and is bound to its window
    When a batch monitor is saved with a statement that leaves out a period parameter or TraceId
    Then the save is refused with batch_query_needs_period or query_trace_id_missing
    And a batch statement over conversations that outputs TraceId and ConversationId is accepted

  @unit
  Scenario: A batch statement bounds its window in the WHERE
    When a batch monitor is saved with the period end only in the SELECT, inside an OR, with the bounds on the wrong sides, or with each bound on a different column
    Then the save is refused with batch_query_needs_period
    And a statement whose WHERE ANDs one column at or after the period start, minus 28 days for a baseline, and the same column before the period end is accepted

  @integration
  Scenario: A batch online evaluation never runs as a guardrail
    Given a batch monitor stored as an enabled guardrail
    When the guardrails of its evaluator are read
    Then it is not among them

  @integration
  Scenario: A copy of a monitor with a stored setting this release cannot read is refused
    Given a monitor whose stored end rule has a shape a later release wrote
    When it is copied to another project
    Then the copy is refused with query_setting_unreadable, so the replica never stores the end rule as unset

  @integration
  Scenario: A stored setting this release cannot read is read as unset
    Given a monitor whose stored end rule and match plan have a shape a later release wrote
    When it is read
    Then both read as unset instead of failing the read

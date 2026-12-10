Feature: A trace carries the columns online evaluations filter on

  Online evaluations select traces with plain LangWatchQL over three trace columns, on the traces
  view (trace_summaries) and the trace_metrics view (trace_analytics):

  - ToolNames: the distinct tools the trace called, read as has(ToolNames, 'issue_refund'). A tool
    span is one whose langwatch.span.type is tool, or whose gen_ai.operation.name is execute_tool;
    its tool is gen_ai.tool.name, else the span's name.
  - ConversationEnded: true once any span of the trace sets the reserved attribute
    langwatch.conversation.ended to true.
  - Evaluations: each online evaluation's latest judged result on the trace, under the online
    evaluation's slug: its label, else pass or fail. Read as Evaluations['task-resolved'] = 'no'.

  Evaluation publishes the slug on the run it reports; trace keeps the map. Only results an online
  evaluation judged online or in a backfill enter the map, which is what a project records while
  release_online_evaluations_foundations is on: an audit re-judges and never answers, and a run
  recorded without an origin predates the flag. The columns are written for traces folded from
  this release on; older traces read [], false and {}.

  Background:
    Given a project sending traces

  @unit
  Scenario: A tool span adds its tool name to the trace
    Given a span of type tool with gen_ai.tool.name "issue_refund"
    When the trace folds it
    Then ToolNames is ["issue_refund"]

  @unit
  Scenario: A tool span without a declared tool name adds its span name
    Given a span with gen_ai.operation.name "execute_tool" named "get_order" and no gen_ai.tool.name
    When the trace folds it
    Then ToolNames is ["get_order"]

  @unit
  Scenario: Each tool is kept once, sorted
    Given tool spans calling "search", "get_order" and "search" again
    When the trace folds them
    Then ToolNames is ["get_order", "search"]

  @unit
  Scenario: A span that is not a tool call adds no tool name
    Given an llm span named "chat"
    When the trace folds it
    Then ToolNames is empty

  @unit
  Scenario: A trace keeps a bounded list of tool names
    Given a trace calling more than 100 distinct tools, one with a name over 200 characters
    When the trace folds them
    Then ToolNames keeps the first 100 tools it saw
    And the long name is cut to 200 characters

  @unit
  Scenario: A span past the processing cap still adds its tool and can end the conversation
    Given a trace that already folded as many spans as the processing cap
    When a later tool span calling "issue_refund" sets langwatch.conversation.ended to true
    Then ToolNames holds "issue_refund" and ConversationEnded is true on both trace tables

  @unit
  Scenario: A span setting the reserved field ends the conversation
    Given a span with langwatch.conversation.ended set to true, as a boolean or the string "true"
    When the trace folds it
    Then ConversationEnded is true

  @unit
  Scenario: A false or unreadable end leaves the conversation open
    Given spans with langwatch.conversation.ended set to false, "no" or a number
    When the trace folds them
    Then ConversationEnded is false

  @unit
  Scenario: A later span cannot reopen an ended conversation
    Given a trace whose conversation ended
    When a later span sets langwatch.conversation.ended to false
    Then ConversationEnded stays true

  @unit
  Scenario: A judged online evaluation puts its label under its slug
    Given the online evaluation "task-resolved" judged the trace online with the label "unresolved"
    When the trace records the result
    Then Evaluations["task-resolved"] is "unresolved"

  @unit
  Scenario: A judged result without a label puts its verdict
    Given the online evaluation "is-polite" passed the trace with no label
    And the online evaluation "no-pii" failed the trace with no label
    When the trace records both results
    Then Evaluations["is-polite"] is "pass" and Evaluations["no-pii"] is "fail"

  @unit
  Scenario: The latest judged result of an online evaluation wins
    Given the online evaluation "task-resolved" judged the trace "unresolved" and later "resolved"
    When the later result arrives first and the earlier one after it
    Then Evaluations["task-resolved"] is "resolved"

  @unit
  Scenario: Two results judged at the same moment resolve the same way in any order
    Given two results of the online evaluation "task-resolved" judged at the same moment, "no" and "yes"
    When they arrive in either order
    Then Evaluations["task-resolved"] is "yes" on both trace tables

  @unit
  Scenario: A run that judged nothing leaves the map as it was
    Given the online evaluation "task-resolved" holds "resolved" on the trace
    When a later run of it errors, is skipped, or returns only a score
    Then Evaluations["task-resolved"] is still "resolved"
    And the trace summary is not written again for it

  @unit
  Scenario: An audit run, or a run recorded without an origin, stays out of the map
    Given an online evaluation's run with origin "audit"
    And another run recorded while the project did not record result columns
    When the trace records them
    Then Evaluations holds neither

  @unit
  Scenario: An evaluation an SDK reported stays out of the map
    Given an evaluation reported through the SDK, which names no online evaluation
    When the trace records it
    Then Evaluations is empty

  @unit
  Scenario: A slug too long for an outcome stays out rather than being cut
    Given an online evaluation whose slug is longer than 256 characters
    When the trace records its result
    Then Evaluations is empty

  @unit
  Scenario: An online run reports its online evaluation's slug
    Given a monitor with the slug "task-resolved"
    When an evaluation of it runs and is reported
    Then the reported event carries the evaluator slug "task-resolved"

  @unit
  Scenario: The trace summary keeps the columns across a read-back
    Given a trace summary with tool names, an ended conversation and an online evaluation's result
    When it is written and read back
    Then the folded state is the same, with the time each result was judged

  @integration
  Scenario: The columns land on both trace tables and LangWatchQL filters on them
    Given a trace with a tool call, an ended conversation and an online evaluation's label
    When both trace folds store it
    Then trace_summaries and trace_analytics hold ToolNames, ConversationEnded and Evaluations
    And a query on has(ToolNames, ...), ConversationEnded and Evaluations[...] finds the trace

  @unit
  Scenario: A ClickHouse target the migration has not reached yet still reads summaries
    Given a trace_summaries table without the online evaluation columns
    When a trace summary is read
    Then it reads with no tool names, an open conversation and no evaluations

  @unit
  Scenario: Evaluations needs evaluations:view on every view that exposes it
    Given the LangWatchQL traces and trace_metrics views
    Then they expose ToolNames, ConversationEnded and Evaluations
    And Evaluations is withheld from a caller without evaluations:view

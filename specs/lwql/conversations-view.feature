Feature: The conversations view holds one row per conversation, keyed by its latest trace
  An online evaluation at conversation level stores a statement over `conversations` and runs it
  as a page pass when a conversation ends at a trace. Every pass keys its rows by TraceId, so the
  view keys each conversation by its latest trace. The view reads trace_analytics, the table under
  trace_metrics, and groups it by ConversationId: no new table and no new trace column.
  Why: modules/analytics/adrs/011-conversations-view.md.

  Rule: The view groups the traces of each conversation without counting a version twice

    @unit @integration
    Scenario: conversations holds one row per conversation of trace_analytics
      Given trace_analytics rows for two conversations, one trace written three times
      When the conversations view is read
      Then each conversation is one row keyed by its latest trace
      And TraceCount counts each trace once, however many versions it has
      And Models and Labels are the sorted union over the conversation's traces
      And HasError says whether any trace errored
      And no cost column is offered, since a sum over versions would count a trace more than once

    @integration
    Scenario: A conversation has the origin of its latest trace
      Given conversations whose traces have different origins, and one whose traces have none yet
      When the conversations view is read
      Then Origin is the latest trace's, by its newest version
      And it is empty while the latest trace has no origin

    @unit @integration
    Scenario: A trace without a conversation id is left out
      Given a trace whose conversation id is NULL and another whose conversation id is empty
      When the conversations view is read
      Then neither trace makes or joins a conversation

    @unit
    Scenario: Archived and deleted traces leave a conversation before it is grouped
      Given the conversations view
      When it is rendered
      Then the removed-trace anti-join sits before its GROUP BY

    @unit
    Scenario: conversations has no trace-ids twin
      Given the conversations view
      When its twins are listed
      Then it has none cut by trace ids, which would group only the cut traces

  Rule: A page pass reads one conversation cheaply

    @unit @integration
    Scenario: A window on LastTraceAt prunes trace_analytics before the grouping
      Given a page pass over conversations with a window
      When it is sent
      Then it reads conversations__floor from the window's start
      And trace_analytics is bounded on OccurredAt in PREWHERE and by its primary key
      And only the traces inside the window count towards the conversation

    @unit @integration
    Scenario: A page given conversations restricts the statement by their ids too
      Given a statement over conversations that outputs ConversationId
      When a page pass names the end traces and their conversations
      Then the page requires the trace ids and the conversation ids, both bound as parameters
      And the conversation predicate reaches the trace_analytics read below the GROUP BY

    @integration
    Scenario: A resumed conversation's old end trace returns no row
      Given a conversation whose latest trace is newer than the trace the pass names
      When the page pass runs
      Then it returns no row for that conversation

    @unit
    Scenario: A page given conversations refuses a statement without ConversationId
      Given a statement over conversations that does not output ConversationId
      When a page pass is given conversation ids
      Then it is refused with lwql_pass_column_missing naming ConversationId
      And nothing is sent to ClickHouse

    @unit
    Scenario: A page without conversations reads as before
      Given a page pass with trace ids only
      When it is composed
      Then it restricts by the trace ids alone, as every existing caller expects

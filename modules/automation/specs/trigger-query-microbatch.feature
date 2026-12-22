Feature: A trigger whose query only ClickHouse can check runs on a one-minute micro-batch

  Behind release_online_evaluations_editor, a rows trigger whose query has a condition the trace
  filter language cannot say (a text search, custom SQL, a JSON read) is matched in ClickHouse.
  The trace subscriber queues each settled trace, and the evaluation subscriber each landed
  result, on automation's own per-project Redis queue, only when the project has such a trigger.
  The automation_microbatch pipeline wakes every 60 seconds and runs one page pass of each such
  trigger's query, as the project, over up to 1,000 queued ids. A matched row records the match
  with a mark that tells settlement not to confirm it again in memory. Refusals are handled as
  ADR-246 handles them. Design: the online evaluations makeover, phase 4, delivery 4.4.

  Rule: Only a project with a micro-batch trigger queues

    @unit
    Scenario: A settled trace is queued only when the project has a micro-batch trigger on traces
      Given release_online_evaluations_editor is on for the project
      And the project has a trigger whose query searches the captured output for "refund"
      When a trace of the project settles
      Then the trace is queued on the project's traces queue and no match is recorded for it
      And a project whose triggers are all checked in memory queues nothing

    @unit
    Scenario: A landed result is queued for a micro-batch trigger on evaluations when its row holds
      Given release_online_evaluations_editor is on for the project
      And the project has a trigger on evaluations with "EvaluatorId = 'monitor_1'" and a custom SQL condition
      When a result of monitor_1 lands
      Then the result is queued by its own id with its trace id
      And a result of another evaluation is not queued

    @unit
    Scenario: A result collapsed into its trace's pending job is still queued for the micro-batch
      Given the project has a trigger on evaluations with "EvaluatorId = 'monitor_1'" and a custom SQL condition
      And a result of monitor_1 and a result of monitor_2 of one trace collapse into one pending job carrying only monitor_2's
      When the job is handled
      Then the trace's stored results are checked too and monitor_1's result is queued by its own id
      And when the carried result holds as well, every stored result that holds is queued beside it

    @unit
    Scenario: With the flag off nothing is queued and nothing runs
      Given release_online_evaluations_editor is off for the project
      And the project has a micro-batch trigger
      When a trace settles and the tick runs
      Then nothing is queued, no statement runs and the queue is kept until it expires

  Rule: The tick matches queued ids with one page pass per trigger

    @unit
    Scenario: A tick runs the trigger's query over the queued traces and records each match
      Given a micro-batch trigger and three queued traces
      When the tick runs the page pass as the project and a row comes back for one trace
      Then one match is recorded for that trace, marked confirmed by the micro-batch
      And the two projected traces without a row leave the queue

    @unit
    Scenario: A saved automation keeps matching in a project that restricts tool calls
      Given a micro-batch trigger whose query reads tool calls, in a project that restricts them
      When the tick runs the page pass and a row comes back for a trace
      Then the match is recorded, as it is without the restriction

    @unit
    Scenario: Settlement does not confirm a micro-batch match again in memory
      Given a trigger on the micro-batch path
      When settlement confirms a match the micro-batch recorded
      Then it is confirmed without an in-memory check
      And a match of that trigger without the mark is not confirmed

    @unit
    Scenario: A match checked against an earlier query is not confirmed by it
      Given a match recorded with the digest of the query it was checked against
      When the trigger's query is replaced before the match dispatches
      Then a micro-batch mark of the earlier query does not confirm it
      And an evaluation results match is confirmed only by a stored result passing the new conditions
      And a match checked against the current query confirms as before
      And a match recorded from a settled trace carries the digest too, so a later evaluations query rechecks it

    @unit
    Scenario: The mark travels from the recorded match to dispatch
      Given a match recorded with the micro-batch mark
      When its settle window drains
      Then the dispatch carries the trace among its confirmed traces

    @unit
    Scenario: A trace projected only after its pass read nothing stays queued
      Given a queued trace that is not in trace_summaries when its pass runs
      When the pass returns no row and the trace is projected before the run ends
      Then the trace stays queued for the next tick, since the pass never read it

    @unit
    Scenario: Activity queued while a run reads an id is kept for the next read
      Given a queued trace a run has taken
      When the trace is queued again before the run lets it go
      Then it stays queued, as one slot, for the next read

    @unit
    Scenario: A result row matches only its own queued result
      Given a trigger on evaluations with a result "e-new" of one trace queued
      When its pass returns a row for an older result "e-old" of that trace
      Then no match is recorded and "e-new" stays queued
      And a row whose EvaluationId is empty matches no queued result either
      And a queued trace is matched by a row of its TraceId whose EvaluationId names no queued result

    @unit
    Scenario: A stored statement that selects no EvaluationId still matches its trace's results
      Given a micro-batch trigger on evaluations saved before a statement had to select EvaluationId
      When its pass returns a row of a trace with no EvaluationId column
      Then every queued result of that trace is matched, as before the save refusal

    @unit
    Scenario: Backfill and audit results never fire from the micro-batch
      Given a micro-batch trigger over evaluations
      When its pass runs
      Then the statement runs with the origin guard ANDed onto its own WHERE

    @unit
    Scenario: A queued id leaves only once every micro-batch trigger has read it
      Given two micro-batch triggers over evaluations and one queued result
      When only the second trigger's pass matches it
      Then its match is recorded and the result is read once more on the next tick
      And it leaves after that tick, since every pass then ran after it was projected

  Rule: Refusals are handled as the online evaluation micro-batch handles them

    @unit
    Scenario: A pass refused as too large is read again in halves
      Given a micro-batch trigger and four queued traces
      When the first pass is refused for its result size
      Then the traces are read again in two passes of two
      And the matches of both halves are recorded

    @unit
    Scenario: A trace not projected yet is checked again for up to 3 ticks, then dropped
      Given a queued trace no row comes back for and that is not in trace_summaries
      When three ticks run
      Then it stays queued after the first and second tick
      And it leaves the queue after the third

    @unit
    Scenario: A project past its per-minute LangWatchQL limit stops its run
      Given two micro-batch triggers with queued traces
      When the project is past its per-minute LangWatchQL limit
      Then no page pass runs and no match is recorded
      And every trace stays queued with no tick counted

  Rule: A project holds at most 10 micro-batch triggers

    @integration
    Scenario: An eleventh micro-batch trigger is refused on save
      Given release_online_evaluations_editor is on for the project
      And the project already has 10 triggers whose query only ClickHouse can check
      When another one is created
      Then it is refused with "trigger_microbatch_limit"
      And updating one of the 10 is still accepted

    @unit
    Scenario: The micro-batch limit's message names the limit and where to make room
      When a save is refused with trigger_microbatch_limit and limit 10
      Then the message says a project can run up to 10 automations checked once a minute and this save would go over
      And it says to delete one on the Automations page, save fewer, or keep to conditions checked as each trace settles

    @integration
    Scenario: A micro-batch query that does not select TraceId is refused
      Given release_online_evaluations_editor is on for the project
      When an automation is created with a micro-batch query that selects only EvaluationId
      Then it is refused with "trigger_query_unsupported" and the reason "trace_id"

    @integration
    Scenario: A micro-batch query over evaluations that does not select EvaluationId is refused
      Given release_online_evaluations_editor is on for the project
      When an automation is created with a micro-batch query over evaluations that selects only TraceId
      Then it is refused with "trigger_query_unsupported" and the reason "evaluation_id"
      And so a queued result of a newly saved trigger is only ever matched by its own id

  Rule: The Redis queue keeps ids per project and subject

    @integration
    Scenario: The memory and Redis micro-batch queues answer alike
      Given the queue on memory and on the native test Redis
      When an id is queued twice, past the cap, taken, retried, retired and removed
      Then both keep its first entry, refuse it past the cap and list the project until it is empty
      And both keep an id queued again after it was taken when the run retires it
      And a project listing that fails after the slot is written is reported, not answered as queued

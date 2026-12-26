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

  Rule: A query the privacy settings refuse pauses its automation and says so

    # The run reads as the project itself, which sees trace input and output only where the privacy
    # settings show them to everybody. The refusal is right; stopping in silence is not.

    @unit
    Scenario: A query that reads hidden output pauses on the second tick in a row that refuses it
      Given an active automation whose query reads trace output
      And the privacy settings hide trace output from the project's own runs
      When two ticks in a row refuse its query
      Then the automation is paused after the second tick, not the first
      And the pause names trace output and the time the automation stopped checking
      And the project's admins get one email that says why and how to switch it back on

    @unit
    Scenario: A refused tick of an automation counts even when its run starts late
      Given an automation whose query is refused on a tick that started 50 seconds late
      When the next tick starts on time and refuses it too
      Then the automation is paused after that tick

    @unit
    Scenario: An id kept for the next trigger tick is due by it, however late the run started
      Given a run that started late for its tick
      When it keeps a trace for the next tick
      Then the trace is due when the next tick starts on time
      And no later batch of the same run reads it again

    @unit
    Scenario: A trigger run is told the tick it is for
      Given a tick at 09:15 whose run starts late
      When the project's run is asked for
      Then it is told 09:15, not the time it started

    @unit
    Scenario: One refused tick between two accepted ones pauses nothing
      Given an automation whose query was refused on one tick
      When the next tick accepts it and a later tick refuses it once more
      Then the automation is still active and no email is sent

    @unit
    Scenario: An unreadable privacy policy pauses nothing in any project
      Given 50 projects, each with an automation whose query reads trace output and one queued trace
      When the privacy policy cannot be read for three ticks
      Then no automation is paused and no email is sent
      And every trace stays queued with no tick counted
      And every trace is matched once the policy can be read again

    @unit
    Scenario: An unreadable privacy policy stops only the automations that read hidden content
      Given two automations and a queued trace, one of which reads trace output
      When the privacy policy cannot be read
      Then the match of the other automation is recorded
      And the trace stays queued for the first with no tick counted

    @unit
    Scenario: A query refused for its own shape is not paused as a privacy refusal
      Given an automation whose query is refused for something other than what it may read
      When two ticks in a row refuse it
      Then the automation stays active

    @unit
    Scenario: A query edited after it was read is not paused for its old text
      Given an automation whose query was refused on one tick
      When a member saves another query before the next tick refuses the old one
      Then the automation stays active with its new query

    @unit
    Scenario: A query saved while its pause is decided is not paused
      Given an automation whose query two ticks in a row refused
      When a member saves another query, or switches it off, just before the pause is written
      Then the pause is not written and no email is sent

    # Switched off and on, or saved, since: what the run read is no longer how the automation is set.
    @unit
    Scenario: A refused run that began before the automation was last saved is not counted
      Given an automation whose query was refused on one tick
      When a member switches it off and on while the next run is still reading
      And that run refuses the query
      Then the refusal is not counted and the automation stays active

    @unit
    Scenario: The pause releases the Slack connection before it is written
      Given an automation that posts to Slack and whose query two ticks in a row refused
      When the pause is written
      Then its Slack connection was released before, so the pause undoes no later switch on

    @unit
    Scenario: A pause overtaken by a save gives the Slack connection back
      Given an automation that posts to Slack and whose query two ticks in a row refused
      When its Slack connection is released and a member saves another query before the pause is written
      Then the automation stays active and holds its Slack connection again

    @unit
    Scenario: A Slack connection given back while the automation is switched off is released
      Given an overtaken pause that is giving the Slack connection back
      When a member switches the automation off, or deletes it, at the same moment
      Then the connection ends released, so it can be deleted

    @unit
    Scenario: Switching off releases a Slack connection claimed again meanwhile
      Given a member who switches an automation off or deletes it, which releases its Slack connection
      When an overtaken pause claims the connection again before that change is written
      Then the connection ends released, and an automation switched on again right after keeps its own

    @unit
    Scenario: Switching off releases the Slack connection an automation moved to just before
      Given an automation a member moves to another Slack connection just before it is paused
      When the pause was decided on the automation as it was before the move
      Then neither connection stays claimed

    @unit
    Scenario: An automation switched on again while its old connection is released keeps its claim
      Given an automation moved to another Slack connection and switched off
      When a member switches it on again just before the connection it moved to is released
      Then that connection is not released, also when the member picked another channel

    @unit
    Scenario: An automation switched on with another connection releases the one it was paused on
      Given an automation moved to a second Slack connection just before it is paused
      When a member switches it on with a third connection at the same moment
      Then only the third connection stays claimed, so the second can be deleted

    @unit
    Scenario: Pausing an automation that still stores a Slack webhook leaves the claim its row needs
      Given an automation saved before Slack connections, which stores a webhook and claims nothing
      When it is paused, also while it is moved to a Slack connection
      Then no connection stays claimed for it
      And one switched on with that connection at the same moment keeps its claim

    @unit
    Scenario: A Slack connection that cannot be released is tried again on the next tick
      Given an automation that posts to Slack and whose query two ticks in a row refused
      When its Slack connection cannot be released
      Then the automation stays active and no email is sent
      And the next refused tick releases it and pauses the automation

    # The first refusal lives on the automation's own row, so every write to it can be conditional.
    @unit
    Scenario: An accepted tick whose reset fails is read again
      Given an automation whose query was refused on one tick
      When the next tick accepts it and the first refusal cannot be cleared
      Then every trace stays queued with no tick counted and no match is recorded

    @integration
    Scenario: The stored refusal pauses only the query and the refusal it was counted for
      Given an automation whose first refusal is stored
      When the pause is written for another query, another first refusal or an automation switched off
      Then the automation is left as it is
      And a new query, or switching it on again, starts the count over
      And a run that began before the automation was last saved counts for nothing
      And the time of a run, noted on the automation, is not a save

    @unit
    Scenario: A new query clears the reason its old one was paused for
      Given an automation paused because its query reads trace output the privacy settings hide
      When a member saves another query
      Then the pause reason and time are cleared and the automation stays off
      And saving anything else keeps them

    @integration
    Scenario: A pause written while a new query is being saved is cleared with it
      Given a member is saving another query over a refused one
      When the pause for the old query is written just before the save
      Then the saved automation carries no pause reason or time

    @unit
    Scenario: The email that cannot be sent does not undo the pause
      Given an automation about to be paused for a refused query
      When the email fails to send
      Then the automation is still paused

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

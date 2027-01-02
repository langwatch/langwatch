Feature: A trace-level plan that needs ClickHouse runs as a one-minute micro-batch
  Behind release_online_evaluations_editor, a settled trace whose online evaluation has a
  micro-batch plan (a custom condition, a text search, a condition on another evaluation, or a
  variable only ClickHouse can fill) is queued per monitor instead of dropped. A global tick every
  60 seconds sends one run per project with queued traces. The run checks up to 1,000 traces per
  pass with one page pass of the monitor's stored statement, judges each trace a row came back
  for with the variables the statement selected, and checks a trace that is not projected yet
  again on the next tick, up to 3 ticks. Judge spend counts in the monitor's daily cap. ADR-246
  (dev/docs/adr/246-online-evaluation-microbatch.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a trace-level online evaluation whose query has a custom condition

  @unit
  Scenario: A settled trace is queued for the micro-batch instead of judged on arrival
    When a trace settles and its evaluation is prepared
    Then the trace is queued for the monitor with its trace fields
    And no run and no result are recorded for it yet

  @unit
  Scenario: The captured input and output are not queued
    When a trace settles with a captured input and output
    Then the queued entry holds neither

  @unit
  Scenario: A trace excluded by sampling is not queued
    Given the evaluation samples 10% of traces
    When a trace outside the sample settles
    Then nothing is queued

  @integration
  Scenario: A trace queued twice keeps its first entry
    When the same trace is queued twice for the monitor
    Then the monitor holds it once, with the first entry

  @integration
  Scenario: A monitor's queue is bounded
    Given the monitor already holds the most traces a queue keeps
    When another trace is queued
    Then it is not queued

  @unit
  Scenario: The tick sends one run per project with queued traces
    Given two projects with queued traces and one with none
    When the 60 second tick fires
    Then one micro-batch run is sent for each of the two projects, keyed by the project and the tick
    And nothing is sent for the project with no queued traces

  @integration
  Scenario: A matched trace is judged with the variables the statement selected
    Given a queued trace that the statement matches, selecting the trace's input as "question"
    When the project's micro-batch runs
    Then one page pass runs over the queued traces as the project
    And executeEvaluation is sent for the trace, carrying "question" with the trace's input
    And the trace leaves the queue

  @unit
  Scenario: A saved evaluation keeps matching in a project that restricts tool calls
    Given an evaluation whose query selects tool calls, in a project that restricts them
    When the project's micro-batch runs over a trace the query matches
    Then executeEvaluation is sent for the trace, as it is without the restriction

  @integration
  Scenario: A trace that exists but does not match leaves the queue without a run
    Given a queued trace that is projected but the statement does not match
    When the project's micro-batch runs
    Then no executeEvaluation is sent for it
    And it leaves the queue

  @integration
  Scenario: A trace not projected yet is checked again on the next ticks
    Given a queued trace that is not in trace_summaries yet
    When the project's micro-batch runs
    Then it stays queued with one tick counted
    And once projected and matched on a later tick it is judged

  @integration
  Scenario: A trace not projected after 3 ticks leaves the queue
    Given a queued trace that is never projected
    When the project's micro-batch runs three times
    Then it leaves the queue without a run

  @integration
  Scenario: A plan that reads another evaluation's result waits for it
    Given the query's condition reads another online evaluation's verdict
    And a queued trace that is projected, but whose other verdict has not landed
    When the project's micro-batch runs
    Then the trace stays queued for the next tick, up to 3 ticks

  @integration
  Scenario: A dependent run waits for the result it follows before its ticks count
    Given a dependent run queued for a trace whose upstream result is not readable in evaluations yet
    When the project's micro-batch runs on 5 ticks
    Then the run stays queued with no tick counted, up to 60 ticks
    And an older result of the same evaluation on that trace does not end the wait
    And the run is never judged on another result while the one it follows is unreadable
    And once the upstream result is readable and the statement matches, the run is judged
    And a dependent run whose upstream result is readable but does not match leaves after 3 ticks

  @integration
  Scenario: A pass that fails counts a tick against its traces
    Given the page pass fails
    When the project's micro-batch runs
    Then each trace of the pass stays queued with one tick counted
    And the other monitors of the project still run

  @integration
  Scenario: A monitor that no longer runs on the micro-batch has its queue cleared
    Given a monitor with queued traces is turned off, deleted, or saved with a streaming plan
    When the project's micro-batch runs
    Then its queue is cleared and nothing is judged

  @integration
  Scenario: Turning the editor flag off stops the project's micro-batch
    Given release_online_evaluations_editor is turned off for a project with queued traces
    When the project's micro-batch runs
    Then nothing is judged and the queued traces are kept until the queue expires
    And once they have expired the project leaves the list

  @integration
  Scenario: A suspended organization's micro-batch judges nothing until the suspension is lifted
    Given nobody in the organization of a project with queued traces stands
    When the project's micro-batch runs
    Then nothing is judged and the queued traces are kept until the queue expires
    When the suspension is lifted before then and the micro-batch runs
    Then the queued traces are judged

  @unit
  Scenario: A micro-batch waits a tick when the organization's standing cannot be read
    Given the standing of the organization of a project with queued traces cannot be read
    When the project's micro-batch runs
    Then the run ends without failing, nothing is judged and the queued traces are kept
    When the standing can be read on the next tick
    Then the queued traces are judged

  @integration
  Scenario: A pass reads at most 1,000 traces and a run drains up to 10 passes
    Given 1,500 queued traces the statement matches
    When the project's micro-batch runs
    Then two page passes run, of 1,000 and 500 traces
    And every trace is judged

  @integration
  Scenario: A pass refused for too many conversations is read again in smaller passes
    Given the statement selects a conversation, and the pass names more conversations than one run may hydrate
    When the project's micro-batch runs
    Then the pass is read again in passes sized to the cap
    And every trace is judged

  @integration
  Scenario: A pass refused for too large a result is read again in halves
    Given the raw rows of a pass weigh more than one result may hold
    When the project's micro-batch runs
    Then the pass is read again in halves
    And every trace is judged

  @integration
  Scenario: A pass cut at the hydrated byte ceiling is read again in halves
    Given the hydrated rows of a pass weigh more than one run may hold
    When the project's micro-batch runs
    Then the pass is read again in halves until each fits
    And every trace is judged, none let go as a non-match

  @integration
  Scenario: A matched trace that could not be sent is sent on the next tick without a tick counted
    Given a matched trace whose executeEvaluation send fails
    When the project's micro-batch runs
    Then the trace stays queued with the ticks it had and the command it was sent with
    And it is sent on the next tick without running the query again

  @integration
  Scenario: A project past its LangWatchQL limit stops its run without counting a tick
    Given the project is past its per-minute LangWatchQL limit
    When the project's micro-batch runs
    Then no pass reads, the run stops, and every queued trace stays due with no tick counted
    And the next run judges them

  # The run reads as the project itself, which sees trace input and output only where the privacy
  # settings show them to everybody. The refusal is right; stopping in silence is not.
  # What monitor does with the report is in modules/monitor/specs/monitor-auto-pause.feature.
  @unit
  Scenario: A query that reads hidden content is reported on the second tick in a row that refuses it
    Given an online evaluation whose query reads trace output, with a queued trace
    And the privacy settings hide trace output from the project's own runs
    When two ticks in a row refuse its query
    Then the second tick, not the first, reports the online evaluation as refused
    And the report names trace output, the revision that was read and the time it stopped judging

  @unit
  Scenario: The passes of one run that refuse a query count as one tick
    Given an online evaluation whose refused query has more queued traces than one pass reads
    When the project's micro-batch runs once
    Then nothing is reported

  @unit
  Scenario: A refused tick that starts late is still a tick of its own
    Given an online evaluation whose refused tick started most of a minute late
    When the next tick starts on time, seconds after it, and refuses the query too
    Then the online evaluation is reported as refused

  @unit
  Scenario: A trace kept for the next tick is due by that tick when the run started late
    Given a run that started late for its tick, by less than a tick
    When it keeps a trace for the next tick
    Then the trace is due when the next tick starts on time
    And no later pass of the same run reads it again

  @unit
  Scenario: A trace kept while a project's runs are behind waits a tick for each check
    Given a project whose runs start more than a minute after their ticks, one right after the other
    When each run checks the trace that is due and keeps it for a retry
    Then the checks of that trace are at least a tick apart

  @unit
  Scenario: A run is told the tick it is for
    Given a tick at 09:15 whose run starts late
    When the project's run is asked for
    Then it is told 09:15, not the time it started

  @unit
  Scenario: A refusal is recorded once for each saved revision
    Given a refusal of an online evaluation's saved revision
    When it is recorded again on a later tick
    Then both are one event
    And a refusal of a revision saved since, or of another online evaluation, is another event

  @unit
  Scenario: A refusal that cannot be recorded is reported by a later tick
    Given an online evaluation whose query was refused on one tick
    When recording the second refusal fails for more ticks than a trace has
    Then the trace stays due with no more ticks counted
    And the online evaluation is reported as refused once recording works again

  @unit
  Scenario: One refused tick between two accepted ones reports nothing
    Given an online evaluation whose query was refused on one tick
    When the next tick accepts it and a later tick refuses it once more
    Then nothing is reported

  @unit
  Scenario: An accepted tick whose earlier refusal cannot be cleared is read again
    Given an online evaluation whose query was refused on one tick
    When the next tick accepts it and the first refusal cannot be cleared
    Then nothing is judged and every trace stays due with no tick counted

  @unit
  Scenario: An online evaluation saved after its refused tick starts the count over
    Given an online evaluation whose query was refused on one tick
    When it is saved before the next tick refuses it
    Then nothing is reported on that tick

  @unit
  Scenario: An unreadable privacy policy reports nothing and counts no tick
    Given an online evaluation whose query reads trace output, with a queued trace
    When the privacy policy cannot be read for more ticks than a trace has
    Then nothing is reported and the trace stays due with no tick counted
    And it is judged once the policy can be read again

  @unit
  Scenario: An unreadable privacy policy stops only the online evaluations that read hidden content
    Given two online evaluations with a queued trace each, the first of which reads trace output
    When the privacy policy cannot be read
    Then the trace of the first stays due with no tick counted
    And the trace of the second is judged on the same tick

  @unit
  Scenario: A query refused for its own shape is not reported as hidden content
    Given an online evaluation whose query is refused for something other than what it may read
    When two ticks in a row refuse it
    Then nothing is reported

  @unit
  Scenario: A conversation's end check that reads hidden content is reported too
    Given a conversation-level online evaluation whose end check reads trace output the privacy settings hide
    When two ticks in a row refuse its end check
    Then the online evaluation is reported as refused

  @unit
  Scenario: A refused end check does not stop conversations that end by quiet minutes
    Given a conversation-level online evaluation whose end check reads trace output the privacy settings hide
    And its conversations also end after quiet minutes
    When two ticks in a row refuse its end check
    Then nothing is reported
    And a conversation that ends by quiet minutes is still judged

  @unit
  Scenario: The conversation statement the upgrade wrote keeps running under a privacy rule
    Given a conversation-level online evaluation on the statement the upgrade moves conversations to
    And a rule that restricts the conversation id from the project
    When its conversation ends
    Then the conversation is judged and nothing is reported
    And an evaluation on any other statement that names the conversation id is reported as refused

  @integration
  Scenario: The memory and Redis micro-batch queues answer alike
    When the same queue operations run on the memory queue and on Redis
    Then both queue a trace once, take the oldest due first, write back only queued traces, and settle monitors and projects alike
    And both keep a statement's first refusal until it is cleared, for a day at most

  @integration
  Scenario: An unreadable flag keeps the project's queues
    Given the project's flags cannot be read
    When the project's micro-batch runs
    Then nothing is judged and every queued trace stays queued, with its project still listed

  @integration
  Scenario: A trace queued again lists its project again
    Given a queued trace whose project is no longer listed
    When the same trace is queued again
    Then the trace keeps its first entry and its project is listed

  @unit
  Scenario: A project listing that fails is reported, not answered as queued
    Given a trace whose slot is written but whose project cannot be listed
    When the trace is queued
    Then queueing fails, so the caller's retry lists the project

  @integration
  Scenario: A retried trace that left the queue is not written back
    Given a trace taken for a pass that has since left the queue
    When the pass writes it back for the next tick
    Then the queue holds no entry for it

  @unit
  Scenario: A matched run skips the in-memory match and reads the carried variables
    When executeEvaluation arrives from the micro-batch carrying the variables
    Then it is ready to judge without reading the trace summary for the plan
    And the evaluator reads the carried variables

  @unit
  Scenario: A list selected as JSON text is read as a list
    Given a statement that selects contexts or expected contexts as the text of a JSON list
    When the evaluator reads the carried variables
    Then each item of the list is one context
    And an empty list or an empty text is no contexts

  @unit
  Scenario: Any other selected text stays one context
    Given a statement that selects contexts as a plain text
    When the evaluator reads the carried variables
    Then the whole text is one context

  @unit
  Scenario: A matched run of a plan without variables keeps the monitor's mappings
    When executeEvaluation arrives from the micro-batch for a plan that selects no variable
    Then the evaluator reads the monitor's own mappings

  @unit
  Scenario: A matched run whose monitor no longer runs on the micro-batch is dropped
    Given the monitor was saved with a streaming plan after the trace was matched
    When executeEvaluation arrives from the micro-batch
    Then it is dropped without a run

  @integration
  Scenario: A matched trace carries the evaluator version its monitor ran at the read
    Given the monitor runs version 1 of its evaluator
    When the project's micro-batch matches a trace
    Then the sent command names that evaluator and version 1

  @unit
  Scenario: A matched run is judged with the evaluator version it was matched at
    Given a trace matched while the monitor ran version 1 of its evaluator
    And the online evaluation was saved as version 2 before the run
    When executeEvaluation arrives from the micro-batch
    Then the judge runs with version 1's configuration
    And the run records version 1

  @unit
  Scenario: A matched run whose evaluator version can no longer be read is dropped
    Given a trace matched while the monitor ran version 1 of its evaluator
    And version 1 can no longer be read
    When executeEvaluation arrives from the micro-batch
    Then it is dropped without a run
    And a retried run ends as skipped, saying the version it matched with is gone

  @unit
  Scenario: A matched run whose online evaluation now runs another evaluator is dropped
    Given a trace matched while the monitor ran one evaluator
    And the online evaluation was saved with another evaluator before the run
    When executeEvaluation arrives from the micro-batch
    Then it is dropped without a run

  @unit
  Scenario: A matched run whose online evaluation was turned off is dropped
    Given a trace matched while the online evaluation was on
    And it was turned off before the run
    When executeEvaluation arrives from the micro-batch
    Then it is dropped without a run

  @unit
  Scenario: A match made with no evaluator is dropped once the online evaluation runs one
    Given a trace matched while the monitor ran no evaluator
    And the online evaluation was saved with an evaluator before the run
    When executeEvaluation arrives from the micro-batch
    Then it is dropped without a run

  @unit
  Scenario: A match naming an evaluator is dropped once the online evaluation runs none
    Given a trace matched while the monitor ran one evaluator
    And the online evaluation was saved without an evaluator before the run
    When executeEvaluation arrives from the micro-batch
    Then it is dropped without a run

  @unit
  Scenario: A match whose evaluator had no version number is judged with the current version
    Given a trace matched while the monitor's evaluator had no version number
    When executeEvaluation arrives from the micro-batch
    Then the judge runs with the monitor's current version

  @unit
  Scenario: Whether a match still runs on the micro-batch is decided by the online evaluation as saved now
    Given a trace matched while the monitor ran a deterministic version on a streaming plan
    And the online evaluation was saved with an LLM judge before the run
    When executeEvaluation arrives from the micro-batch
    Then it is dropped as no longer running on the micro-batch

  @unit
  Scenario: A match judged at an older version reads the settings saved with the match
    Given a trace matched while the monitor ran version 1 with its own settings
    And the online evaluation was saved as version 2 with other settings before the run
    When executeEvaluation arrives from the micro-batch
    Then the judge runs with the settings saved with the match

  @unit
  Scenario: A run judged at an older version does not count toward the automatic pause
    Given a trace matched while the monitor ran version 1 of its evaluator
    And the online evaluation was saved as version 2 before the run
    When the run is judged at version 1
    Then its outcome is not counted toward the online evaluation's error rate

  @unit
  Scenario: A match made at an LLM version reads the mapped trace data after a deterministic version was saved
    Given a trace matched while the monitor ran an LLM judge on a plan that selects no variable
    And the online evaluation was saved with a deterministic version before the run
    When executeEvaluation arrives from the micro-batch
    Then the LLM judge reads the trace data through the monitor's mappings

  @unit
  Scenario: A match judged at its current version reads the settings saved with the match
    Given a trace matched while the monitor held some settings
    And only the settings were saved since, with the evaluator version unchanged
    When executeEvaluation arrives from the micro-batch
    Then the judge runs with the settings saved with the match

  @unit
  Scenario: A matched run is not sampled again
    Given a trace matched while the monitor sampled every trace
    And the sample was lowered so that the trace is left out before the run
    When executeEvaluation arrives from the micro-batch
    Then the judge still runs

  @unit
  Scenario: A matched run whose evaluator version cannot be read for now fails instead of being dropped
    Given a trace matched while the monitor ran version 1 of its evaluator
    And the evaluator store cannot be read when the run is prepared
    When executeEvaluation arrives from the micro-batch
    Then the run fails so it is retried, and it is not dropped

  @unit
  Scenario: A match queued before matches named a version is judged with the current version
    Given a matched command that names no evaluator version
    When executeEvaluation arrives from the micro-batch
    Then the judge runs with the monitor's current version

  @unit
  Scenario: Variables too large to carry end as a reported skip
    Given a matched trace whose selected variables pass 256 KB
    When the project's micro-batch runs
    Then the run is sent without them
    And it ends as a skipped run that says the variables are too large

  @unit
  Scenario: A matched run counts toward the daily cap
    Given the monitor's daily cap is already spent today
    When executeEvaluation arrives from the micro-batch
    Then the run is skipped as daily_cap_reached

  @unit
  Scenario: A resent matched trace runs the judge once
    When the micro-batch sends the same matched trace twice
    Then both sends keep the arriving run's evaluation id and the micro-batch job id

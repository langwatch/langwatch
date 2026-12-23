Feature: A conversation-level online evaluation is judged once per end
  Behind release_online_evaluations_editor, a conversation-level online evaluation reads FROM
  conversations. A conversation ends on the reserved langwatch.conversation.ended span attribute,
  on the "Also ends when" condition, or after N quiet minutes, all set in the level settings.
  Each end is checked against the query with one page pass on the one-minute micro-batch,
  judged once (the judged mark is per evaluation, conversation and end trace), and a resumed
  conversation is judged again with the latest result kept. Sampling hashes the conversation id.
  ADR-260 (dev/docs/adr/260-online-evaluation-conversation-level.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a conversation-level online evaluation whose query reads FROM conversations

  @unit
  Scenario: A settled trace of a conversation is queued as an arrival when the end rule reads it
    Given the end rule ends on langwatch.conversation.ended
    When a trace of the conversation settles and its evaluation is prepared
    Then the trace is queued for the micro-batch as an arrival
    And no run and no result are recorded for it yet

  @unit
  Scenario: An end rule with quiet minutes only queues nothing on arrival
    Given the end rule ends only after 30 quiet minutes
    When a trace of the conversation settles and its evaluation is prepared as an arrival
    Then nothing is queued and nothing is judged

  @unit
  Scenario: The quiet command queues the conversation's end on its last trace
    Given the end rule ends after 30 quiet minutes
    When the conversation's delayed thread command runs after 30 quiet minutes
    Then its trace is queued for the micro-batch as the conversation's end

  @unit
  Scenario: A quiet end the full queue refuses is judged by its thread command
    Given the monitor's micro-batch queue is full
    When the conversation's delayed thread command runs after its quiet minutes
    Then nothing is queued, and the command judges the end itself on its stored preconditions
    And it claims the end, so no other command judges it again
    And a per-trace end check the full queue refuses is dropped, as before

  @unit
  Scenario: A trace with no conversation is never judged at conversation level
    When a trace without a conversation id settles
    Then nothing is queued and nothing is judged

  @unit
  Scenario: The trigger sends an arrival beside the quiet command when the end rule reads arrivals
    Given the end rule ends on langwatch.conversation.ended or after 30 quiet minutes
    When a trace of the conversation settles
    Then the trigger sends the delayed thread command and a per-trace arrival command
    And the arrival command is marked as an arrival

  @unit
  Scenario: The trigger sends a quiet end for each trace of the conversation
    Given the end rule ends after 30 quiet minutes
    When three traces of the conversation settle a second apart
    Then the trigger sends one delayed quiet end per trace, each marked as an end
    And each waits the quiet minutes under a job id of its own trace

  @unit
  Scenario: Without the flag a quiet end per trace is dropped
    Given release_online_evaluations_editor is off
    When a quiet end of one trace is prepared
    Then it is dropped with no run

  @unit
  Scenario: Without the flag a moved conversation keeps its thread command
    Given release_online_evaluations_editor is off for the project
    And a monitor whose query and end rule the upgrade moved from its idle timeout
    When the conversation's delayed thread command runs after its quiet minutes
    Then it is judged on the thread path when its stored preconditions are met
    And the command is dropped once the query, or the idle timeout alone, was changed

  @unit
  Scenario: Without the flag a marked arrival and the thread command are both dropped
    Given release_online_evaluations_editor is off
    When a marked arrival command and the delayed thread command are prepared
    Then both are dropped with no run and no trace read
    And the thread command is not judged on the empty preconditions the editor saved

  @unit
  Scenario: A conversation is sampled by its id, the same for every trace
    Given the evaluation samples 50% of conversations
    When two traces of the same conversation settle
    Then both are in the sample, or both are out of it

  @unit
  Scenario: Without the flag a conversation-level monitor with a query judges no conversation
    Given release_online_evaluations_editor is off and the evaluation samples 50%
    When traces of the same conversation settle
    Then none of them is read or judged, sampled or not

  @unit
  Scenario: One command reads the flag once, for its sample and its route
    Given release_online_evaluations_editor reads on and then off for the same project
    When a settled trace of a conversation-level evaluation is prepared
    Then the flag is read once
    And the trace takes the conversation path it was sampled for

  @unit
  Scenario: An arrival check whose monitor no longer runs a conversation query is dropped
    Given an arrival check was queued while the monitor ran a conversation-level query
    When the query is cleared before the check runs
    Then the arrival is dropped and no other path judges it

  @unit
  Scenario: A quiet end whose monitor no longer runs a conversation query is dropped
    Given a quiet end was sent while the monitor ran a conversation-level query
    When the query is cleared before the quiet end runs
    Then the quiet end is dropped and no other path judges it

  @unit
  Scenario: The end check statement is built from the end rule, never from the query
    Given the end rule ends on langwatch.conversation.ended or when Attributes['metadata.status'] = 'closed'
    Then the end check reads traces whose spans set langwatch.conversation.ended to true, or that meet the condition
    And the query is not part of it

  @integration
  Scenario: An arrival whose span sets the end attribute ends the conversation and is judged
    Given a queued arrival whose trace has a span with langwatch.conversation.ended set to true
    And the query matches the conversation, selecting the conversation as "conversation"
    When the project's micro-batch runs
    Then the end check returns the trace
    And one page pass runs over the end trace and its conversation
    And executeEvaluation is sent for the end trace, carrying "conversation"

  @unit
  Scenario: A built-in judge reads the selected conversation transcript as written
    Given a conversation-level query selects the conversation as a rendered transcript
    When a built-in judge's evaluator data is built from the query's variables
    Then the transcript reaches the judge unchanged, with no input refused

  @integration
  Scenario: An arrival that ends nothing leaves the queue unjudged
    Given a queued arrival whose trace is projected and neither sets the end attribute nor meets the condition
    When the project's micro-batch runs
    Then nothing is sent and the arrival leaves the queue

  @integration
  Scenario: An end overtaken by a newer trace is stale and judges nothing
    Given a queued end on a trace that is no longer its conversation's latest trace
    When the project's micro-batch runs three times
    Then nothing is sent and the end leaves the queue after its last tick

  @integration
  Scenario: An end read before its conversation's rows settle is judged on a later tick
    Given a queued end whose conversation still holds an unmerged version of an earlier trace that reads as later
    And the project's micro-batch ran once and sent nothing
    When the stale version merges away and the micro-batch runs again
    Then the end trace is sent with its conversation's row, read again at that tick

  @integration
  Scenario: An end the query does not match is checked again, then leaves
    Given a queued end whose conversation the query does not match
    When the project's micro-batch runs three times
    Then nothing is sent and the end leaves the queue after its last tick

  @unit
  Scenario: The same end is judged once
    Given a conversation end already judged for its end trace
    When a second matched command for the same end trace is prepared, from the quiet minutes
    Then it is dropped as already judged, with no run

  @unit
  Scenario: A matched quiet end goes back to the thread path when the flag turned off
    Given the micro-batch matched a conversation end of a monitor whose query the upgrade moved from its idle timeout
    And release_online_evaluations_editor turned off before the end ran
    When the end came from the quiet minutes
    Then it is judged on the thread path, on its stored preconditions, as the thread command was
    And it is dropped as already judged when another command already judged the same end

  @unit
  Scenario: A matched end of a query the editor wrote is dropped when the flag turned off
    Given the micro-batch matched a conversation end of a monitor whose query the editor wrote
    And release_online_evaluations_editor turned off before the end ran
    When the end came from the quiet minutes or from the trace's end attribute
    Then it is dropped, since without the flag that query judges nothing on any path

  @unit
  Scenario: A redelivered matched end is still judged
    Given a matched end whose mark its own run holds
    When the same command is delivered again
    Then it is judged

  @unit
  Scenario: The judged mark survives a lost claim through the run
    Given the claim for an end is gone but a finished run of the evaluation exists on its end trace
    When another matched command for that end is prepared
    Then it is dropped as already judged

  @unit
  Scenario: A resumed conversation is judged again at its new end
    Given a conversation judged at its end trace "t1"
    When it resumes and ends again at "t2"
    Then the end at "t2" is judged

  @integration
  Scenario: The results count only the latest result of each conversation
    Given a conversation-level evaluation with two runs on one conversation, a fail then a pass
    When its results are read
    Then the conversation counts once, as a pass
    And the cost of both runs counts

  @unit
  Scenario: A thread-level evaluation without a query counts the latest result of each conversation too
    Given a thread-level evaluation saved before conversation-level queries, with no query
    When its results are read
    Then each conversation counts once, by its latest run
    And a trace-level evaluation keeps counting every run

  @unit
  Scenario: A stored conversation-level query over traces judges nothing until saved again
    Given a conversation-level evaluation saved with a query FROM traces
    When a trace of its conversation settles
    Then it is skipped as saved before conversation-level queries, with no run
    And a query whose own FROM names conversations bare, in backticks or in double quotes is not skipped
    And a bracket inside a quoted alias does not hide that FROM

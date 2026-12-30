Feature: Follow-up actions live and die with their online evaluation, within volume guards

  A trigger whose monitorId names an online evaluation is one of that evaluation's follow-up
  actions. Deleting the evaluation removes them; pausing it quiets them with no state of its
  own. The value alert sweep runs on its own per-project LangWatchQL budget, apart from the
  members' per-minute limit, and a per-row notify action lists at most 2,000 matches a day.
  Design: the online evaluations makeover, deliveries 4.7 and 4.10.

  Rule: Deleting an evaluation removes its follow-up actions

    @unit
    Scenario: The monitor deleted fact soft-deletes the triggers that follow up on it
      Given two triggers with monitorId "mon-1" and one with monitorId "mon-2"
      When automation handles monitor's deleted fact for "mon-1"
      Then both "mon-1" triggers are deleted and inactive
      And the "mon-2" trigger is untouched

    @unit
    Scenario: A deleted Slack follow-up action releases its connection claim
      Given a Slack trigger with monitorId "mon-1" holding its connection's claim
      When automation handles monitor's deleted fact for "mon-1"
      Then the connection claim is released, as deleting the trigger by hand releases it

    @unit
    Scenario: A redelivered monitor deleted fact changes nothing
      Given automation already handled the deleted fact for "mon-1"
      When the same fact is delivered again
      Then no trigger is written and no claim moves

    @unit
    Scenario: A Slack release that failed is retried when the fact is delivered again
      Given a Slack follow-up action whose connection release fails once
      When the monitor deleted fact is handled and then delivered again
      Then the first handling leaves the action undeleted
      And the redelivery releases the claim and deletes the action

    @unit
    Scenario: A Slack release that failed during a pause is retried by the next pause
      Given a Slack follow-up action whose connection release fails once
      When it is paused and then paused again
      Then the first pause leaves the action active
      And the second pause releases the claim and pauses the action

    @unit
    Scenario: A trigger write that fails after the release takes the Slack claim back
      Given a Slack follow-up action holding its connection's claim
      When it is deleted and the trigger write fails after the release
      Then the connection is claimed again and the action stays live

    @unit
    Scenario: A pause whose write commits before it fails leaves the Slack claim released
      Given a Slack follow-up action holding its connection's claim
      When it is paused and the trigger write commits, then reports a failure
      Then the connection is not claimed again, since the stored action is paused

    @unit
    Scenario: The delete confirmation counts the follow-up actions that go with the evaluation
      Given two live triggers and one deleted trigger with monitorId "mon-1"
      When the follow-up actions of "mon-1" are counted
      Then the count is 2

  Rule: Replicating an evaluation copies its follow-up actions onto the copy

    @unit
    Scenario: A replica made with no actor copies its follow-up actions as the service actor
      Given an evaluation "mon-1" with an email follow-up action
      When automation handles monitor's replicated fact for its copy with no actor
      Then the copy is written as the target project's service actor

    @unit
    Scenario: A redelivered monitor replicated fact copies nothing twice
      Given automation already copied the two follow-up actions of "mon-1" onto its replica
      When the same fact is delivered again
      Then the replica still has two follow-up actions

    @unit
    Scenario: A copy cut short resumes without duplicating the actions it already wrote
      Given a replica that already holds a copy of one of the source's two follow-up actions
      When automation handles monitor's replicated fact
      Then only the missing action is copied

  Rule: A fired value alert links to the page it watches

    @unit
    Scenario: A value alert on an online evaluation links to the evaluation
      Given a pass rate alert following up on "monitor_1" whose value breaches
      When it fires
      Then its link opens the evaluation's page over the alert's window, not an empty link

  Rule: A trigger whose evaluation is gone is skipped until the fact is handled

    @unit
    Scenario: The value alert sweep skips a value alert whose evaluation is gone
      Given a value alert with monitorId "mon-1" and no monitor "mon-1" in the project
      When the sweep checks it
      Then the check is recorded as skipped with subject_missing and no statement runs

    @unit
    Scenario: The micro-batch leaves out a trigger whose evaluation is gone
      Given a micro-batch trigger with monitorId "mon-1" and no monitor "mon-1" in the project
      When the project's micro-batch runs
      Then no pass runs for that trigger and no match is recorded

    @unit
    Scenario: An evaluation result does not wake a trigger whose evaluation is gone
      Given an in-memory evaluations trigger with monitorId "mon-1" and no monitor "mon-1"
      When a failing result for "mon-1" settles
      Then no match is recorded for that trigger

    @unit
    Scenario: Settlement skips a match whose evaluation was deleted or paused since it matched
      Given a notify trigger and a label trigger with monitorId "mon-1" holding a recorded match
      And monitor "mon-1" was deleted or paused after the match
      When settlement dispatches the match
      Then nothing is sent or written and the skip is logged as subject_missing or evaluation_paused

  Rule: A paused evaluation quiets its follow-up actions with no state of its own

    @unit
    Scenario: The Automations list says a follow-up action is paused with its evaluation
      Given a trigger with monitorId "mon-1" whose monitor is disabled
      And a trigger with monitorId "mon-2" whose monitor reached its daily cap until tomorrow
      And a trigger with monitorId "mon-3" whose monitor is running
      When the Automations list is read
      Then the first two rows have pausedWithEvaluation true and the third false

    @integration
    Scenario: The REST list and get say when an automation is paused with its evaluation
      Given a trigger with monitorId "mon-1" whose monitor is disabled
      And a trigger with monitorId "mon-2" whose monitor is running
      When the automations are read with GET /api/triggers and GET /api/triggers/{id}
      Then the first answers pausedWithEvaluation true and the second false, on both

    @integration
    Scenario: A write whose pause status cannot be read is refused before it lands
      Given a trigger with monitorId "mon-1" and a monitor store that cannot be read
      When the automation is disabled or renamed through the REST API
      Then the request fails and the stored automation is unchanged

    @unit
    Scenario: A value alert on a paused evaluation holds its incident and never fires on no data
      Given a value alert with monitorId "mon-1" and an open incident
      And monitor "mon-1" is paused
      When the sweep checks it
      Then the check is recorded as skipped with evaluation_paused
      And no statement runs and the incident stays open

  Rule: The value alert sweep has its own LangWatchQL budget

    @unit
    Scenario: A value alert's statement is counted against the alert sweep budget
      Given a due value alert
      When the sweep checks it
      Then its statement runs with rateBudget alert_sweep, not against the members' limit

    @unit
    Scenario: A check refused by the sweep budget records a skip and keeps its incident
      Given a value alert with an open incident
      And the project's alert sweep budget is spent
      When the sweep checks it
      Then the check is recorded as skipped with sweep_budget_spent
      And the incident stays open and nothing is sent

  Rule: A per-row notify action lists at most 2,000 matches a day

    @unit
    Scenario: Matches past the daily ceiling are counted, not listed or recorded
      Given a Slack trigger that listed 2,000 matches today
      When a digest of 3 more confirmed matches settles
      Then the digest lists no trace and says 3 more matched today with a link to the traces
      And no sent row is written for those traces

    @unit
    Scenario: A digest that crosses the ceiling lists the matches under it and counts the rest
      Given a Slack trigger that listed 1,999 matches today
      When a digest of 3 confirmed matches settles
      Then the digest lists 1 trace and says 2 more matched today
      And a sent row is written for the listed trace only

    @unit
    Scenario: A redelivered digest past the ceiling counts each trace once
      Given a digest of 3 matches past the ceiling was dispatched
      When the same digest is delivered again
      Then the day's count grows by 3, not 6

    @unit
    Scenario: A digest retried after midnight counts against the new day
      Given a digest of 1 match was counted yesterday and its send failed
      And the trigger listed 2,000 matches today
      When the digest is retried today
      Then the match is counted against today and is not listed

    @unit
    Scenario: A retried digest keeps each match's first admission
      Given trace A took the last listed slot of the day and trace B the first one past it
      And more matches were counted after them
      When the digest of A and B is retried before its send was recorded
      Then A is still listed and B is still counted only

    @integration
    Scenario: The Redis notify ceiling keeps each match's first admission
      Given a test Redis
      When trace A is counted, then trace B, then trace A again
      Then the retry of A answers the count A was first admitted at

    @unit
    Scenario: A retried persist claim reads the day's live count
      Given the memory persist ceiling counted trace A, then trace B
      When trace A is counted again
      Then it answers today's live count, as the Redis persist keys do

    @unit
    Scenario: A ceiling notice redelivered on a later day counts toward that day
      Given yesterday's ceiling notice was recorded as sent
      When the same digest's notice is recorded again today
      Then today's notice counts as sent

    @unit
    Scenario: The unlisted matches link opens the traces the trigger's filter matches
      Given a trigger whose filter is "error:true AND model:gpt-5" that listed 2,000 matches today
      When a digest of 1 more confirmed match settles
      Then the traces link opens the traces page searched by "error:true AND model:gpt-5"

    @unit
    Scenario: Past the ceiling, a digest of only the notice goes out once a day per trigger
      Given a trigger that listed 2,000 matches today
      When three more digests settle, each holding only matches past the ceiling
      Then only the first is sent
      And the other two are held back with the reason ceiling_notice_already_sent_today

    @unit
    Scenario: A notice-only email goes out again the next day
      Given an email trigger past the ceiling sent its notice-only digest today
      When the next day a notice-only digest settles past that day's ceiling
      Then it is sent to the same recipients, not held back by yesterday's send

    @unit
    Scenario: A default email or Slack digest past the ceiling carries the notice
      Given an email trigger and a Slack webhook trigger with no saved template, past the ceiling
      When a digest of 3 more confirmed matches settles
      Then each message says 3 more matched today with a link to the traces

    @unit
    Scenario: A default digest past the ceiling keeps the configured message
      Given an email trigger and Slack webhook triggers on text and on Block Kit, each with a message and no saved template
      When a digest that crosses the ceiling settles
      Then each message carries the configured message beside the ceiling notice

    @unit
    Scenario: The rendered digest carries the ceiling notice ahead of the template
      Given a template context whose digest has 5 unlisted matches and a traces link
      When the Slack and email messages are rendered
      Then each starts with a notice naming the 5 unlisted matches and the link

    @unit
    Scenario: The email ceiling notice links to the traces page
      Given a template context whose digest has unlisted matches and a traces link
      When the email is rendered
      Then the notice carries the traces link as an anchor, not as plain text

    @unit
    Scenario: A Block Kit digest with banners stays within Slack's 50 blocks
      Given a Block Kit template that yields 50 blocks and a digest past the ceiling
      When the Slack message is rendered as a test fire
      Then it has 50 blocks, the two banners first, and the template blocks past that dropped

Feature: Ask Langy to investigate, as a follow-up action of an online evaluation

  An "Ask Langy to investigate" trigger (action ASK_LANGY) collects the failing results of one
  online evaluation for a window and starts one team Langy investigation over the whole batch.
  Langy's finding lands in the team's Agent Feed. Limits per evaluation and per project, a charge
  on the evaluation's daily cap and a stopper keep it from spending when nobody reacts to the
  findings. On hold until team Langy lands; scenarios tagged @unimplemented wait for it.
  Design: dev/docs/adr/264-ask-langy-to-investigate.md.

  Rule: The action's settings

    @unit
    Scenario: The action's settings default to 3 a day and a stop after 10 ignored findings
      Given an Ask Langy action saved with no settings
      Then it allows 3 investigations a day and pauses after 10 findings in a row with no reaction

    @unit
    Scenario: The stopper threshold outside 1 to 50 is refused
      When an ASK_LANGY action is given stopAfterIgnored 0 or 51
      Then it is refused with a validation error naming stopAfterIgnored

    @unit
    Scenario: The daily limit outside 1 to 20 is refused
      When an ASK_LANGY action is given maxPerDay 0 or 21
      Then it is refused with a validation error naming maxPerDay

  Rule: The action is saved on a follow-up statement only

    @unimplemented
    Scenario: Ticking Ask Langy saves an ASK_LANGY trigger on the evaluation's fail statement
      Given the online evaluation editor flag is on and insights are on for the project
      When a member ticks "Ask Langy to investigate" on an evaluation and saves
      Then an ASK_LANGY trigger is stored with the evaluation's fail statement
      And it waits 15 minutes per batch, at most 3 investigations a day and stops after 10 findings in a row nobody reacted to

    @unimplemented
    Scenario: An ASK_LANGY action with no statement is refused
      When a member saves an ASK_LANGY trigger with a legacy filter and no query
      Then the save is refused with the code trigger_action_requires_query

    @unimplemented
    Scenario: An ASK_LANGY action on the immediate cadence is refused
      When a member saves an ASK_LANGY trigger with the cadence "immediate"
      Then the save is refused with a validation error naming the cadence

  Rule: The previous release skips a stored ASK_LANGY row

    @integration
    Scenario: The stored row reads on the previous schema and matches nothing there
      Given an ASK_LANGY trigger saved by this release
      When the previous release's Prisma client reads the project's triggers
      Then the read succeeds and the row holds an action the previous client knows
      And the previous release's plan schema cannot read the row's plan
      And the previous release's match path for the row is skip

    @integration
    Scenario: The previous release's follow-up block leaves the stored row as it is
      Given an ASK_LANGY trigger saved by this release
      When the previous release's follow-up block reads the evaluation's triggers
      Then it does not draw the row as a ticked email with no recipients
      And without the row's template marker it would have

    @integration
    Scenario: A row the previous release rewrote reads as what that release saved
      Given an ASK_LANGY row whose plan the previous release saved again without requires
      When this release reads it
      Then it reads as the enum action the previous release saved, not as ASK_LANGY

    @unit
    Scenario: A row whose action kind this release does not know is left out
      Given a stored trigger whose actionKind is "SOMETHING_LATER"
      When the project's triggers are read
      Then that row is not among them and the other triggers are

  Rule: Failures are batched and grouped by evaluation

    @unimplemented
    Scenario: One batch of failures becomes one investigation
      Given an ASK_LANGY trigger on an evaluation with the 15 minute cadence
      And 7 failing results landed in the window
      When settlement sends the window's digest
      Then one team Langy turn is started naming the evaluation, the window and the 7 trace ids

    @unimplemented
    Scenario: A batch of more than 50 failures hands Langy 50 trace ids and the count
      Given 80 failing results landed in the window
      When settlement sends the window's digest
      Then the turn carries 50 trace ids and a total of 80

    @unimplemented
    Scenario: A rate alert opening asks for one investigation over its window
      Given an ASK_LANGY trigger on a pass rate value statement
      When the value alert opens
      Then one team Langy turn is started over the alert's window with no trace ids

    @unimplemented
    Scenario: A batch alert's breached window asks for one investigation over that window
      Given an ASK_LANGY trigger on an evaluation's batch pass rate under 90%
      When a batch window settles with a pass rate of 70%
      Then one team Langy turn is started over that window, keyed by the trigger and the window's end
      And the same window settling again starts no second turn

    @unimplemented
    Scenario: The same batch delivered twice asks once
      Given settlement already started the window's investigation
      When the digest is delivered again
      Then the turn is asked with the same idempotency key, so no second turn starts

  Rule: Rate limits stop spending before anything is asked

    @unimplemented
    Scenario: The evaluation's daily limit drops the batch
      Given an ASK_LANGY trigger with maxPerDay 2 that asked twice today
      When the next batch is sent
      Then no investigation is asked and the batch is counted as limited

    @unimplemented
    Scenario: The project's daily limit drops the batch
      Given the project asked for 20 investigations today across its evaluations
      When another evaluation's batch is sent
      Then no investigation is asked and the batch is counted as limited

    @unimplemented
    Scenario: A capped evaluation asks for nothing
      Given the evaluation's daily cap has no room for the investigation's charge
      When the batch is sent
      Then no investigation is asked

    @unimplemented
    Scenario: The turn's recorded cost settles the hold on the evaluation's daily cap
      Given an investigation held 0.50 USD on the evaluation's daily cap
      When Langy records the turn's cost as 0.18 USD
      Then the evaluation's spend for the day counts 0.18 USD for that investigation
      And until the cost is recorded, the held 0.50 USD stands

    @unimplemented
    Scenario: A refusal other than a rate limit drops the batch without failing the digest
      Given Langy refuses the turn with langy_unattended_team_unavailable
      When the batch is sent
      Then the digest completes and nothing is retried

    @unimplemented
    Scenario: A Langy rate limit refusal tries the batch again
      Given Langy refuses the turn with langy_turns_rate_limited
      When the batch is sent
      Then the digest is tried again with the same idempotency key

  Rule: The stopper pauses the action when findings are ignored

    @unimplemented
    Scenario: The last N findings with no reaction pause the action
      Given an ASK_LANGY trigger with stopAfterIgnored 3
      And its last 3 findings got no reaction from any member
      When the next batch is sent
      Then no investigation is asked
      And the trigger is paused with the reason langy_findings_ignored

    @unimplemented
    Scenario: One reaction among the last N keeps the action running
      Given an ASK_LANGY trigger with stopAfterIgnored 3
      And one of its last 3 findings was opened
      When the next batch is sent
      Then an investigation is asked

    @unimplemented
    Scenario: Fewer findings than the threshold never stop it
      Given an ASK_LANGY trigger with stopAfterIgnored 3 and 2 ignored findings
      When the next batch is sent
      Then an investigation is asked

    @unimplemented
    Scenario: Resume counts only the findings after it
      Given an ASK_LANGY trigger paused with the reason langy_findings_ignored
      When a member resumes it
      Then it is active, its pause reason is cleared and findingsCountFrom is now
      And the findings before the resume no longer count toward the stopper

  Rule: The editor and the Automations page show the action

    @unimplemented
    Scenario: The follow-up block offers Ask Langy with its settings
      Given the online evaluation editor flag and insights are on
      When a member opens the follow-up actions of an evaluation
      Then "Ask Langy to investigate" is offered next to Send alert, with no "Soon" label
      And its settings show the batch window, investigations per day and the stopper number

    @unimplemented
    Scenario: The follow-up block hides Ask Langy where insights are off
      Given insights are off for the project
      When a member opens the follow-up actions of an evaluation
      Then "Ask Langy to investigate" is not offered

    @unimplemented
    Scenario: A paused action says why with the number and offers Resume
      Given an ASK_LANGY action paused after 10 ignored findings
      When a member opens the evaluation's follow-up actions
      Then the action reads "Paused: Langy's last 10 findings got no reaction"
      And a Resume button turns it back on

    @unimplemented
    Scenario: The Automations page lists the action by its name
      Given an ASK_LANGY trigger
      When the Automations page lists the project's triggers
      Then its action reads "Ask Langy to investigate" and its status names the pause reason when paused

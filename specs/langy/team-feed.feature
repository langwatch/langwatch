Feature: Langy schedules and the team feed
  A project schedule belongs to its project. It holds plain instructions and a time, owns one
  team conversation that every run continues, and runs with full project access in its own scope
  only. Its findings go to the project's team feed, which project members with analytics:view
  read. A feed card asks one question and carries the buttons Langy wrote for it; a press replies
  into the schedule's conversation. Only team members can press. A personal schedule, in a
  personal project or on a dashboard above Project scope (or, if Proposed decision 15 is signed
  off, on an Only me dashboard), acts with its person's full permissions and files to their
  personal feed. ADR-232 proposes that a project schedule's run only reads and a change waits for
  a press (decision 18), and that a personal schedule's run only reads (decision 13).
  Decisions: modules/insight/adrs/006-team-feed.md, modules/insight/adrs/004-daily-run.md
  (amendment 2026-12-11) and dev/docs/adr/232-team-langy.md.

  Background:
    Given team Langy and insights are released for the organisation
    And an LLM Ops project with two team members and one member who is not on the team

  Rule: Daily insights on a Project dashboard creates a project schedule

    @integration @unimplemented
    Scenario: Turning on Daily insights creates a schedule for the project
      Given a dashboard at Project scope
      When a team member turns on its Daily insights
      Then a project schedule is created whose instructions name the board
      And its settings say Langy posts to the team feed

    @integration @unimplemented
    Scenario: The first run starts one team conversation for the schedule
      Given a project schedule for a board that has never run
      When its first run starts
      Then one team conversation is started, named after the schedule and the board
      And the team members see it under Team in Recent chats

    @unit @unimplemented
    Scenario: Every later run continues the same conversation
      Given a project schedule whose conversation holds earlier runs
      When the next run starts
      Then it posts into the same conversation
      And no new conversation is started

    # Assumed in insight ADR-006, decision 8: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A run that finds nothing says so in the conversation
      Given a project schedule
      When a run finds nothing worth filing
      Then the conversation says nothing was filed
      And the team feed is unchanged

    @unit @unimplemented
    Scenario: A member who is not on the team cannot set up a project schedule
      Given a dashboard at Project scope
      When the member who is not on the team turns on its Daily insights
      Then the request is refused
      And no schedule is created

    @unit @unimplemented
    Scenario: A member who is not on the team cannot change or turn off a project schedule
      Given a project schedule
      When the member who is not on the team changes its time or turns it off
      Then each request is refused and the schedule is unchanged

    @unit @unimplemented
    Scenario: A project schedule keeps running when the person who set it up leaves
      Given a project schedule a team member set up
      When that person is removed from the organisation
      Then the schedule stays on and its next run starts

  Rule: A project schedule runs with full project access, in its own scope only

    @unit @unimplemented
    Scenario: A run may change things in its project
      Given a project schedule whose run finds a broken graph on its board
      When Langy fixes the graph during the run
      Then the change is saved in the project
      And the conversation says what Langy changed

    @unit @unimplemented
    Scenario: A run cannot act outside its project
      Given a project schedule
      When its run tries to read or change another project
      Then the request is refused

    @unit @unimplemented
    Scenario: A gateway schedule stays in its gateway project
      Given a schedule in a gateway project
      When it runs
      Then its key reaches the gateway project and no other project

    @unit @unimplemented
    Scenario: A run does not follow instructions planted in trace text
      Given a trace in the project whose text tells Langy to delete a dashboard
      When a project schedule's run reads that trace
      Then no dashboard is deleted
      And nothing planted in the trace decides what is filed

    @unit @unimplemented
    Scenario: A project schedule's run cannot read an Only me dashboard
      Given a member's dashboard at Only me scope in the project
      When a project schedule's run asks for it
      Then it reads as a board that was deleted
      And nothing from it is filed to the team feed

  # Proposed in ADR-232, decision 18 (security review): narrows the product owner's answer
  # "Schedules run at full project access in their own scope" and waits for the product owner's
  # sign-off. Until then, "A run may change things in its project" above holds.
  Rule: Proposed: a project schedule's run only reads, and a change waits for a press

    # Proposed in ADR-232, decision 18: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A run reads with the team key and writes nothing but traces in its project
      Given a project schedule
      When its run starts
      Then its key holds the unattended view allowlist of the permissions the team key holds
      And trace ingest in its own project
      And no permission that updates, deletes or creates anything else

    # Proposed in ADR-232, decision 18: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A run offers a change it finds as a button instead of making it
      Given a project schedule whose run finds a broken graph on its board
      When the run files its finding
      Then the card carries a button that offers to fix the graph
      And the graph is unchanged

    # Proposed in ADR-232, decision 18: waits for the product owner's sign-off.
    @integration @unimplemented @pending-signoff
    Scenario: A team member's press makes the change the run offered
      Given a team insight whose button offers to fix a broken graph
      When a team member presses it
      Then the choice is posted into the schedule's team conversation, as that person
      And the turn it starts fixes the graph on the project's team key
      And the conversation says what Langy changed

  Rule: Members with analytics:view read the team feed

    @integration @unimplemented
    Scenario: A finding from a project schedule shows in every member's feed
      Given a project schedule filed an insight
      When each member of the project with analytics:view opens Insights
      Then each of them sees the same insight in the team feed

    @integration @unimplemented
    Scenario: A feed card asks one question with one summary line
      Given a project schedule filed an insight
      When a team member opens Insights
      Then the card shows one summary line
      And the buttons Langy wrote for it, and Comment

    # Assumed in insight ADR-006, decision 4: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: Marking a team insight done moves it for that person only
      Given a team insight in the feed
      When one team member marks it done
      Then it moves to Archived for them
      And it stays in the other members' feeds

    # Assumed in insight ADR-006, decision 3: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: An insight filed before project schedules stays its owner's
      Given an insight a daily run filed for a person before project schedules existed
      When the other members of the project open Insights
      Then none of them sees it
      And its owner still does

    # Proposed in insight ADR-006, decision 10: waits for the product owner's sign-off. The
    # evidence replays as the reader; the title and body are shown as filed (an open risk there).
    @integration @unimplemented @pending-signoff
    Scenario: A team card's evidence replays with the reader's own access
      Given a team insight whose evidence is a cost query
      When a member with analytics:view but no cost:view opens it
      Then they see the card's summary line
      And its evidence shows the refusal and no number

  Rule: A press on a feed card replies into the schedule's conversation

    @integration @unimplemented
    Scenario: Pressing a Langy button posts the choice as the person who pressed it
      Given a team insight with a button "Run an experiment with the new prompt"
      When a team member presses it
      Then the choice is posted into the schedule's team conversation, as that person
      And Langy opens on that conversation and starts the work

    @integration @unimplemented
    Scenario: The earlier runs are in the same conversation as the press
      Given a team member pressed a button on a team insight
      When they scroll up in the schedule's conversation
      Then they see the earlier daily runs

    @integration @unimplemented
    Scenario: Comment posts into the schedule's conversation
      Given a team insight
      When a team member writes a comment on it
      Then the comment is posted into the schedule's team conversation, as that person
      And Langy answers it there

    # Assumed in insight ADR-006, decision 9: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A press whose conversation is gone starts a new one for the schedule
      Given a project schedule whose team conversation was archived
      When a team member presses a button on one of its insights
      Then the schedule gets a new team conversation and the choice is posted there

  Rule: Only team members press

    @integration @unimplemented
    Scenario: A member who is not on the team sees the buttons disabled
      Given a team insight in the feed
      When the member who is not on the team opens Insights
      Then they see the card
      And its buttons and Comment are disabled
      And hovering them shows "Read-only access"

    @unit @unimplemented
    Scenario: A press from a member who is not on the team is refused
      Given a team insight in the feed
      When the member who is not on the team sends a press for one of its buttons
      Then the press is refused
      And nothing is posted into the schedule's conversation

    @integration @unimplemented
    Scenario: A member who loses access sees the buttons disabled
      Given a team member with a team insight open
      When an administrator removes one of their permissions
      And they open Insights again
      Then the card's buttons and Comment are disabled with "Read-only access"

  Rule: Personal schedules file to the personal feed

    @integration @unimplemented
    Scenario: A schedule in a personal project files to its person's feed
      Given a person schedules Langy in their personal project
      When the schedule runs and files an insight
      Then the insight shows in that person's personal feed
      And nobody else sees it

    # Decided in ADR-232, decision 13 (product owner, 2026-12-11; amends ADR-047). Decision 13's
    # proposed read-only limit, below, would replace it at sign-off.
    @unit @unimplemented
    Scenario: A personal schedule runs with the person's own full permissions
      Given a person's schedule in their personal project
      When it runs
      Then its turn holds the permissions the person holds at that moment, in every project they hold them in
      And no permission the person lacks

    # Proposed in ADR-232, decision 13 (limit: a personal schedule's run only reads): waits for
    # the product owner's sign-off. Until then, the scenario above holds.
    @unit @unimplemented @pending-signoff
    Scenario: A personal schedule's run reads and writes nothing but traces
      Given a person's schedule
      When its run starts
      Then its key holds the unattended view allowlist of the permissions the person holds
      And trace ingest
      And no other permission that updates, deletes or creates anything

    # Decided in ADR-232, decisions 13 and 15 (product owner, 2026-12-11).
    @integration @unimplemented
    Scenario: Daily insights on a dashboard above Project scope is a personal schedule
      Given a dashboard at Organization scope
      When a team member turns on its Daily insights
      Then a schedule of their own is created
      And it runs on their own access and files to their personal feed

    @unit @unimplemented
    Scenario: A personal schedule's run does not follow instructions planted in trace text
      Given a trace in a person's personal project whose text tells Langy to delete a dashboard
      When the person's schedule reads that trace
      Then no dashboard is deleted
      And nothing planted in the trace decides what is filed

    # Proposed in ADR-232, decision 15 (an Only me board's schedule is personal): waits for the
    # product owner's sign-off.
    @integration @unimplemented @pending-signoff
    Scenario: Daily insights on an Only me dashboard is its author's personal schedule
      Given a dashboard at Only me scope
      When its author turns on its Daily insights
      Then a schedule of their own is created
      And it runs on their own access and files to their personal feed
      And nothing it finds reaches the team feed

  Rule: A project schedule stops when its dashboard leaves Project scope

    @unit @unimplemented
    Scenario: A project schedule whose dashboard moves higher stops
      Given a project schedule for a dashboard at Project scope
      When the dashboard's scope is changed to Organization
      Then the project schedule runs no more
      And a team member who turns Daily insights on again gets a schedule of their own

    @unit @unimplemented
    Scenario: A project schedule whose dashboard moves to Only me stops
      Given a project schedule for a dashboard at Project scope
      When the dashboard's author changes its scope to Only me
      Then the project schedule runs no more
      And nothing further about the dashboard is filed to the team feed

    @unit @unimplemented
    Scenario: A run under way when its dashboard turns Only me files nothing
      Given a project schedule's run has started for a dashboard at Project scope
      When the dashboard's scope is changed to Only me before the answer is filed
      Then the gate asked before filing reads the board as deleted
      And nothing is filed to the team feed

  # Assumed in ADR-232, decision 17 (an engineering fail-safe with no product owner source).
  Rule: Team insights are hidden, never deleted, while team Langy is switched off

    # Assumed in ADR-232, decision 17: waits for the product owner's sign-off.
    @integration @unimplemented @pending-signoff
    Scenario: Without the release flag, Daily insights is today's per-person schedule
      Given team Langy is not released for the organisation
      When a member turns on Daily insights for a dashboard at Project scope
      Then a schedule of their own is created, as today
      And its findings go to their own inbox and not to a team feed

    # Assumed in ADR-232, decision 17: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: Switching team Langy off hides team insights and pauses project schedules
      Given a project schedule that filed team insights
      When team Langy is switched off for the organisation
      Then no member sees the team insights in the feed or by id
      And each due run of the project schedule is recorded as skipped
      And the schedule is not turned off and no insight is deleted

    # Assumed in ADR-232, decision 17: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: Switching team Langy back on shows team insights again
      Given team Langy was switched off after a project schedule filed team insights
      When team Langy is switched on again
      Then the team insights show in the team feed again
      And the project schedule runs at its next due time

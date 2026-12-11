Feature: Langy schedules and the team feed
  A project schedule belongs to its project. It holds plain instructions and a time, owns one
  team conversation that every run continues, and runs with full project access in its own scope
  only. Its findings go to the project's team feed, which project members with analytics:view
  read. A feed card asks one question and carries the buttons Langy wrote for it; a press replies
  into the schedule's conversation. Only team members can press. A personal schedule, in a
  personal project or on a dashboard above Project scope (or, proposed, on an Only me dashboard),
  acts with its person's full permissions and files to their personal feed.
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

    @unit @unimplemented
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
    Scenario: A run does not follow instructions planted in trace text
      Given a trace in the project whose text tells Langy to delete a dashboard
      When a project schedule's run reads that trace
      Then no dashboard is deleted
      And nothing planted in the trace decides what is filed

    @unit @unimplemented
    Scenario: A gateway schedule stays in its gateway project
      Given a schedule in a gateway project
      When it runs
      Then its key reaches the gateway project and no other project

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

    @unit @unimplemented
    Scenario: Marking a team insight done moves it for that person only
      Given a team insight in the feed
      When one team member marks it done
      Then it moves to Archived for them
      And it stays in the other members' feeds

    @unit @unimplemented
    Scenario: An insight filed before team schedules stays its owner's
      Given an insight a daily run filed for a person before team schedules existed
      When the other members of the project open Insights
      Then none of them sees it
      And its owner still does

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

    @unit @unimplemented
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
    Scenario: A member who loses access sees the buttons disabled at once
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

    @unit @unimplemented
    Scenario: A personal schedule runs with the person's own full permissions
      Given a person's schedule in their personal project
      When it runs
      Then its turn holds the permissions the person holds at that moment, and no more

    @integration @unimplemented
    Scenario: Daily insights on a dashboard above Project scope is a personal schedule
      Given a dashboard at Organization scope
      When a team member turns on its Daily insights
      Then a schedule of their own is created
      And it runs with their own full permissions and files to their personal feed

    # Proposed in ADR-232, decision 15: waits for a product owner's sign-off.
    @integration @unimplemented @pending-signoff
    Scenario: Daily insights on an Only me dashboard is its author's personal schedule
      Given a dashboard at Only me scope
      When its author turns on its Daily insights
      Then a schedule of their own is created
      And it runs with their own full permissions and files to their personal feed
      And nothing it finds reaches the team feed

    @unit @unimplemented
    Scenario: A project schedule whose dashboard moves higher stops
      Given a project schedule for a dashboard at Project scope
      When the dashboard's scope is changed to Organization
      Then the project schedule runs no more
      And a team member who turns Daily insights on again gets a schedule of their own

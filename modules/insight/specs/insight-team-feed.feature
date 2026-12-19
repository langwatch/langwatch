Feature: Insights team feed
  A team insight is marked by its audience, "team", and belongs to the project: every member who
  may read insights reads it in the Team feed, and nobody reads it in a personal feed. A personal
  insight, and every insight filed before the team feed, stays its owner's. Seen, kept, done and
  postponed stay per member, and a press or a comment is recorded per member as acted, so the
  team's reactions can be read per member. A team insight may carry the source of the turn that
  filed it, stamped by the server, and filing again with the same source renews it. Langy's side
  (posting as a member, the team-actor turn, the turn's source) is a stub until it lands; tests
  drive the channel's memory twin.

  # Decisions: modules/insight/adrs/006-team-feed.md, decisions 11 to 15
  # Plan: issue langwatch/tasks#1450

  Background:
    Given the release_insights flag and team Langy are on for the project
    And a project with two team members, A and B, and a member C who is not on the team
    And all three hold analytics:view on the project

  Rule: A team insight is the project's, and a personal one stays its owner's

    @integration @unimplemented
    Scenario: A team insight shows in every member's Team feed and in no personal feed
      Given member A's team Langy turn filed a team insight
      When members A, B and C read their feeds
      Then each of them reads the insight in the Team feed
      And none of them reads it in their personal feed, A included

    @integration @unimplemented
    Scenario: A personal insight still shows only to its owner
      Given member A saved a personal insight from a chat
      When members A and B read their feeds
      Then member A reads it in their personal feed
      And member B reads it in neither feed
      And member B asking for it by id is answered as an unknown insight

    @unit @unimplemented
    Scenario: An insight filed before the team feed stays personal
      Given an lw.insight.filed event stored before the audience field, owned by member A
      When it is folded into the projection
      Then its audience is "person"
      And only member A reads it

    @unit
    Scenario: A filed event stored before the team feed reads as a personal filing
      Given an lw.insight.filed event stored with no audience and no turn source, owned by member A
      When its data is read
      Then its audience is "person", member A still owns it, and it has no turn source

    @unit @unimplemented
    Scenario: A null owner on a person row still means its filer's
      Given a person row with no owner, filed by member A
      When member B reads their feeds
      Then member B does not read it, in either feed

  Rule: Each member's state on a team insight is their own

    @integration @unimplemented
    Scenario: Seen, kept, done and postponed on a team insight are per member
      Given a team insight in the project
      When member A marks it seen, then keeps it
      And member B postpones it, then marks it done
      Then member A reads it seen and kept, not done
      And member B reads it done
      And member C reads it unseen in the Team feed

  Rule: A team Langy turn files a team insight; a person's filing stays personal

    @unit @unimplemented
    Scenario: A team Langy turn files a team insight
      Given a team Langy turn in the project that no schedule started
      When it files an insight
      Then the insight's audience is "team"
      And it names no owner

    @unit @unimplemented
    Scenario: A person's filing stays personal
      Given member A with analytics:view on the project
      When they file an insight through the filing route
      Then the insight's audience is "person" and member A owns it
      And it does not show in the Team feed

    @unit @unimplemented
    Scenario: An audience in the tool's arguments is not used
      Given a private Langy turn of member A
      When it files an insight whose arguments ask for audience "team"
      Then the insight is filed as member A's personal insight

  Rule: Pressing or commenting is recorded as acted

    @integration @unimplemented
    Scenario: Pressing an action on a team card records acted for that member
      Given a team insight with the action "Fix it"
      When member A presses "Fix it"
      Then lw.insight.acted is recorded for member A with that action's id and kind "action"
      And the action's prompt is posted as member A into the schedule's team conversation
      And no acted is recorded for member B

    @integration @unimplemented
    Scenario: Sending a comment on a team card records acted for that member
      Given a team insight
      When member B sends the comment "Looking into it"
      Then lw.insight.acted is recorded for member B with no action id and kind "comment"
      And the comment is posted as member B into the schedule's team conversation

    @unit
    Scenario: An acted event names the action for a press and none for a comment
      When an lw.insight.acted event is read
      Then a press reads with its action's id and kind "action"
      And a comment reads with no action id and kind "comment"
      And a press with no action id, or a comment with one, is refused

    @integration @unimplemented
    Scenario: A member who is not on the team cannot press or comment
      Given a team insight with the action "Fix it"
      When member C asks to press "Fix it"
      Then the press is refused
      And no acted is recorded and nothing is posted

  Rule: A team insight carries the source of the turn that filed it

    @unit @unimplemented
    Scenario: Filing from a turn with a source stores that source
      Given a team Langy turn whose tool context holds the source evaluation_investigation with ref monitorId "m1" and idempotencyKey "k1"
      When it files an insight
      Then the insight's source is that kind and ref, exactly

    @unit
    Scenario: A turn source keeps its kind and ref through a filed event
      Given a team filing with the source evaluation_investigation, monitorId "m1", idempotencyKey "k1"
      When its lw.insight.filed event is stored and read back
      Then its audience is "team" and its source is that kind and ref, exactly

    @unit
    Scenario: A turn source of an unknown kind is refused
      Given a turn source whose kind is not evaluation_investigation
      When it is read, alone or on an lw.insight.filed event
      Then it is refused

    @unit @unimplemented
    Scenario: Filing again with the same source renews the insight
      Given a team insight filed with the source evaluation_investigation, monitorId "m1", idempotencyKey "k1"
      When a later team turn with the same source files a finding
      Then lw.insight.renewed is recorded for the existing insight
      And no new insight is filed

    @unit @unimplemented
    Scenario: The same monitor with a different idempotency key files a new insight
      Given a team insight filed with the source evaluation_investigation, monitorId "m1", idempotencyKey "k1"
      When a team turn with monitorId "m1" and idempotencyKey "k2" files a finding
      Then a new insight is filed with that source
      And the first insight is unchanged

    @unit @unimplemented
    Scenario: A source in the tool's arguments is not used
      Given a team Langy turn whose tool context holds no source
      When it files an insight whose arguments name a source
      Then the insight is filed with no source

    @unit @unimplemented
    Scenario: A filing from a turn with no source has none
      Given a team Langy turn whose tool context holds no source
      When it files an insight
      Then the insight is filed with no source

    @unit @unimplemented
    Scenario: While the turn's source is a stub a filing has no source and still files
      Given the interface insight reads a turn's source through is the stub
      When a team Langy turn files an insight
      Then the insight is filed
      And it has no source

    @integration @unimplemented
    Scenario: findBySource returns the insight for its source
      Given a team insight filed with the source evaluation_investigation, monitorId "m1", idempotencyKey "k1"
      When InsightApi.findBySource is asked for that project and that source
      Then it returns that insight

    @integration @unimplemented
    Scenario: findBySource returns nothing for an unknown source or another project
      Given a team insight filed with the source evaluation_investigation, monitorId "m1", idempotencyKey "k1"
      When InsightApi.findBySource is asked for idempotencyKey "k9" in the same project
      And it is asked for the same source in another project
      Then both return nothing

  Rule: The team's reactions are read per member

    @integration @unimplemented
    Scenario: getReactions returns each member's opened, reacted and acted
      Given two team insights in the project
      And member A opened the first and kept it
      And member B pressed an action on the first and postponed the second
      When InsightApi.getReactions is asked for both insights
      Then for the first it returns member A opened and kept, with when
      And member B acted with kind "action" and that action's id
      And for the second it returns member B postponed, with when
      And member C appears on neither

    @integration @unimplemented
    Scenario: getReactions over tRPC answers as the in-process read
      Given a team insight that member A opened
      When member B calls insights.getReactions with the project and that insight's id
      Then it returns what InsightApi.getReactions returns for it

    @integration @unimplemented
    Scenario: getReactions filtered by source returns only that source's insights
      Given a team insight filed with monitorId "m1" and one filed with monitorId "m2"
      And members reacted to both
      When InsightApi.getReactions is asked for both with the source of the first
      Then it returns the reactions of the first insight only

    @integration @unimplemented
    Scenario: getReactions over REST accepts a project key with no person
      Given a team insight that member A opened
      And a project API key with analytics:view that stands for no person
      When the key calls GET /api/insights/:insightId/reactions for it
      Then the answer is 200 with member A opened

    @integration @unimplemented
    Scenario: getReactions over REST refuses a key without analytics:view
      Given a project API key without analytics:view
      When the key calls GET /api/insights/:insightId/reactions
      Then the request is refused with 403 before the handler runs

    @integration @unimplemented
    Scenario: getReactions for an insight of another project answers as not found
      Given a team insight in another project
      When a project key with analytics:view calls GET /api/insights/:insightId/reactions for it
      Then the answer is 404
      And InsightApi.getReactions asked for it in this project returns nothing

    @integration @unimplemented
    Scenario: getReactions does not tell a person's own insight to the team
      Given member A's personal insight that member A opened
      When a project key with no person calls GET /api/insights/:insightId/reactions for it
      Then the answer is 404

    @integration @unimplemented
    Scenario: The MCP tool platform_get_insight_reactions returns the same as the REST read
      Given a team insight that members A and B reacted to
      When platform_get_insight_reactions is called for it with a project key
      Then it returns the same reactions as GET /api/insights/:insightId/reactions

  Rule: A team card shows who may act, and what is not built yet

    @integration @unimplemented
    Scenario: A member who is not on the team sees the buttons disabled with Read-only access
      Given a team insight with the action "Fix it"
      When member C opens the Team feed
      Then the card's buttons and Comment are disabled
      And hovering one shows "Read-only access"

    @integration @unimplemented
    Scenario: Team-card buttons are disabled while the team turn is unavailable
      Given the team-actor turn has not landed in Langy
      When member A opens the Team feed
      Then a team card's buttons and Comment are disabled
      And pressing one records nothing and posts nothing

    @integration @unimplemented
    Scenario: Ask Langy on a team card opens a private draft in the clicker's own panel
      Given a team insight
      When member A clicks Ask Langy to investigate on its card
      Then member A's own Langy panel opens with a private draft about the insight
      And nothing is posted to the schedule's team conversation
      And no acted is recorded

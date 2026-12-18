Feature: A member posts into a conversation from outside the panel
  Another module may post a message into a Langy conversation as the person who acted, for
  example an Insights card's Fix it button posting into its schedule's team conversation. The
  post is the person's own message: it starts a turn under their name, on the key their
  conversation's turns run on. Who may post is asked live, as for a send from the panel
  (ADR-232 decisions 6 and 9). While Langy is busy the post waits on the server, not in a
  browser, and the conversation starts the queued posts one at a time, oldest first, each as
  its own author (ADR-232 decision 9). The browser's own queue is
  `langy-queue-while-busy.feature`.

  Rule: A member's post starts a turn as that member

    @unit
    Scenario: A team member's post starts a turn under their name
      Given a team conversation in a project where team Langy is on
      And a current team member who did not start it
      When the member posts a message into it
      Then a turn is started with the member as its author
      And the post answers started with the turn's id

    @unit
    Scenario: The owner's post into their private conversation starts a turn
      Given a private conversation
      When its owner posts a message into it
      Then a turn is started with the owner as its author
      And the post answers started with the turn's id

  Rule: A post is refused as a conversation that does not exist unless the poster may write

    @unit
    Scenario: A post from someone who is not a team member is refused
      Given a team conversation
      When someone the membership check leaves off the team posts into it
      Then the post is refused with langy_conversation_not_found
      And no turn is started or queued

    @unit
    Scenario: A post into a team conversation while team Langy is off is refused
      Given a team conversation in a project where team Langy is off
      When a former team member posts into it
      Then the post is refused with langy_conversation_not_found

    @unit
    Scenario: A post whose membership check fails is refused
      Given a team conversation
      When a member posts into it and the membership check fails
      Then the post is refused with langy_conversation_not_found

    @unit
    Scenario: A post into another person's private conversation is refused
      Given a private conversation of another person
      When someone posts into it
      Then the post is refused with langy_conversation_not_found

  Rule: A post into a conversation that is gone is refused as gone

    @unit
    Scenario: A post into an archived conversation is refused as gone
      Given an archived conversation
      When its owner posts into it
      Then the post is refused with langy_conversation_gone
      And no new conversation is started

    @unit
    Scenario: A post into a conversation that never existed is refused as gone
      Given a conversation id no conversation has
      When someone posts into it
      Then the post is refused with langy_conversation_gone
      And no new conversation is started

  Rule: The same key replays, other text under the same key is refused

    @unit
    Scenario: The same key and text replays the same turn
      Given a post that started a turn
      When the same person posts the same text with the same key
      Then the same turn id is answered
      And no second turn is started

    @unit
    Scenario: The same key with other text is refused
      Given a post that started a turn
      When the same person posts other text with the same key
      Then the post is refused with langy_idempotency_mismatch

    @unit
    Scenario: A queued post replayed while Langy is still busy stays queued once
      Given a post that was queued while Langy is busy
      When the same person posts the same text with the same key
      Then the post answers queued with the same turn id
      And only one queued message is recorded

  Rule: A post while Langy is busy waits on the server

    @unit
    Scenario: A post while Langy is busy is queued
      Given a team conversation whose turn is running
      And release_langy_member_post_enabled is on for its project
      When a member posts a message into it
      Then the post answers queued with the turn's id
      And a member_message_queued event names the turn and its author
      And no second turn is started

    @unit
    Scenario: Writing a queued post waits for team Langy's release
      Given a private conversation whose turn is running, in a project where team Langy is off
      When its owner posts a message into it
      Then the post is refused with langy_turn_in_progress
      And nothing is queued

    @unit
    Scenario: A post while Langy is busy is refused while the member-post flag is off
      Given a team conversation whose turn is running
      And release_langy_member_post_enabled is off for its project
      When a member posts a message into it
      Then the post is refused with langy_turn_in_progress
      And nothing is queued

    @unit
    Scenario: A post while older posts wait is queued behind them
      Given a conversation with a queued post and no turn running yet
      When another member posts a message into it
      Then the post answers queued
      And the older post still starts first

    @unit
    Scenario: Queued posts start one at a time, oldest first, each as its own author
      Given a running turn and two posts queued behind it by two members
      When the running turn ends
      Then the older post starts, as its author
      And the newer post starts only once that turn ends, as its author

    @unit
    Scenario: A queued post starts when the running turn fails or is stopped
      Given a running turn and a post queued behind it
      When the running turn fails, or is stopped
      Then the queued post starts

    @unit
    Scenario: A post queued after the turn ended starts at once
      Given a conversation whose turn ended just before a post was queued
      When the queued post lands
      Then it starts at once

    @unit
    Scenario: A queued post whose author has left is dropped and the next one starts
      Given two queued posts, the older one by a member who has since left the team
      When the running turn ends
      Then the older post is recorded as dropped and no turn is started for it
      And the newer post starts, as its author

    @unit
    Scenario: Archiving a conversation clears its queue
      Given a running turn and a post queued behind it
      When the conversation is archived
      Then nothing is left in the queue
      And the queued post never starts

  Rule: A queued turn is a turn with its own status

    @unit
    Scenario: A queued post folds to a queued turn, and a dropped one to dropped
      Given a member_message_queued event
      When the turn is folded
      Then its status is queued and it holds the posted question
      And a queued_message_dropped event folds it to dropped
      And a later start folds it to running

    @unit
    Scenario: A reader accepts the queued and dropped statuses
      Given the turn statuses a reader validates against
      When they are read
      Then queued and dropped are among them

    @integration
    Scenario: A queued post shows as Queued under its author in the thread
      Given a team conversation with a post queued on the server by a team member
      When the conversation is open in the panel
      Then the post shows at the end of the thread marked Queued
      And it names the member who posted it

  Rule: A schedule's team conversation takes turns from its members

    # Proposed in ADR-232, decision 19: waits for the product owner's sign-off.
    @unit @pending-signoff
    Scenario: A member's turn in a team run conversation runs as a team turn
      Given a team conversation marked as a run
      When a team member sends a turn in it
      Then the turn runs on the scope's team key
      And it is not held to the unattended ceiling

    @unit
    Scenario: A turn in a private run conversation stays read-only
      Given a private conversation marked as a run
      When its owner sends a turn in it
      Then the turn keeps the unattended ceiling

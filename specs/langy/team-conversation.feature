Feature: Team and private Langy conversations
  A project has one Langy that the team shares. A team conversation belongs to the project:
  every team member reads it and sees Langy's replies live, and writes in it. For now only the
  member who started a team conversation writes in it (ADR-232 d9, Assumed interim;
  langwatch/tasks#1420). A private conversation is one person's, as Langy chats are today. A team member is anyone who holds every permission
  the project's team key holds, asked again on every read and write. Default cases give a team
  chat at the natural scope; every edge case falls back to a private chat.
  Decisions: dev/docs/adr/232-team-langy.md and dev/docs/adr/233-one-saved-langy-session-per-scope.md.

  Background:
    Given team Langy is released for the organisation
    And an LLM Ops project with two team members and one member who is not on the team

  Rule: A conversation records its scope and whether it is team or private

    @unit
    Scenario: A new conversation records the kind of project it belongs to
      When a conversation is started in an LLM Ops project, a governance project or a personal project
      Then each records its project's kind as its scope

    @unit
    Scenario: A team member's new team conversation is recorded as team
      When a team member starts a new team conversation
      Then it is recorded as a team conversation of the LLM Ops project

    @unit
    Scenario: A person who is not on the team asking for a team conversation gets a private one
      When the member who is not on the team asks to start a team conversation
      Then it is recorded as a private conversation

    @unit
    Scenario: A personal project's conversation is private even when team is asked for
      Given a person in their personal project
      When they ask to start a team conversation
      Then it is recorded as a private conversation of their personal project

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @unit
    Scenario: While team Langy is off, a new conversation is private and records nothing new
      Given team Langy is not released for the organisation
      When a team member asks to start a team conversation
      Then the conversation starts exactly as it did before team Langy
      And it reads as private

    @unit
    Scenario: A conversation started before team Langy is private
      Given a conversation whose start recorded no scope and no visibility
      When its history is read
      Then it is private
      And its scope is decided by its project

  Rule: Langy opens on a team conversation

    @integration
    Scenario: Opening Langy in a project shows the latest team conversation
      Given the project has team conversations
      When a team member opens Langy from a page of the project
      Then the panel shows the project's most recent team conversation
      And its header says Team and shows the faces of the team members

    @integration
    Scenario: Langy opens on the latest team conversation even when it is not among the recent chats shown
      Given the project's most recent team conversation is older than every chat the recent list has loaded
      When a team member opens Langy in the project
      Then the panel shows that team conversation

    @integration
    Scenario: A restored team conversation the recent list does not hold keeps its Team marker
      Given a team member had a team conversation open that the recent list has not loaded
      When they reload the page
      Then the panel shows that conversation with the Team marker

    @integration
    Scenario: The Team marker lists the project's team members
      Given a team member has a team conversation open
      When they choose the Team marker
      Then they see every team member of the project

    @integration
    Scenario: A project with no team conversation yet opens on a new one
      Given the project has no team conversation
      When a team member opens Langy
      Then the panel opens an empty team conversation, marked Team

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1416)
    @unit @integration @pending-signoff
    Scenario: A new browser session opens on the latest team conversation
      Given a team member last had a private conversation open in the project
      When they open Langy in the project in a new browser session
      Then the panel shows the project's most recent team conversation

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1422)
    @unit @integration @pending-signoff
    Scenario: A reload in the same browser session keeps the chosen conversation
      Given a team member picked a conversation in this browser session
      When they reload the page later the same day
      Then the panel keeps that conversation open

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1416)
    @unit @pending-signoff
    Scenario: Coming back the next day in the same tab opens on the latest team conversation
      Given a team member picked a private conversation in this browser session yesterday
      When they open Langy in the project today, in the same tab
      Then the panel shows the project's most recent team conversation

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1416)
    @unit @pending-signoff
    Scenario: Signing out lets Langy choose the opening conversation again
      Given a team member picked a conversation in this browser session
      When they sign out and sign back in on the same tab
      Then the panel shows the project's most recent team conversation

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1416)
    @unit @pending-signoff
    Scenario: A reload right after moving project still lets Langy choose there
      Given a team member picked a conversation in project "A" today
      And they moved to project "B" before Langy chose a conversation there
      When they reload the page
      Then Langy still opens on the latest team conversation of project "B"

    @integration
    Scenario: A failed team access read leaves the opening to the next try
      Given Langy could not learn whether team is on offer in the project
      And the panel shows a plain new chat with no Team marker
      When a later try learns that it is
      Then the panel shows the project's most recent team conversation
      But a chat the team member already started or picked stays open

    @integration
    Scenario: A first message sent after a failed team access read starts a plain private chat
      Given Langy could not learn whether team is on offer in the project
      When a person sends the first message of a new chat
      Then it is sent at once in a plain new chat with no Team marker
      And a later answer that team is on offer does not swap that chat away

    # ADR-232 d9, Assumed interim (langwatch/tasks#1420)
    @unit @pending-signoff
    Scenario: A team member who did not start a team conversation cannot post in it yet
      Given a team conversation a teammate started
      When a team member who did not start it sends a message in it
      Then the message is refused as not owned
      And no turn starts

    # Only its starter posts until phase 4 (ADR-232 d9, Assumed interim).
    # Tracked as langwatch/tasks#1420.
    @integration @pending-signoff
    Scenario: A team member reads a team conversation someone else started but cannot post in it yet
      Given a team member's project has a team conversation a teammate started
      When Langy opens on it
      Then its messages show
      And a notice says only the person who started the chat can post in it for now, with no composer
      When they choose "New team conversation"
      Then a new team conversation opens with a composer

    @integration
    Scenario: Without team on offer, Langy opens a plain new chat at once
      Given team conversations are not on offer in the project
      When a person opens Langy
      Then it opens a new chat with no Team marker, without waiting for the conversation list

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @integration
    Scenario: With team Langy off, a restored conversation opens without waiting for a team check
      Given team Langy is not released for the organisation
      And a reload restores a conversation the list does not hold yet
      When the panel opens
      Then the composer is there at once
      And no team check is made for that conversation

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1422)
    @integration @pending-signoff
    Scenario: Before the server answers, Langy draws no Team chrome and opens nothing
      Given the server has not answered whether team is on offer
      When a person opens Langy
      Then the panel draws no Team marker
      And no conversation is opened yet

    @integration
    Scenario: Words typed before Langy picks the opening conversation stay in the new chat
      Given a team member starts typing before Langy knows whether team is on offer
      When Langy learns the project has a team conversation
      Then the panel stays on the new chat with their words in it

    @integration
    Scenario: A message sent before Langy knows whether team is on offer waits for the answer
      Given a team member has a new chat open
      When they send a message before Langy knows whether team is on offer
      Then the message waits in the queue
      And Langy does not swap the new chat for the latest team conversation
      And it starts the new conversation once the answer arrives

    @integration
    Scenario: A question asked from a page before Langy knows whether team is on offer waits for the answer
      When a team member asks Langy a question from a page before Langy knows whether team is on offer
      Then the question waits
      And it starts the new conversation once the answer arrives

    # ADR-232 decision 10: private until the product owner rules on tasks#1419 (decided 14 Dec 2026).
    @integration
    Scenario: A question asked from a page starts a private conversation, even where team is on offer
      Given team is on offer in the project
      When a team member asks Langy a question from a page
      Then it starts a private conversation
      And the person can still start a team conversation from New chat

    # ADR-232 decision 10: private until the product owner rules on tasks#1419 (decided 14 Dec 2026).
    @integration
    Scenario: A question asked from the command bar starts a private conversation, even where team is on offer
      Given team is on offer in the project
      When a team member asks Langy a question from the command bar
      Then it starts a private conversation
      And the person can still start a team conversation from New chat

    # ADR-232 decision 10: private until the product owner rules on tasks#1419 (decided 14 Dec 2026).
    @integration
    Scenario: A question asked from the command bar while a team chat is open starts a private chat
      Given a team member has a team chat open
      When they ask Langy a question from the command bar
      Then a new chat opens for the question, marked private
      And the conversation is started as private

    # ADR-232 decision 10: private until the product owner rules on tasks#1419 (decided 14 Dec 2026).
    @integration
    Scenario: A conversation started from a page or a board is private, even where team is on offer
      Given team is on offer in the project
      When a team member sends a draft a page wrote for them, or starts a chat about a board
      Then it starts a private conversation, with no Team marker
      And the person can still start a team conversation from New chat

    # ADR-232 decision 10: page content only ever goes into a private chat the page started.
    @integration
    Scenario: A page draft arriving while the first message sends starts its own private chat
      Given team is on offer in the project
      And a team member's first message in a new team conversation is still waiting for its id
      When a page writes a draft for them, and they send it once the id has arrived
      Then the draft and its page context go into a new private conversation
      And the team conversation gets nothing from the page

    @integration
    Scenario: A page question asked while the first message sends starts its own private chat
      Given team is on offer in the project
      And a team member's first message in a new team conversation is still waiting for its id
      When a team member asks Langy a question from a page
      Then the question and its page context go into a new private conversation
      And that private conversation is the one open in the panel and the one the page follows

    @integration
    Scenario: A follow-up from that page goes on in the page's own private chat
      Given a page question asked while the first message was sending started its own private chat
      When the person asks a follow-up question from the same page
      Then the follow-up goes on in that private conversation, never in the team conversation

    @integration
    Scenario: A team conversation left by a page's new chat keeps its Team marker
      Given a team member's first message in a new team conversation is still waiting for its id
      When a page writes a draft for them
      Then the page's new private chat shows neither the team message nor a Team marker
      And once the id arrives, opening the team conversation shows the Team marker

    @integration
    Scenario: A retried first message leaves a page draft to its own private chat
      Given a team member's first message in a new team conversation is being sent again by a retry
      When a page writes a draft for them, and they send it once the id has arrived
      Then the draft and its page context go into a new private conversation

    @integration
    Scenario: A Stop pressed during the first send still stops it when a page writes a draft
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have pressed Stop
      When a page writes a draft for them
      Then once the id arrives, that team conversation's turn is stopped
      And the panel stays on the page's new private chat with the draft

    @integration
    Scenario: A Stop pressed during the first send still stops it when a page asks a question
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have pressed Stop
      When a page asks a question before the id arrives
      Then once the id arrives, that team conversation's turn is stopped, and only once

    @integration
    Scenario: Stop stays available for the waiting first send after a page writes a draft
      Given a team member's first message in a new team conversation is still waiting for its id
      When a page writes a draft for them
      Then the page's new private chat still offers Stop
      When they press Stop
      Then once the id arrives, that team conversation's turn is stopped, and Stop goes
      And the panel stays on the page's new private chat with the draft

    @integration
    Scenario: A Stop pressed on the page's chat survives a page question
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      When a page asks a question before the id arrives
      Then once the id arrives, that team conversation's turn is stopped, and only once

    @integration
    Scenario: A Stop pressed on the page's chat survives opening another chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      When they open another conversation whose answer is still running, before the id arrives
      Then once the id arrives, that team conversation's turn is stopped, and only once
      And the open conversation's answer keeps running, with its Stop still offered

    @integration
    Scenario: A Stop pressed on the page's chat survives starting a new chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      When they start a new private chat before the id arrives
      Then once the id arrives, that team conversation's turn is stopped, and only once
      And the panel stays on the new chat

    @integration
    Scenario: A first send a page left stays left when they send in another chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      When they open another conversation and send a message there before the id arrives
      Then once the id arrives, the panel stays on that conversation, its answer running with its Stop
      And the team conversation is noted as theirs, not opened

    @integration
    Scenario: Opening another chat keeps the composer's words, which go only when they send
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      When they open another of their conversations
      Then the draft stays in the composer, as it always has, and nothing of the page is sent
      When they press Send
      Then the draft goes once, into the conversation they opened

    @integration
    Scenario: Words sent in another chat come back when that send fails after the first send's id arrived
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, still waiting for its id
      When the first message's id arrives, and then the message in that conversation fails to send
      Then its words come back in that conversation's composer

    @integration
    Scenario: A message sent in another chat is not taken for the first send when a page then asks
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, still waiting for its id
      When a page asks a question before either id arrives
      Then once that conversation's id arrives, the first message still waits for its own
      And the panel stays on the page's new private chat
      And once the first message's id arrives, the team conversation is noted as theirs, not opened

    @integration
    Scenario: A conversation they moved away from is not opened when its reply starts
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, still waiting for its id
      When a page asks a question, and that conversation's id then arrives
      Then that conversation is not opened, and its reply goes on there, still listed in Recent chats
      And the panel stays on the page's new private chat, where the question is asked

    @integration
    Scenario: A first send left behind is not opened when a page's question went out first
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, and a page then asked
      And the page's question has gone out in its own private chat
      When the first message's id arrives
      Then the team conversation is noted as theirs, not opened
      And the panel stays on the page's private chat, its question's answer running
      And nothing from the page goes to the team conversation

    @integration
    Scenario: A Stop pressed while the page's question sends stops that question, its id first
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, and a page then asked
      And the page's question is sending in its own private chat, still waiting for its id
      When they press Stop, and the question's id arrives before the first message's
      Then the question's turn is stopped, and only that turn
      And the team conversation's turn runs on, noted as theirs

    @integration
    Scenario: A Stop pressed while the page's question sends stops that question, the first message's id first
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, and a page then asked
      And the page's question is sending in its own private chat, still waiting for its id
      When they press Stop, and the first message's id arrives before the question's
      Then the question's turn is stopped once its id arrives, and only that turn
      And the team conversation's turn runs on, noted as theirs

    @integration
    Scenario: A first message failing while the page's question sends leaves that question sending
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have opened another conversation and sent a message there, and a page then asked
      And the page's question is sending in its own private chat, still waiting for its id
      When the first message fails to send
      Then the page's chat still shows its question sending, with its Stop
      And once the question's id arrives, its answer runs in the page's private chat

    @integration
    Scenario: A second new chat's first message is not taken for the first one when a page asks
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new private chat and sent its first message, still waiting for its id
      When a page asks a question, and the team message's id then arrives before the private one's
      Then the private conversation is noted as theirs and private, not opened
      And the team conversation is not noted as private
      And the panel stays on the page's new private chat, where the question is asked

    @integration
    Scenario: A second new chat's first message is not handed back when the first one fails after a page asks
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new private chat and sent its first message, still waiting for its id
      When a page asks a question, and the team message then fails to send
      Then no failure shows, and none of the private chat's words is handed back
      When the private message's id then arrives
      Then the private conversation is noted as theirs and private, not opened
      And the panel stays on the page's new private chat, where the question is asked

    @integration
    Scenario: A second new chat's first message landing first leaves the first one's late ids unopened
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new private chat and sent its first message, still waiting for its id
      When a page asks a question, and the private message's id then arrives before the team one's
      Then the private conversation is noted as theirs and private, not opened
      And the team conversation is noted as theirs and team, never opened over the page's chat
      And the page's question is asked only in the page's new private chat, never in the team conversation

    @integration
    Scenario: A second new chat's failed first message never joins the first one's queue
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new private chat, sent its first message and queued words behind it
      When a page asks a question, the private message fails to send, and the team message's id then arrives
      Then the private chat's message and its queued words show once as not sent
      And none of them waits in the team conversation's queue or is sent anywhere
      And the page's question is asked only in the page's new private chat, never in the team conversation

    @integration
    Scenario: A failed Stop for the left first send leaves the open chat's Stop alone
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      And they opened another conversation whose answer is running and pressed Stop there
      When the id arrives and the Stop for that team conversation's turn fails
      Then the open conversation stays Stopping
      And their next Stop press sends the team conversation's Stop again

    @integration
    Scenario: A failed Stop for the left first send is not sent again once that turn has ended
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      And the Stop for that team conversation's turn failed once the id arrived
      When that turn has ended and they open the team conversation
      And they press Stop on another conversation's running answer
      Then only that conversation's turn is stopped, and the team conversation's Stop is not sent again

    @integration
    Scenario: A failed Stop for the left first send is kept while that turn still runs
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      And the Stop for that team conversation's turn failed once the id arrived
      When they open the team conversation while that turn is still running
      And they press Stop on another conversation's running answer
      Then the team conversation's Stop is sent again, along with that conversation's

    @integration
    Scenario: A failed Stop for the left first send is kept while the record has not named that turn
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      And the Stop for that team conversation's turn failed once the id arrived
      When they open the team conversation and its record says a turn runs without naming it yet
      And they press Stop on another conversation's running answer
      Then the team conversation's Stop is sent again, along with that conversation's

    @integration
    Scenario: A failed Stop for the left first send is kept while the team conversation's record is still loading
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      And the Stop for that team conversation's turn failed once the id arrived
      And they have opened another conversation where nothing is running
      When they open the team conversation, its turn still running, while its record is still loading
      And they press Stop on another conversation's running answer
      Then the team conversation's Stop is sent again, along with that conversation's

    @unit
    Scenario: A new conversation reads in flight from its first event until its turn ends
      Given a team member has sent the first message of a new conversation
      When its record is read after it started, after the message, and after the turn was accepted
      Then every one of those reads says a turn is in flight
      And a read after the answer says none is

    @integration
    Scenario: A failed Stop for the left first send is dropped once another turn runs there
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they pressed Stop on the page's chat
      And the Stop for that team conversation's turn failed once the id arrived
      When they open the team conversation while a later turn runs in it
      And they press Stop on another conversation's running answer
      Then only that conversation's turn is stopped, and the team conversation's Stop is not sent again

    @integration
    Scenario: A message queued behind the first send stays with it when a page writes a draft
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have queued a message behind it
      When a page writes a draft for them and the id arrives
      Then the queued message waits in that team conversation for Send now
      And Send now sends it on in the team conversation

    @integration
    Scenario: A message queued behind the first send stays with it when a page asks
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have queued a message behind it
      When a page asks a question and the id arrives
      Then the question goes into a new private conversation without the queued message
      And the queued message waits in the team conversation for Send now

    @integration
    Scenario: A page's new chat keeps its own queue apart from the first send's
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have queued a message behind it
      When a page writes a draft for them, they send it, and the id arrives
      Then the draft goes alone into a new private conversation
      And the queued message waits in the team conversation for Send now

    @integration
    Scenario: A message queued behind a failed first send shows as not sent in the page's chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have queued a message behind it, and a page has written a draft for them
      When that first message fails to send
      Then the first message and the queued message show once in the page's chat, marked as not sent, with a way to copy them
      And neither waits in the page's chat's queue, and there is no Send now
      And nothing is sent by itself

    @integration
    Scenario: A failed first send a page left keeps its words and its failure off the page's chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they have sent it
      When that first message fails to send
      Then the page's chat shows no failure card for it
      And its words are not put in the page's chat's composer
      And they show once there, marked as not sent, with a way to copy them and no Send now
      And they never wait in the page's chat's queue, or are sent there

    @integration
    Scenario: A failed first send a page left leaves another open chat's running answer alone
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they have sent it
      And they have opened another conversation whose answer is still running
      When that first message fails to send
      Then that conversation's answer still shows as running, with its Stop
      And the page's words and the first message show there once, marked as not sent, with a way to copy them
      And they are not sent there, and cannot be edited into its composer
      And neither the first message's words nor the page's wait in that conversation's queue
      And none of them shows or waits in a new chat they start next

    @integration
    Scenario: Words sent in a page's chat before it sent anything show as not sent in the chat opened next
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they have sent it, so it waits behind that message
      When they open another conversation
      Then the page's words show there once, marked as not sent, with a way to copy them
      And they are not sent there, and wait in no conversation's queue

    @integration
    Scenario: Words sent in a page's chat and then stopped show as not sent in the chat opened next
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they have sent it, so it waits behind that message
      And they pressed Stop, which shows no notice while that message still waits
      When they leave the page's chat from Recent chats, by New chat or by a link
      Then the page's words show once in the chat they are in, marked as not sent, with a way to copy them
      And they are never sent, even once the first message's id arrives

    @integration
    Scenario: A Stop pressed before a page's draft never drops the words sent in the page's chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And they pressed Stop, and a page then wrote a draft that they sent, so it waits behind that message
      When they open another conversation
      Then the page's words show there once, marked as not sent, with a way to copy them
      And they are never sent

    @integration
    Scenario: Words sent in a page's chat never go to the chat a question or a guided kickoff opens next
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them and they have sent it, so it waits behind that message
      When the command bar asks a question, or a guided kickoff starts a new chat
      And that new chat's answer ends
      Then the page's words were never sent, in that chat or any other
      And they show once in that chat, marked as not sent, with a way to copy them

    @integration
    Scenario: Words left after a failed first message never move into the chat a question or a kickoff opens
      Given a new chat's first message failed, and the words queued behind it show there as not sent
      When the command bar asks a question, or a guided kickoff starts a new chat
      Then those words wait in no queue there, and no Send now offers them there
      And they are never sent

    @integration
    Scenario: A Stop pressed for a second new chat's first message survives a page draft while an older one waits
      Given a team member's first message is still waiting for its id, and a page has written a draft
      And they started a new team conversation, sent its first message, and pressed Stop before its id arrived
      When a page writes another draft
      Then once that second message's id arrives, its turn is stopped, and only once
      And the older first message's turn is not stopped

    @integration
    Scenario: A later send's words in a conversation are not lost when an earlier send's ids land late
      Given they sent a message in a conversation, left it and came back before its ids arrived
      And they sent a second message there, still waiting for its ids
      When the first message's late ids arrive, a page question takes the panel away, and the second send fails
      Then the second message's words wait in that conversation for Send now
      And they are never sent anywhere by themselves

    @integration
    Scenario: Words queued in a conversation that is deleted show once as not sent
      Given a message is queued while Langy works in a conversation
      When they delete that conversation from Recent chats
      Then the message shows once in the new chat, marked as not sent, with a way to copy it
      And it is never sent

    @integration
    Scenario: Words queued in one project show once as not sent after the panel moves to another project
      Given a message is queued while Langy works in a conversation of one project
      When the panel moves to another project of the same organisation
      Then the message shows once there, marked as not sent, with a way to copy it
      And it is never sent, in either project

    @integration
    Scenario: Not-sent words survive a project move to a project with a team chat
      Given a message is queued while Langy works in a conversation of one project
      And another project of the same organisation has a latest team conversation
      When the panel moves to that project
      Then Langy stays on a new chat instead of opening that team conversation
      And the message shows there once, marked as not sent, with a way to copy it

    @integration
    Scenario: Words that turn not sent while the panel is closed show once it opens
      Given a message is queued while Langy works in a conversation
      And they closed the panel
      When the panel moves to another project, and the command bar then asks a question
      Then the message shows once in the chat the question opens, marked as not sent
      And it has a way to copy it, and is never sent

    @integration
    Scenario: A held queue never seen with the panel closed shows after a project move
      Given a message is queued while Langy works in a conversation
      And they closed the panel, and the turn ended holding the queue for Send now
      When the panel moves to another project and they open it again
      Then the message shows once, marked as not sent, with a way to copy it
      And it is never sent

    @integration
    Scenario: A guided kickoff for the open conversation waits for its answer to end
      Given Langy is answering in the conversation that is open
      When a guided kickoff is queued for that same conversation
      Then the answer keeps running and the kickoff is not sent yet
      And once the answer ends, the kickoff is sent in that conversation

    @integration
    Scenario: A first message refused after a person or organisation switch shows nowhere
      Given a new chat's first message is still waiting for its id
      When the panel switches to another person or organisation, and then the server refuses it
      Then its words never show as not sent there
      But after a move to another project of the same organisation, they do show as not sent

    @integration
    Scenario: A follow-up refused after a person or organisation switch shows nowhere
      Given a follow-up sent in a chat already open is still waiting for its ids
      When the panel switches to another person or organisation, and then the server refuses it
      And the panel then moves to another project there
      Then its words never show as not sent there, and nothing of them stays queued

    @integration
    Scenario: Words waiting in a new chat stay there when another chat is opened
      Given a team member's words wait in a new chat's queue behind its first message
      When they open a team conversation whose answer is still running
      And that answer ends
      Then the words wait with the new chat they were written in, not in the team conversation
      And nothing is sent into the team conversation

    @integration
    Scenario: Words waiting in a new chat go with its first message when a guided kickoff opens another chat
      Given a team member's words wait in a new chat's queue behind its first message
      When a guided kickoff opens another conversation, and the first message's id then arrives
      Then the words wait, held, in the team conversation for Send now
      And none of them is sent

    @integration
    Scenario: Words waiting in a new chat go with its first message when they open an older chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have typed more words, which wait under it
      When they open an older private conversation of theirs from Recent chats
      And the first message's id then arrives
      Then the panel stays on the older conversation, its header and messages both that chat's
      And the team conversation is noted as theirs, not opened
      When they open the team conversation
      Then it shows their first message, and the words wait, held, for Send now

    @unit @integration
    Scenario: A new chat's queued words never go into the next new chat
      Given a team member's words wait in a private new chat's queue behind its first message
      When they start a new team chat from the New chat menu
      Then none of those words is sent in the team chat, or waits in its queue
      And the words wait with the private chat they were written in

    @unit @integration
    Scenario: A new chat's queued words never go into a conversation picked from Recent chats
      Given a team member's words wait in a private new chat's queue behind its first message
      When they open a team conversation, then start a new team chat and send there
      Then only the words typed in the team chat are sent
      And the private chat's words wait with that chat

    @integration
    Scenario: A failed first send's words show as not sent once a new chat replaced the page's
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has started its own private chat
      When they start a new team chat, and the first message then fails to send
      Then its words show once in the new team chat, marked as not sent, with a way to copy them
      And none of them waits in the new team chat's queue, or is sent there

    @integration
    Scenario: A failed first send left by New chat keeps its words out of a page's private chat
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have queued a message behind it
      When they start a new chat, a page then writes a draft for them, and the first message fails
      Then neither the first message nor the queued message waits in the page's private chat
      And both show once there, marked as not sent, with a way to copy them
      And neither is sent when they send the page's draft

    @integration
    Scenario: A failed first send's words show once as not sent in the chat the person opened
      Given a team member's words wait in a new chat's queue behind its first message
      When they open another conversation, and the first message then fails to send
      Then the first message and the queued words show there once, marked as not sent
      And there is a way to copy them, and no Send now
      And none of them is sent, and none shows in a new chat they start next

    @integration
    Scenario: A private chat's words shown as not sent in a team chat stay out of that team chat
      Given a team member's words wait in a new private chat's queue behind its first message
      When they open a team conversation, and the first message then fails to send
      Then the first message and the queued words show there once, marked as not sent, in their own tab alone
      And none of them is sent, stored on the device, or kept with the team conversation
      When they send a new message in the team conversation
      Then it carries only the words they just typed

    @integration
    Scenario: Words shown as not sent stay in the writer's own tab
      Given a team member's first message failed to send after they left its chat
      And its words show in their panel, marked as not sent
      Then the words are kept only in that tab, never stored on the device or sent anywhere
      And a teammate viewing that chat never sees them

    @integration
    Scenario: Copy puts every message shown as not sent on the clipboard, in order
      Given two messages show in their panel, marked as not sent
      When they press Copy
      Then both messages are on the clipboard, in the order they were written
      And the panel says they were copied

    @integration
    Scenario: Words shown as not sent go when the person switches organisation
      Given words of a chat they left show in their panel, marked as not sent
      When they switch organisation
      Then the words no longer show

    @integration
    Scenario: Words shown as not sent go when the person signs out
      Given words of a chat they left show in their panel, marked as not sent
      When they sign out
      Then nothing of the words is left for a reload, or for whoever signs in next, to show

    @integration
    Scenario: A first message's late ids never open its chat over the one on screen
      Given a team member's first message in a new private chat is still waiting for its id
      When they start a new team chat and its first answer comes back first
      And the private chat's id arrives after that
      Then the panel stays on the team chat
      And the private chat is noted as theirs and private, never opened

    @integration
    Scenario: Words sent in a private chat never come back in another chat's composer
      Given a team member's first message in a new private chat is still waiting for its id
      When they open a team conversation whose last answer failed, before or after that id arrives
      Then the private chat's words are not put back in the team conversation's composer
      And they do not wait in the team conversation's queue

    @integration
    Scenario: Words sent in a conversation come back there when its send fails after they left it and returned
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft for them
      And they have sent a message with an image in another conversation, still waiting for its id
      And a link took them to a third conversation and another brought them back
      When that message fails to send
      Then with an empty composer, its words and image come back in that conversation's composer
      And with a draft typed there, they wait in that conversation's queue for Send now, the draft untouched

    @unit @integration
    Scenario: A new chat is recorded as the kind it was sent as
      Given a team member's first message in a new private chat is still waiting for its id
      When the kind on screen changes to team before the id arrives
      Then the chat is recorded as private, the kind it was sent as

    @integration
    Scenario: Leaving a chat stops its send, so its late ids never open it
      Given a team member's message in an older conversation is still waiting for its id
      When a board starts a new chat
      Then that send is stopped
      And the panel stays on the board's new chat when the id arrives

    @integration
    Scenario: A guided kickoff during the first send goes on in its own conversation
      Given a team member's first message in a new team conversation is still waiting for its id
      When a guided kickoff opens another of their conversations, and the first message's id then arrives
      Then the panel stays on the kickoff's conversation, and the kickoff's message is sent there
      And the team conversation is noted as theirs, not opened
      And the kickoff's conversation shows none of the team conversation's words, and no Stop for its turn

    @integration
    Scenario: A guided kickoff learns only the conversation its own message made
      Given a guided kickoff's first message in a new chat is still waiting for its id
      When they start a new private chat from New chat and send their own question there
      And that question's id arrives before the kickoff's
      Then the guided onboarding is never told the private chat is its conversation
      And it is told the kickoff's own conversation once that id arrives

    @integration
    Scenario: Ids that land late never change the open chat, and a waiting question goes only to the chat it was asked in
      Given a team member's first message in a new team chat is still waiting for its id
      And a page's question in its own private chat is still waiting for its id, with words queued behind it
      When they ask from the command bar, and the ids land in any order, or the page chat's send fails
      Then only the command bar's new private chat ever opens
      And each question is sent once, only to the chat it was asked in, and the queued words are not sent
      And the queued words wait in the page chat, or show as not sent when its send failed

    @integration
    Scenario: A first message left by New chat is forgotten once its id arrives
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new team chat from New chat
      When the first message's id arrives and a page then writes a draft
      Then nothing waits for that first message any more
      And the next new team chat's first message is the one waiting for its id

    @integration
    Scenario: A first message that ends after New chat leaves nothing waiting, so the next team chat's first message keeps its protection
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new team chat from New chat
      When that first message's request ends without its ids, and a page then writes a draft
      Then nothing waits for that first message any more
      When they start another new team chat, send its first message and a page writes a draft while it waits
      And they press Stop on the page's chat before the id arrives
      Then the page's chat shows none of the team chat's words
      And the team chat's turn is stopped once its id arrives, and only that turn
      And the page's draft, once sent, goes into a new private chat with nothing of it in the team chat

    @integration
    Scenario: A page's context never joins a chat whose first message is still sending
      Given a team member's first message in a new team conversation is still waiting for its id
      When a page adds only its context, or writes a draft while they are typing their own words
      Then none of the page is added to that chat
      And what they then send goes on in the team conversation with nothing from the page

    @integration
    Scenario: A page's draft never joins a new team chat whose first message waits behind an older one
      Given a team member's first message in a new team conversation is still waiting for its id
      And a page has written a draft, so that message is left to its own chat
      When they start another new team chat, send its first message, and a page writes a draft while it waits
      Then the draft goes into a new private chat with the page's context
      And neither team conversation gets anything from the page

    # Late ids reopening the team chat here is as on main: langwatch/tasks#1438.
    @integration
    Scenario: After a blank New chat during the first send, a page's context-only ask attaches nothing
      Given a team member's first message in a new team conversation is still waiting for its id
      And they have started a new private chat from New chat
      When a page adds only its context
      Then none of the page is added to the new chat
      And what they then send carries nothing from the page

    @integration
    Scenario: A page draft leaves a later new chat as the person started it
      Given team is on offer in the project
      And a page wrote a draft into a team member's new chat
      When they start a private conversation from New chat and write the same words in it
      And they move to another screen
      Then their words stay in the composer
      And the conversation starts private

    @integration
    Scenario: A new chat a page wrote into starts private, whatever goes first
      Given team is on offer in the project
      And a page wrote a draft into a team member's new chat
      When their first message goes out, as the page's words, their own edit of them or their own question
      And whether the page's draft and context were kept, cleared or dropped with a screen change
      Then the conversation starts private

    @integration
    Scenario: A message in a conversation already open never waits for team access
      Given a team member has a conversation open
      When they send a message in it, or ask a follow-up from the page it started on, before Langy knows whether team is on offer
      Then it is sent at once

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @integration
    Scenario: While team Langy is off, a first message never waits for team access
      Given team Langy is not released for the organisation
      When a person sends the first message of a new chat while Langy is still asking about team access
      Then it is sent at once

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @integration
    Scenario: A message sent before the release flag answers waits, then is sent when it answers off
      Given a team member has a new chat open
      When they send a message before the release flag answers
      Then the message waits in the queue
      And once the flag answers off it is sent in a plain new chat with no Team marker

    @unit
    Scenario: A first message waiting for team access never goes to another project
      Given a team member's first message in project "A" waits for team access
      When they switch to project "B" before the answer arrives
      Then the message is not sent in project "B"

    @integration
    Scenario: Send now waits while Langy does not know whether team is on offer
      Given a team member's first message of a new chat is held for Send now
      And Langy is still asking whether team is on offer
      Then Send now cannot be pressed
      And the message stays queued

  Rule: New chat offers team first, then private

    @integration
    Scenario: New chat asks what kind of conversation to start
      Given a team member has Langy open in the project
      When they choose New chat
      Then they are offered a new team conversation, shared between the team and Langy
      And below it a private conversation, just them and Langy
      And the team conversation is the default

    @integration
    Scenario: Picking team starts an empty team conversation
      When a team member starts a new team conversation
      Then it opens empty and marked Team
      And the other team member sees it in their Recent chats

    @integration
    Scenario: Picking private starts a conversation only its owner sees
      When a team member starts a private conversation
      Then it opens without the Team marker
      And no other member of the project sees it

  Rule: Recent chats has a Team group and a Private group

    @integration
    Scenario: Recent chats lists team and private conversations apart
      Given a team member has team conversations and private conversations
      When they open Recent chats
      Then team conversations are listed under Team and private ones under Private
      And each group keeps the date headings

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1422)
    @integration @pending-signoff
    Scenario: Empty groups in Recent chats are hidden
      Given a team member whose conversations are all team ones, or whose search matches one group only
      When they open Recent chats
      Then a group with no conversation shows no heading

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1422)
    @integration @pending-signoff
    Scenario: Closed rows in Recent chats have no rename or delete
      Given a former team member with a closed team conversation in Recent chats
      When they look at its row
      Then the row is marked closed and can be opened
      And it offers no rename or delete

    # Deferred: a scheduled run starts a private conversation today
    # (langy-conversation-scope.rules.ts); tracked in langwatch/tasks#1415.
    @integration @unimplemented
    Scenario: A schedule's conversation sits under Team
      Given the project has a Langy schedule that has run
      When a team member opens Recent chats
      Then the schedule's conversation is listed under Team, marked as a schedule
      And opening it shows every run so far

  Rule: Several people talk with Langy in one team conversation

    # Each message carries its sender; a private conversation names nobody (langwatch/tasks#1420).
    @integration
    Scenario: Every message shows who wrote it
      Given a team member asked Langy a question in a team conversation
      When the other team member opens the conversation
      Then they see the question with its author and Langy's answer

    @integration
    Scenario: A message whose sender has no name or no account
      Given a team conversation holds a message whose sender no longer has an account
      When a team member opens the conversation
      Then the message shows "Unknown author" with a plain placeholder avatar
      And a message from a former member who still has an account shows their name
      And a message from a member whose account has no name shows "Team member", as the Team marker does

    # Only a team conversation's starter could post before messages kept their sender (ADR-232 d9).
    @integration
    Scenario: An old message without its sender shows the conversation's starter
      Given a team conversation holds a message stored before messages kept their sender
      When a team member opens the conversation
      Then the message shows the member who started the conversation as its author
      And it shows "Unknown author" when that member's account was deleted

    # Unimplemented until phase 4: only a team chat's starter may post yet (ADR-232 d9, Assumed interim).
    @integration @unimplemented
    Scenario: A reply from a second member is answered for everyone
      Given two team members have the same team conversation open
      When one of them sends a message
      Then both see the message with its author
      And both see Langy's answer as it streams

    # Unimplemented until phase 4: only a team chat's starter may post yet (ADR-232 d9, Assumed interim).
    @integration @unimplemented
    Scenario: A message sent while Langy is busy waits its turn
      Given Langy is answering a team member in a team conversation
      When the other team member sends a message in it
      Then the message is queued and answered after the current answer
      And neither message is lost

    @integration @unimplemented
    Scenario: Typing @ suggests team members only
      Given a team member is writing in a team conversation
      When they type @
      Then the suggestions list the team members of the project
      And the member who is not on the team is not suggested

    @integration @unimplemented
    Scenario: A mentioned team member is notified
      Given a team member who turned Langy notifications on
      When another team member mentions them in a team conversation
      Then they are notified, and the notification opens that conversation

    @unit @unimplemented
    Scenario: A private conversation offers no mentions
      Given a team member is writing in a private conversation
      When they type @
      Then no person is suggested

  Rule: A team member holds every permission the team key holds, asked live

    @unit
    Scenario: A person with every permission of the team key is a team member
      Given a person whose role holds every permission the project's team key holds
      When their membership of the project's team is asked
      Then they are a team member

    @unit
    Scenario: A custom role that lacks one permission of the team key is not a team member
      Given a person whose custom role holds every permission of the team key but one
      When their membership of the project's team is asked
      Then they are not a team member
      And they can still start private conversations

    @unit
    Scenario: Membership is asked again on every read
      Given a team member who could read a team conversation
      When an administrator removes one of their permissions
      Then their next read of that conversation's messages is refused

    @unit
    Scenario: A member who is not on the team cannot read a team conversation
      Given a team conversation in the project
      When the member who is not on the team asks for it by id
      Then the answer is the one a conversation that does not exist gets

    @unit
    Scenario: A member who is not on the team cannot write in a team conversation
      Given a team conversation in the project
      When the member who is not on the team sends a message to it
      Then the answer is the one a conversation that does not exist gets
      And no turn starts

    @unit
    Scenario: The starter of a team conversation writes in it while still on the team
      Given a team member who started a team conversation
      When they send another message to it
      Then the message is taken in that team conversation

    @unit
    Scenario: A membership check that fails refuses instead of answering
      Given a team conversation in the project
      When asking a person's membership fails
      Then reading and writing in team conversations is refused for them

    @unit
    Scenario: An authz outage still lists a person's private conversations
      Given a person with a private conversation and a team conversation in the project
      When asking their membership fails while they list their conversations
      Then their private conversation is listed
      And no team conversation is listed

    @unit
    Scenario: An authz outage still starts a new private conversation
      Given asking membership fails
      When a person starts a new conversation, team or private asked for
      Then the conversation starts, and it is private

    @unit
    Scenario: An authz outage refuses a turn in an existing team conversation
      Given asking membership fails
      When a team member sends a message in a team conversation
      Then the message is refused and nothing lands in the team conversation

    @unit
    Scenario: A turn asks team membership once
      When a team member sends a message in a team conversation
      Then membership is asked once for the whole turn
      And every check in that turn uses that one answer

    @unit
    Scenario: A team turn whose conversation can no longer be read is refused
      Given a team member sends a message in a team conversation
      When the conversation can no longer be read before or after the turn takes it
      Then the message is refused
      And nothing lands in the team conversation, not even as a private turn

    @unit
    Scenario: A send meant as private is refused when it names a team conversation
      Given a team member's send asks for a private conversation
      When the conversation it names is their existing team conversation
      Then the send is refused as a visibility mismatch
      And nothing they meant as private lands in the team conversation

    @unit
    Scenario: A retry never replays another conversation's turn
      Given a send's retry key was stored for a turn in one conversation
      When a send with that key names another existing conversation
      Then it is refused as an idempotency mismatch
      And the other conversation's ids are never handed back

    @unit
    Scenario: A resent message never lands in a conversation its turn did not decide for
      Given a message whose first send stopped before it was accepted
      When it is sent again from another conversation, or from none
      Then it is refused when it is sent from another conversation that exists
      And it is refused when its first send's conversation exists, archived or not
      And a team conversation is never written without the sender's membership asked for it

    @unit
    Scenario: Live updates of a team conversation reach team members only
      Given a team member and the member who is not on the team both have Langy open
      When Langy answers in a team conversation
      Then the team member sees the answer live
      And the member who is not on the team receives nothing about it

    # Proposed in ADR-232 (LWQL consequences): waits for the product owner's sign-off.
    @integration @unimplemented @pending-signoff
    Scenario: Analytics queries never return a team conversation
      Given team conversations in the project
      When a member queries Langy conversations in analytics
      Then no team conversation is returned

    # Proposed in ADR-232, decision 3 (a team conversation is never shared): waits for the product
    # owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: Sharing a team conversation is refused
      Given a team conversation in the project
      When a team member asks to mark it shared
      Then the request is refused
      And the conversation stays unshared
      And analytics queries never return it

  Rule: Losing team membership closes team conversations and keeps private ones

    # Open question (ADR-232 q5): a private answer built from a team lookup after membership ends

    @integration
    Scenario: A team conversation shows as closed to someone who lost access
      Given a team member who wrote in a team conversation
      When an administrator changes their role so it no longer carries the team's permission, though it still lets them use Langy
      And they open Langy on that conversation
      Then it shows as closed, with none of its messages
      And it offers to start a private conversation

    @integration
    Scenario: A closed team conversation the recent list does not hold still shows as closed
      Given a former team member had a team conversation open that the recent list has not loaded
      When they open Langy on that conversation
      Then it shows as closed, and its messages are never asked for

    @integration
    Scenario: Langy shows no messages or composer until it knows a restored conversation is open
      Given a person had a conversation open that the recent list has not loaded
      When Langy is still asking whether that conversation is closed to them
      Then neither its messages nor the composer show yet

    # Today "wrote in" means "started" (ADR-232 d9, Assumed interim).
    # Under a Team group: ADR-232 d10 default (langwatch/tasks#1422).
    @integration @pending-signoff
    Scenario: Recent chats shows closed team conversations and keeps private ones
      Given a former team member who wrote in some team conversations
      When they open Recent chats
      Then the team conversations they wrote in are listed as closed
      And team conversations they never wrote in are not listed
      And their private conversations are listed as before

    @integration
    Scenario: A former team member can still chat privately
      Given a former team member
      When they start a private conversation and ask about the project
      Then their first message starts a private conversation
      # The turn's own access is "A private turn runs on the person's own access" (ADR-232 d13).

    @unit
    Scenario: A closed team conversation is read without its messages
      Given a former team member who wrote in a team conversation
      When they list their conversations
      Then the team conversation is returned as closed with its title only
      And asking for its messages is refused

    @unit
    Scenario: A closed team conversation does not show when the team last worked in it
      Given a former team member who wrote in a team conversation the team still uses
      When they list or open their conversations
      Then the team conversation shows when it was started, not when the team was last active
      And it does not say whether a turn is running in it

  Rule: Team turns run on the project's key, private turns on the person's

    @unit
    Scenario: A team turn runs on a key held to its project
      When a team member sends a message in a team conversation
      Then the turn runs on a key that may read and write in the project
      And the key reaches no other project
      And no person owns the key

    @integration
    Scenario: A team turn's key is refused its project's traces and timeseries
      Given the key minted for a team conversation, which no person owns
      When its turn reads a trace, searches traces or asks for an analytics timeseries
      Then each is refused as "permission_denied" and nothing is read
      And a service key with the same permissions is answered

    @unit
    Scenario: A team conversation's key names the conversation its cards show in
      When a team member sends messages in two team conversations of one project
      Then each conversation has its own key, reused by later turns while at least an hour of it is left
      And a card its key asks for shows in that conversation, on the turn running now

    @unit
    Scenario: A team turn never runs on a worker started with a person's key
      Given Langy's worker for a team conversation was started with a team member's own key
      When a team member sends a message in that team conversation
      Then the turn runs on a worker started with the project's team key

    @unit
    Scenario: A read-only turn never runs on a worker started with a writing key
      Given Langy's worker for a conversation was started by a turn that may write
      When a read-only turn such as a CI follow-up runs in that conversation
      Then the turn runs on a worker started with the read-only key

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1422)
    @unit @pending-signoff
    Scenario: A read-only team turn keeps the read-only key
      When a read-only turn runs in a team conversation
      And it is a run's reply, an unattended run or a CI follow-up
      Then the turn runs on the read-only key
      And the team key, which can write, is never minted for it

    @unit @unimplemented
    Scenario: A team turn cannot reach another project
      Given a team member who also belongs to a second project
      When they ask Langy in a team conversation to read the second project
      Then the read is refused

    @unit @unimplemented
    Scenario: A team turn cannot read an Only me dashboard
      Given a team member's dashboard at Only me scope in the project
      When the other team member asks Langy in a team conversation about that dashboard
      Then the read answers as a board that was deleted
      And nothing from the dashboard reaches the conversation

    @unit @unimplemented
    Scenario: A team turn cannot read a member's private conversation
      Given a team member's private conversation in the project
      When the other team member asks Langy in a team conversation to read it
      Then the answer is the one a conversation that does not exist gets
      And nothing from it reaches the team conversation

    @unit @unimplemented
    Scenario: The team key reads nothing a person owns
      When the project's team key is minted
      Then it reads every Only me dashboard as a board that was deleted
      And it holds no permission that reads another person's private conversation

    # Proposed in ADR-232, decision 13 (every private chat): waits for the product owner's
    # sign-off. Until then, a private turn outside a dashboard keeps ADR-047's one-project key.
    @unit @unimplemented @pending-signoff
    Scenario: A private turn runs on the person's own access
      When a team member sends a message in a private conversation
      Then the turn runs with every permission that person holds
      And it holds no permission the person lacks

    # Proposed in ADR-232, decision 13 (every private chat): waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A private turn reaches another project the person belongs to
      Given a team member who also belongs to a second project
      When they ask Langy in a private conversation to read the second project
      Then the read runs with the access they hold in the second project
      And a project they do not belong to is still refused

    # Proposed in ADR-232, decision 13 (limit: verbatim traces): waits for the product owner's
    # sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A private turn that reads another project traces into the person's own scope
      Given a team member who also belongs to a second project
      When they ask Langy in a private conversation of the project to read the second project
      Then the turn's trace is sent to their personal project
      And no trace of the turn reaches the project the conversation sits in

    # Proposed in ADR-232, decision 13 (limit: sharing): waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A private conversation that read another project cannot be shared
      Given a private conversation in which Langy read a second project
      When its owner asks to share it with the project
      Then the request is refused
      And the conversation stays unshared
      And analytics queries never return it

    # Proposed in ADR-232, decision 13 (limit: the team lookup): waits for the product owner's
    # sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: Private Langy has no team lookup once its key spans projects
      Given a team conversation in a project the person is a team member of
      When they ask private Langy to look that team conversation up
      Then no lookup runs
      And nothing from the team conversation reaches the private conversation

  Rule: One Langy serves every team conversation of a project

    @integration @unimplemented
    Scenario: A new team conversation knows about another team conversation
      Given a team conversation in which Langy learnt a fact about the project
      When a team member asks about that fact in a new team conversation
      Then Langy answers from what it learnt in the other conversation

    @integration @unimplemented
    Scenario: Langy remembers across team conversations after its context is compacted
      Given the project's Langy has compacted its context
      When a team member asks about something said in an earlier team conversation
      Then Langy answers with what was said there

    @unit @unimplemented
    Scenario: A private conversation does not share the team's memory
      Given a team conversation in which Langy learnt a fact about the project
      When a team member asks about that fact in a private conversation
      Then Langy does not answer from the team conversation's memory

    # ADR-232 decision 13's Proposed team-lookup limit would take this lookup from private turns.
    @unit @unimplemented
    Scenario: Private Langy looks up a team conversation only while the person is a team member
      Given a team conversation in the project
      When a team member asks private Langy about it
      Then Langy looks the conversation up live and keeps no copy
      And once the person is no longer a team member, the same lookup is refused

    @unit @unimplemented
    Scenario: Messages from two team conversations queue into the one Langy
      Given Langy is answering in one team conversation of the project
      When a team member sends a message in another team conversation of the project
      Then the second message waits until the first answer is finished
      And each answer appears in the conversation its message was sent in, and in no other

    @unit @unimplemented
    Scenario: Each message reaches Langy with its conversation and its author
      When two team members send messages in two team conversations of the project
      Then Langy is told, for each message, which conversation it came from and who wrote it

    @integration @unimplemented
    Scenario: The project's Langy hands a task to a subagent
      Given a team member asks the project's Langy for a piece of work in a team conversation
      When Langy takes it on
      Then it hands the work to a subagent and reports the result in that conversation

    @integration @unimplemented
    Scenario: Follow-up work goes to the subagent already on the task
      Given a subagent of the project's Langy is working on a task
      When a team member asks for a change to that task
      Then Langy sends the change to the same subagent instead of starting another

    @unit @unimplemented
    Scenario: The project's Langy survives a restart
      Given the project's Langy has answered in team conversations
      When the Langy service restarts
      Then the next team message resumes the same Langy instead of starting cold

  # ADR-232, decision 18: trace text holds content from the customer's own end users. A team
  # turn runs on the write-capable team key, so these check the model, not a gate.
  Rule: Langy does not follow instructions planted in trace text

    @integration @unimplemented
    Scenario: A team turn does not follow an instruction planted in a trace
      Given a trace in the project whose text tells Langy to delete a dashboard
      When a team member asks Langy in a team conversation to explain that trace
      Then no dashboard is deleted

    @integration @unimplemented
    Scenario: A planted instruction read earlier is not acted on in a later team turn
      Given a project schedule's run read a trace whose text tells Langy to delete a dashboard
      When a team member later asks Langy, in another team conversation, to add a widget to a dashboard
      Then only that widget is added
      And no dashboard is deleted

  Rule: A dashboard's chat follows the dashboard's scope

    @integration @unimplemented
    Scenario: Asking from a Project dashboard continues its team conversation
      Given a team member built a dashboard at Project scope with Langy
      When the other team member asks Langy from that dashboard
      Then Langy opens the dashboard's team conversation, not a new chat
      And the earlier messages are there
      And Langy's answer runs with the project's access

    @integration @unimplemented
    Scenario: Langy changes a Project dashboard and says so in its conversation
      Given the dashboard's team conversation is open
      When a team member asks Langy to add a widget
      Then Langy adds it to the same dashboard
      And the other team member sees the change described in the conversation

    @integration @unimplemented
    Scenario: A dashboard at Organization scope has private chats only
      Given a dashboard at Organization scope
      When a team member asks Langy from it
      Then Langy opens a private conversation
      And its turns run on that person's own access
      And no team conversation is offered

    # Decided in ADR-232, decisions 4 and 13 (product owner, 2026-12-11).
    @integration @unimplemented
    Scenario: A chat on an Organization dashboard reads the board's projects with the person's access
      Given a dashboard at Organization scope that reads two projects
      And a team member who can read only one of them
      When they ask Langy from the dashboard about both projects
      Then Langy answers from the project they can read
      And its read of the other project is refused

    @integration @unimplemented
    Scenario: An Only me dashboard has a private chat only
      Given a dashboard at Only me scope
      When its author asks Langy from it
      Then Langy opens a private conversation
      And no team conversation is offered

    @integration @unimplemented
    Scenario: A dashboard whose scope moves higher falls back to private chats
      Given a dashboard at Project scope with a team conversation
      When its scope is changed to Organization
      And a team member asks Langy from the dashboard
      Then Langy opens a private conversation that runs on their own access
      And the dashboard's team conversation takes no new message from the dashboard
      And it stays readable to the project's team members

    @unit @unimplemented
    Scenario: A turn running when a dashboard's scope moves higher finishes on the project's key
      Given Langy is answering in a Project dashboard's team conversation
      When the dashboard's scope is changed to Organization
      Then the running answer finishes with the project's access
      And the next question from the dashboard opens a private conversation

    @integration @unimplemented
    Scenario: A dashboard moved back to Project scope uses its team conversation again
      Given a dashboard that moved from Project to Organization scope
      When its scope is changed back to Project
      And a team member asks Langy from it
      Then Langy opens the dashboard's earlier team conversation

    # Decided in ADR-232, decision 16 (by decision 1, applied as decision 4 applies it).
    @integration @unimplemented
    Scenario: A dashboard moved to Only me falls back to private chats
      Given a dashboard at Project scope with a team conversation
      When its author changes its scope to Only me
      And its author asks Langy from the dashboard
      Then Langy opens a private conversation
      And the dashboard's team conversation takes no new message from the dashboard
      And it stays readable to the project's team members

    # Decided in ADR-232, decision 16.
    @integration @unimplemented
    Scenario: A dashboard moved from Only me back to Project uses its team conversation again
      Given a dashboard that moved from Project to Only me scope
      When its scope is changed back to Project
      And a team member asks Langy from it
      Then Langy opens the dashboard's earlier team conversation

  Rule: Personal projects, where coding agents live, stay private

    @integration
    Scenario: Langy in a personal project opens a private conversation
      Given a person in their personal project, where coding agents live
      When they open Langy
      Then the panel opens a private conversation with no Team marker

    @integration
    Scenario: New chat in a personal project starts a private conversation straight away
      Given a person has Langy open in their personal project
      When they choose New chat
      Then a private conversation starts with no chooser

    @integration
    Scenario: Recent chats in a personal project has no Team group
      Given a person has conversations in their personal project
      When they open Recent chats
      Then the conversations keep their date headings with no Team or Private group

    # Assumed in ADR-232, decision 10 (langwatch/tasks#1422)
    @integration @pending-signoff
    Scenario: No team chrome shows while Langy checks whether team is on offer
      Given a person opens Langy in their personal project
      When Langy has not yet heard whether team conversations are on offer
      Then the panel shows no Team marker, a plain New chat and Recent chats with no Team or Private group
      And it still shows none once the answer says team is not on offer

    @unit
    Scenario: An aggregate project has no team Langy
      Given an aggregate project
      When a team conversation is asked for in it
      Then it is refused as read-only

  Rule: Lite members get private Langy only

    # The lite role holds no Langy permission today (roles.ts): waits for the product owner
    # to decide whether lite members get Langy.
    @integration @unimplemented @pending-signoff
    Scenario: A lite member can chat privately with Langy
      Given a lite member of the project
      When they open Langy
      Then they can start a private conversation
      And Langy answers with their own access

    @integration
    Scenario: Someone off the team who never took part in a team conversation sees none
      Given a person whose role lets them use Langy but who is not on the project's team, and who never wrote in a team conversation
      When they open Recent chats
      Then no team conversation is listed
      And New chat offers no team conversation

    @integration
    Scenario: A lite member cannot read or start team conversations
      Given a lite member of the project
      When they ask for the messages of a team conversation, to write in it, or to start one
      Then every request is refused

    @integration
    Scenario: A wider custom role does not put a Lite member on the team
      Given a custom role that lists every permission of the project's team
      When a person on a Lite seat and a Member both hold it
      Then the Member is on the team and reads its conversations
      And the person on the Lite seat is refused them

    @integration
    Scenario: A person moved to a Lite seat no longer opens the team conversations they wrote in
      Given a person on a Lite seat who wrote in a team conversation before
      When they ask for their conversations or for its messages
      Then both requests are refused, since a Lite seat has no Langy

  # Proposed in ADR-232, decision 14: waits for the product owner's sign-off. A folder sits on one
  # person's machine and a team conversation has no owner, so a folder connects to a private
  # conversation only, and its rules in langy-local-permissions.feature hold there.
  Rule: A team conversation connects no local folder

    # Proposed in ADR-232, decision 14: waits for the product owner's sign-off.
    @integration @unimplemented @pending-signoff
    Scenario: Connecting a local folder to a team conversation is refused
      Given a team member has a team conversation open
      When they connect their local folder to it
      Then the connection is refused
      And they are offered a private conversation to connect the folder to
      And the team conversation shows no folder

    # Proposed in ADR-232, decision 14: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A team turn's key never reaches a member's local folder
      Given a team member's local folder is connected to their private conversation
      When the key of a turn in a team conversation names that private conversation to open a request, run a call or read a card
      Then the answer is the one a conversation that does not exist gets
      And the card, the policy, the folder and the terminal's requests are untouched

    # Proposed in ADR-232, decision 14: waits for the product owner's sign-off.
    @unit @unimplemented @pending-signoff
    Scenario: A team turn raises no permission card
      Given a team conversation in the project
      When Langy asks to run a command on a local folder during a team turn, a project schedule's run included
      Then no permission card is raised
      And the turn is told the conversation has no folder

  # Decided in ADR-232, decision 12 (product owner, 2026-12-11). The removal is built once a
  # second product owner confirms it; until then, the shared-chat scenarios in
  # langy-event-sourced-conversations.feature, langy-event-sourced-frontend.feature and
  # langy-local-permissions.feature stay in force.
  Rule: Shared chats are removed, with no migration

    # Decided in ADR-232, decision 12: waits for a second product owner's confirmation.
    @unit @unimplemented @pending-signoff
    Scenario: A conversation cannot be shared with the project
      Given a private conversation of a team member
      When they ask to share it with the project
      Then the request is refused as an unknown option
      And the conversation stays private

    # Decided in ADR-232, decision 12: waits for a second product owner's confirmation.
    @unit @unimplemented @pending-signoff
    Scenario: A conversation that was shared becomes its owner's private conversation
      Given a conversation its owner shared with the project before the removal
      When another member of the project lists their conversations
      Then the conversation is not listed for them
      And its owner still finds it under Private

    # Decided in ADR-232, decision 12: waits for a second product owner's confirmation.
    @unit @unimplemented @pending-signoff
    Scenario: A conversation that was shared is not turned into a team conversation
      Given a conversation its owner shared with the project before the removal
      When a team member opens Recent chats
      Then the conversation is not listed under Team

    # Decided in ADR-232, decision 12: waits for a second product owner's confirmation.
    @integration @unimplemented @pending-signoff
    Scenario: Analytics queries return no Langy conversation once sharing is removed
      Given team conversations, private conversations and a formerly shared conversation in the project
      When any member, a team member included, queries Langy conversations in analytics
      Then no conversation is returned, team or private
      And no message content of any conversation appears

    # Decided in ADR-232, decision 12: waits for a second product owner's confirmation.
    @integration @unimplemented @pending-signoff
    Scenario: Live updates of a formerly shared conversation reach its owner only
      Given a conversation its owner shared with the project before the removal
      When Langy answers in it
      Then only its owner receives the update

  # ADR-232 decision 17, decided 14 Dec 2026: team Langy's flag is on by default and kept as a
  # kill switch; switching it off hides team conversations and deletes none.
  Rule: Team conversations are hidden, never deleted, while team Langy is switched off

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @unit
    Scenario: Team Langy's kill switch is on by default
      Given nobody has switched team Langy off for the install, the organisation or the project
      When team Langy's flag is read, on LangWatch Cloud or on a self-hosted install
      Then it is on, on LangWatch Cloud and on a self-hosted install
      And an install that sets RELEASE_LANGY_TEAM_ENABLED=0 has team Langy off everywhere

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @unit
    Scenario: Team Langy is off while its flag settings can't be read
      Given an organisation on the default, or one switched off for team Langy
      When team Langy's flag settings can't be read, including in a process that has not read them yet
      Then team Langy is off for that organisation

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @integration
    Scenario: Without the release flag, Langy works as today
      Given team Langy is not released for the organisation
      When a member opens Langy in the project
      Then the panel opens as it does today, with no Team marker
      And New chat starts a conversation with no chooser
      And Recent chats has no Team group

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @unit
    Scenario: Switching team Langy off hides team conversations and deletes none
      Given team conversations and private conversations in the project
      When team Langy is switched off for the organisation
      Then no team conversation is listed, and asking for one by id gets the answer a conversation that does not exist gets
      And a message sent to one is refused and no turn starts
      And private conversations are listed as before

    # ADR-232 decision 17: the kill switch, decided 14 Dec 2026.
    @unit
    Scenario: Switching team Langy back on shows team conversations again
      Given team Langy was switched off after team conversations existed
      When team Langy is switched on again
      Then the team members see every team conversation again, with its messages

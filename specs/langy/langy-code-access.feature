Feature: Langy asks how to reach the customer's code, once
  As a developer chatting with Langy about my own application
  I want Langy to offer to make the change itself, on my machine or through GitHub
  So that "instrument my traces" ends with a pull request and not with a page of instructions

  # Langy has two ways to change a customer's program: the organization
  # GitHub App (specs/langy/langy-github-prs.feature) and a folder the
  # developer shares from their machine (specs/langy/langy-local-control.feature).
  # This file covers the choice between them: when Langy asks, what it asks
  # with, what a remembered answer does, and when it never asks at all.
  #
  # The card is a choices card (ADR-060). Picking an option is the next user
  # message, so the turn ends on the question and the answer starts the next
  # turn. See dev/docs/adr/129-langy-local-control.md.

  Background:
    Given I am signed in with Langy enabled for a project
    And the Langy panel is open on a conversation

  Rule: Work that changes the customer's program asks for code access first

    @e2e
    Scenario: Instrumenting traces offers the two ways to reach the code
      Given a project with no traces yet
      When I ask Langy to instrument my traces with LangWatch
      Then Langy says it can make the change itself
      And Langy's reply ends with a code access card offering to share my local folder or to use GitHub
      And the turn settles with no in-flight work awaiting the answer

    @integration
    Scenario: The card explains each option in the customer's words
      When the code access card renders
      Then the local option says it runs the tools I already have on my machine
      And the GitHub option says it opens a pull request through the LangWatch GitHub App
      And the GitHub option shows whether the app is installed for my organization

    @integration
    Scenario: Choosing GitHub continues on the existing pull request path
      Given an open code access card
      When I choose to use GitHub
      Then my choice appears as my own message in the conversation
      And the next turn carries GitHub credentials the way a pull request turn does
      And no local folder is requested

    @integration
    Scenario: Choosing GitHub without the app installed shows the install card
      Given my organization has not installed the LangWatch GitHub App
      And an open code access card
      When I choose to use GitHub
      Then Langy renders the in-chat Install GitHub App card
      And no pull request is attempted

    @integration
    Scenario: The remembered choice is stored before the install card opens
      Given my organization has not installed the LangWatch GitHub App
      And an open code access card with the remember option ticked
      When I choose to use GitHub
      Then GitHub is remembered for the next conversation
      And Langy renders the in-chat Install GitHub App card

    @integration
    Scenario: Choosing the local folder turns the card into the waiting state
      Given an open code access card
      When I choose to share my local folder
      Then the card shows the one command to run in my folder, with a copy button
      And the card says it is waiting for my approval in the terminal
      And the card shows when the request expires

    # The terminal lists only its login's own requests, so the command names who
    # asked. A terminal signed in as someone else then says so instead of waiting.
    # Behind release_ui_langy_share_command_names_asker until the CLI with --as is on npm.
    @integration
    Scenario: The waiting card's command names who asked
      Given I am signed in as riley@acme.test
      When I choose to share my local folder
      Then the card's command and its copy button read "npx langwatch@latest langy --share-control --as riley@acme.test"

    @integration
    Scenario: A fresh card asks even though the request to share a folder exists
      Given Langy recorded a request to share a folder when it asked
      When the code access card renders
      Then the card offers to share my local folder or to use GitHub
      And the card shows the command only after I choose the local folder

    @integration
    Scenario: A card left waiting is still waiting after a reload
      Given I chose to share my local folder
      When I reopen the conversation before the folder connects
      Then the card still shows the command and the countdown

    # The waiting line is a claim that a terminal can approve something. The
    # platform says whether that is true: the request is open, it expired, it
    # was declined in the terminal, or the share it opened has ended. The card
    # waits only on an open request, so a reload shows what the platform knows.

    @unit
    Scenario Outline: The platform says what became of the conversation's latest request
      Given the conversation's latest request to share a folder <history>
      When the card reads the folder state
      Then the request reads as <state>

      Examples:
        | history                                        | state    |
        | is within its thirty minutes                  | open     |
        | was approved and the folder is connected       | approved |
        | is past its thirty minutes                    | expired  |
        | was declined in the terminal before it expired | declined |
        | was declined in the terminal and is past its thirty minutes | declined |
        | was approved and the folder is still on its way after its thirty minutes | open |
        | was approved and the share has ended           | ended    |
        | never existed                                  | none     |

    @integration
    Scenario: A card reopened after its request expired says so
      Given I chose to share my local folder
      And the request expired while I was away
      When I reopen the conversation
      Then the card says the request expired and how long a request lasts
      And the card shows no waiting line and no spinner
      And the card's main action gets a new command

    # A customer report: the request ran out while the reader was busy, and the
    # small "Try again" on the expired card was easy to miss. A card still on
    # screen now renews on its own, so the command it shows always works.
    @integration
    Scenario: A waiting card renews its request when its time runs out
      Given a card waiting for my approval in the terminal
      When the request's thirty minutes run out while the card is on screen
      Then a fresh request is recorded for the same conversation
      And the card keeps showing the command, never the expired state
      And no message is sent in my name

    @integration
    Scenario: A card on screen does not renew a request the terminal already answered
      Given a card on screen still showing the countdown of my request
      And I declined or approved the request in the terminal since the card last read it
      When the request's time runs out
      Then the card reads the folder state again before renewing
      And no fresh request is recorded

    @integration
    Scenario: A renewed request that already ran out before the card read it offers a new command
      Given a card on screen whose request was renewed
      When the fresh request has already expired by the time the card reads it
      Then the card stops saying it renews
      And the card says the request expired and offers a new command

    @integration
    Scenario: A card that cannot read the request before renewing says so
      Given a card on screen still showing the countdown of my request
      When the request's time runs out and the folder state cannot be read
      Then no fresh request is recorded
      And the card says it could not check the request and offers a new command

    @integration
    Scenario: A card left on screen stops renewing after eight renewals
      Given a card on screen whose request was renewed eight times
      When the latest request's time runs out
      Then no fresh request is recorded
      And the card says the request expired and offers a new command

    @integration
    Scenario: A renewal that fails says so and offers a new command
      Given a card waiting for my approval in the terminal
      When the request's time runs out and the fresh request cannot be recorded
      Then the card says the request expired and why the new one failed
      And the card offers a new command

    @integration
    Scenario: Trying again opens a fresh request on the same card
      Given a card that says the request expired
      When I choose to get a new command
      Then a fresh request is recorded for the same conversation
      And the card shows the command and a new countdown
      And no message is sent in my name

    @integration
    Scenario: A request declined in the terminal reads as declined
      Given I chose to share my local folder
      And I declined the request in the terminal
      When the card reads the folder state
      Then the card says the request was declined in the terminal
      And the card offers a new command

    @integration
    Scenario: A share that ended offers to share again
      Given the folder was shared with this conversation and the share has ended
      When the card reads the folder state
      Then the card says sharing stopped
      And the card offers to share again

    @integration
    Scenario: Choosing the local folder after the request expired opens a fresh one
      Given a fresh code access card whose request already expired
      When I choose to share my local folder
      Then a fresh request is recorded for the same conversation
      And the card shows the command and a new countdown

    @integration
    Scenario: A fresh request reaches the terminal that is already waiting
      Given a terminal signed in as me is waiting for a Langy conversation to ask
      When I choose to try again on the card
      Then the fresh request is among the requests that terminal lists
      And the conversation's record carries the request and its expiry

    @integration
    Scenario: A fresh request can only be opened on my own conversation
      Given a conversation that is not mine
      When I ask for a fresh request to share a folder with it
      Then the platform answers that the conversation was not found
      And no request is recorded

    @integration
    Scenario: A card that cannot read the folder state says so and offers to try again
      Given the read of my folder state fails
      When the code access card renders
      Then the card says the folder state could not be read
      And the card offers to try again
      And the card never keeps its loading line for a read that failed

    # A cloud replay showed "Conversation not found" on the first message: the
    # card and the panel read the folder state before the new conversation's
    # projection folded, and the not-found stayed on the card.
    @integration
    Scenario: The card of a conversation that is still being created waits for it
      Given I sent the first message of a new conversation
      And its record has not been written yet
      When the code access card renders
      Then the card keeps its checking line and reads nothing yet
      And no "Conversation not found" shows
      And once the conversation is confirmed the card reads the folder state and asks

    @integration
    Scenario: Only the newest code access card can be answered
      Given Langy asked for code access earlier in this conversation
      When Langy asks again
      Then the earlier card reads as closed and offers no way to answer it
      And it says the question was asked again further down
      And only the newest card offers to share my local folder or to use GitHub

    @integration
    Scenario: A reply that only says a line and asks for code access shows both
      Given Langy's reply is one said line followed by the code access call, with no other text or tool work
      When the reply renders
      Then the said line and the code access card are shown
      And the reply does not read "No content"

    @e2e
    Scenario: Langy does not ask twice in one conversation
      Given a conversation with my local folder connected
      When I ask Langy for a second change to the same application
      Then Langy makes the change through the connected folder
      And no code access card is rendered

    # The tool answers itself whenever it can: a folder that is already
    # connected comes back as the workspace facts. Langy calls it once per
    # stretch of work, so a long turn made three calls and the panel drew a
    # card for each of them, the last one under the pull request.
    @unit
    Scenario: Only the call that asked carries a card
      Given a conversation whose folder is already connected
      When Langy calls for code access again and the tool answers itself
      Then no second card is drawn for that call
      And the card of the call that asked stays where it was

    # The header chip says it, the card under it says it with the whole path,
    # and the notice said it a third time, one bubble down.
    @unit
    Scenario: The connect notice is not drawn as a message
      Given the platform wrote the connect notice into the conversation
      When the transcript renders
      Then the notice is not on screen as a message from me
      And a message I wrote with other words is still on screen

  Rule: Platform-only work never asks for code access

    @e2e
    Scenario: Creating a scenario on the platform needs no code
      When I ask Langy to create a scenario for the refunds flow
      Then Langy creates the scenario on the platform
      And no code access card is rendered

    @unit
    Scenario: The skill names the work that needs code and the work that does not
      Given the code changes skill
      When its decision table is read
      Then instrumenting tracing, wiring the SDK, fixing the agent behind a failing scenario and adding a run parameter to a connected agent need code access
      And creating a scenario, an evaluation, a prompt version and reading traces do not

  Rule: The skill says how to work in a folder that is connected

    @unit
    Scenario: The workspace facts are the answer, not something to probe
      Given the code changes skill
      When its exploration step is read
      Then it says the facts the code access tool returned are the answer
      And it names the GitHub sign-in fact as one of them
      And it says not to probe for a fact that was already handed over

    @unit
    Scenario: The sandbox tools are not for the customer's project
      Given the code changes skill
      When its exploration step is read
      Then it says the project lives only in the shared folder
      And it says the sandbox shell holds none of the project
      And it says a flag the CLI calls unknown is not retried under another spelling

    @unit
    Scenario: A change to a connect call is restarted and read back
      Given the code changes skill
      When its restart step is read
      Then it says to restart the process through the local shell in the background
      And it says to read the agent back until the new parameter is listed
      And it says never to claim a registration the read does not show

    @unit
    Scenario: The user's own offer of a choice is a question
      Given the code changes skill
      When its asking guidance is read
      Then it says an explicit offer of the choice is asked with the question tool
      And it says a choice that picks what gets tested is asked too
      And it still says to decide routine things without asking

    @unit
    Scenario: A branch name is picked from the names the folder already has
      Given the code changes skill
      When its branching step is read
      Then it says to list the existing langy branches first
      And it says to list the ones on the remote as well
      And it says to pick a name that is on neither list, so one checkout is enough
      And it says the remote list reaches the network, so it goes with the fetch

    @unit
    Scenario: A dirty tree gets a branch with no start point and a commit by file name
      Given the code changes skill
      When its branching step is read
      Then it says a dirty tree branches with no start point, so the uncommitted files come along
      And it says a nested worktree is not the answer, because every command runs from the shared folder and a cd asks
      And it says a dirty file the change needs is asked about before it is edited
      And its commit step says to stage the changed files by name and never the whole tree

    @unit
    Scenario: A pull request body of more than one line goes in a file
      Given the code changes skill
      When its pull request step is read
      Then it says to write the body to a file and pass it with --body-file
      And it bans the shell quoting that puts escaped newlines on the permission card

    @unit
    Scenario: The pull request title is the commit subject
      Given the code changes skill
      When its pull request step is read
      Then it says the title is the commit subject with the type prefix removed
      And it bans adjectives such as comprehensive

    @unit
    Scenario: A checklist runs before the pull request is opened
      Given the code changes skill
      When its pull request step is read
      Then it says the body may only state what a command in this conversation printed
      And it says a connect change carries the restart and the agent read in the body
      And it says to write that the restart is left to the user when it could not run
      And it says the final message carries the pull request address the command printed

    @unit
    Scenario: The connected agent skill repeats the same checklist
      Given the connect agent skill
      When its reporting step is read
      Then it says to restart the service and read the parameters back before opening the pull request
      And it says a registration claim needs the agent read behind it

    @unit
    Scenario: Every documentation page a skill names exists
      Given the set of skills Langy ships with
      When each documentation path they tell the agent to fetch is resolved
      Then every one of them is a page in the documentation tree

  Rule: A remembered choice skips the question and stays visible

    @integration
    Scenario: Remembering GitHub answers the next conversation without a card
      Given I chose GitHub with the remember option in an earlier conversation
      When Langy needs code access in a new conversation
      Then no code access card is rendered
      And a status card reads that Langy is using GitHub because I remembered it
      And the status card offers to change the choice

    @integration
    Scenario: Changing the remembered choice stops the turn and asks again
      Given a status card that reads Langy is using GitHub
      And a turn is in flight
      When I choose to change the choice
      Then the turn stops
      And the remembered choice is cleared
      And the next turn renders the code access card

    @integration
    Scenario: The remembered choice can be cleared from the integrations settings
      Given I remembered GitHub for code access
      When I open the integrations settings
      Then the GitHub section shows that Langy uses GitHub for code changes
      And clearing it makes the next code change ask again

    # The person's own record checked the call against the id alone, which
    # refused the choice it was carrying, so a ticked remember box failed with
    # "Check your input" every time.
    @unit
    Scenario: The person's record stores and clears the remembered choice
      Given a signed-in person
      When the remembered choice is set to GitHub, then cleared
      Then each call is accepted and reaches their record with the choice it carried

    @unit
    Scenario: The local folder is never remembered
      Given an open code access card
      When I choose to share my local folder with the remember option
      Then no preference is stored, because a folder must be shared again each time

  Rule: A shared folder belongs to one conversation

    @unit
    Scenario: A folder connected to this conversation answers with its facts, not a card
      Given my local folder is connected to this conversation
      When Langy calls the code access tool
      Then the tool answers with the folder's facts and says to work with the local tools
      And no control request is recorded, so no card is drawn

    @integration
    Scenario: A folder connected in another conversation does not count
      Given my local folder is connected to a different conversation
      When Langy needs code access in this conversation
      Then the code access card is rendered
      And approving the new request connects the folder to this conversation

    @integration
    Scenario: A disconnected folder is asked for again
      Given my local folder was connected to this conversation and the CLI exited
      When Langy needs code access again
      Then Langy says the folder is no longer connected
      And the code access card is rendered with a fresh request

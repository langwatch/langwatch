# The agent driving the page the user has open, through typed UI actions.
#
# The channel: `langwatch ui call <kind> --payload '<json>'` (run by the agent
# inside its worker, authenticated with its per-conversation session key) hits
# POST /api/langy/ui/actions; the server validates the kind against the page's
# action manifest and the payload against that kind's schema, pins the action
# to the conversation's ACTIVE turn in Redis, and publishes it on that turn's
# live stream — the same live-only channel `navigate` rides. The open page
# claims the action (first claim wins), executes the page-registered handler
# against its own store, and reports the result back; the dispatching HTTP
# call returns that result to the CLI in the same request.
#
# Fallback behavior when no page is attached is specified separately in
# langy-ui-actions-fallback.feature.
Feature: Langy drives the open page through typed UI actions

  @unit
  Scenario: Agent invokes a workbench action and the attached browser applies it live
    Given the user has the workbench open and an agent turn is running
    When the agent runs langwatch ui call workbench.duplicateTarget
    Then the page claims the action and applies it through the workbench store

  @unit
  Scenario: The CLI's UI-action door is served where main served it
    Given the langy module is installed in the api process
    When a worker's session key calls POST or GET /api/langy/ui/actions
    Then the call reaches langy's own UI-action operations rather than an unmounted path

  @unit
  Scenario: A project the UI-action rollout has not reached answers a bare 404
    Given the UI-action rollout is off for the key's project
    When the worker lists or dispatches UI actions
    Then the answer is the plain 404 an unmounted path gives

  @unit
  Scenario: The action's result returns to the agent within the same CLI call
    Given the page executed a dispatched action
    When the page reports the action's result
    Then the dispatching CLI call prints that result marked as executed in the browser

  @unit
  Scenario: A replayed stream entry executes the action only once
    Given the turn stream re-delivered an action entry after a reconnect
    When the page sees the same action id again
    Then it drops the replay before ever claiming

  @unit
  Scenario: With two tabs open, only the claiming tab executes
    Given two tabs show the same conversation
    When both react to the same dispatched action
    Then exactly one claim succeeds and the other tab drops silently

  # A network change can drop the server's answer after the claim was made. Without a second ask the
  # action would stay claimed with no page running it, and the agent would wait for nothing.
  @unit
  Scenario: A claim whose answer is lost is asked once more
    Given a page claimed an action and the answer never reached it
    When the page asks again as the same attempt
    Then it learns that it won and carries the action out once

  @unit
  Scenario: A page whose claim is lost twice does nothing
    Given neither answer to a page's claim reached it
    Then the page asks no third time and does not carry the action out

  @unit
  Scenario: Asking again wins nothing from another tab
    Given one tab won the claim
    When another tab of the same user asks, once or again
    Then it is refused

  @unit
  Scenario: Asking again after the backend took the action is refused
    Given the dispatch handed the action to the backend
    When the page asks again after its first ask was lost
    Then it is refused, so the action does not run twice

  @unit
  Scenario: A page without a handler leaves the action unclaimed
    Given the user's open page does not handle the dispatched kind
    When the action entry reaches it
    Then the page does not claim, leaving the server free to fall back

  @unit
  Scenario: An action that arrives while its page is still mounting is held for that page
    Given the browser is on the page that owns the dispatched kind
    And the page has not registered its handlers yet
    When the action entry reaches it
    Then the page claims the action at once, so the server does not fall back to saved state
    And the handler runs as soon as the page registers it
    And the completion reports what the live page did

  @unit
  Scenario: A page that never finishes mounting reports it instead of leaving the agent waiting
    Given the browser is on the page that owns the dispatched kind
    And the page never registers a handler for it
    When the hold runs out
    Then the action completes as failed with the code "langy_ui_page_not_ready"

  @integration
  Scenario: With page control rolled back, the open page ignores dispatched actions
    Given agent-driven page control is switched off for my project
    When a dispatched action reaches my open page
    Then the page does not claim it, and nothing on the page changes

  @unit
  Scenario: With page control rolled back, the agent is never offered the ui commands
    Given agent-driven page control is switched off for my project
    When I send a turn from a page that accepts UI actions
    Then the turn does not tell the agent about the ui commands
    And the agent is still told what I am looking at

  @unit
  Scenario: A flag-store blip must not stop the turn, and must not advertise a surface it could not confirm
    Given the feature-flag store throws while resolving whether ui actions are offered
    When a turn starts, or the ui-action surface is resolved directly
    Then the surface resolves to false rather than throwing
    And the turn starts with the ui-action channel closed

  @unit
  Scenario: An action outside a running turn is refused
    Given the conversation has no turn in flight
    When the agent dispatches an action
    Then the dispatch is refused with langy_ui_turn_inactive

  @unit
  Scenario: An unknown action kind is refused with langy_ui_action_unknown
    When the agent dispatches a kind no page manifest declares
    Then the dispatch is refused before anything reaches the stream

  @unit
  Scenario: A payload failing its schema is refused with langy_ui_payload_invalid
    When the agent dispatches a payload the action's schema rejects
    Then the dispatch is refused before anything reaches the stream

  @unit
  Scenario: A conversation id from another project is refused without confirming it exists
    When the agent names a conversation the session key's owner cannot see
    Then the dispatch answers not found, the same as for no conversation at all

  @unit
  Scenario: An unclaimed action deletes its pending record before answering
    Given nothing claimed the action inside the claim window
    When the dispatch gives up on the page
    Then the pending record is deleted first, so a late claim finds nothing

  @unit
  Scenario: A tab claiming as the dispatch gives up never double-executes
    Given nothing claimed the action inside the claim window
    When a tab claims while the dispatch hands the action to the backend
    Then the claim is refused and only the backend runs the action

  @unit
  Scenario: A claimed action that never completes times out without re-dispatching
    Given a page claimed the action and went silent
    When the action's execute budget runs out
    Then the agent gets langy_ui_timeout and the action is never re-dispatched

  # The budgets were written when a browser-handled action was a pure state
  # edit. It saves before it answers now, so one second was not the time the
  # work takes: the dispatch gave up on a duplicate the page had already made,
  # and the retry left a second column beside it.
  @unit
  Scenario: A page action is given as long as saving actually takes
    Given a page action that persists its change before it answers
    When the dispatch waits for the page
    Then it waits for the whole round trip, not for a pure state edit

  @unit
  Scenario: A failed dispatch says the action may still have applied
    Given the page claims an action and carries it out before it answers
    When the dispatch fails, whichever way it failed
    Then the agent is told to read the state again before it retries
    And it never retries a change that already landed

  # `langwatch ui call` runs inside an agent worker whose harness stops any
  # command at 30 seconds. The server ceiling was 30 seconds too and the CLI
  # deadline was 60, so a slow action was always ended by the harness: the CLI
  # never printed its own failure, and the agent never read the warning that
  # the action may already have applied.
  @unit
  Scenario: The server gives up before the harness kills the command
    Given an action whose declared budget is above the platform ceiling
    When the page claims it and never answers
    Then the dispatch gives up inside the platform ceiling
    And the ceiling is under the deadline the CLI sets for itself
    And that deadline is under the time the agent harness allows a command

  @unit
  Scenario: The CLI reports the missing answer itself
    Given the page never answers the dispatch
    When the CLI's own request deadline runs out
    Then the CLI names the endpoint, the action and the deadline
    And it tells the agent the action may still have applied

  @unit
  Scenario: A browser handler failure reaches the agent as langy_ui_handler_failed and the user as a toast
    Given the page's handler threw while applying the action
    When the page reports the failure
    Then the agent reads the handler's own error code and the user sees a toast
    And the refusal counts as the caller's fault, not the platform's

  @unit
  Scenario: An unexplained handler failure stays a platform fault
    Given the page's handler threw something that named no error code
    When the page reports the failure
    Then the agent reads the generic code and the failure counts as the platform's fault

  @unit
  Scenario: A result over the ceiling is measured by its encoded bytes
    Given the page reports a result of multi-byte characters
    When the result is over the size ceiling once encoded
    Then the agent gets result_too_large instead of the payload

  @unit
  Scenario: A claim naming another project or conversation is refused
    When a claim arrives for a project or conversation the dispatch did not name
    Then it is refused exactly like a claim for an unknown action

  # The conversation is asked for the current turn through a projection the
  # event log writes after the fact, while the page holds the turn id the send
  # returned to it. The two disagree for as long as the projection lags, and
  # while they do, every action the agent dispatched went to the backend with
  # the page open in front of the user. Which turn it is answers no security
  # question the project, the conversation and the session have not answered
  # already, so the claim no longer asks.
  @unit
  Scenario: The page claims while the conversation's recorded turn still lags
    Given the dispatch pinned the turn the conversation projection was showing
    When the page claims naming the turn its own send returned
    Then the claim succeeds and the page executes the action

  # A prompt draft is prose, and prose has apostrophes. Written into a shell
  # command as a single-quoted argument, the first one ends the quoting and the
  # rest of the prompt arrives as extra arguments, so the whole edit is lost.
  @unit
  Scenario: A payload too awkward to quote is read from a file or from stdin
    Given the action's payload carries a prompt with quotes and newlines in it
    When the caller passes the payload as a file, or as "-" for stdin
    Then the action is dispatched with exactly that payload

  @unit
  Scenario: Naming both a payload and a payload file is refused
    When the caller passes an inline payload and a payload file together
    Then the command refuses rather than picking one

  # The refusal is written for two readers: the agent, which acts on the code,
  # and the customer watching the panel, whose card parses the CLI's own failure
  # document. Writing the platform's REST envelope straight to stderr served
  # neither: the card could not read it, so it printed the whole thing, and the
  # customer got a wall of escaped JSON with the sentence buried in it.
  @unit
  Scenario: A refused action reaches the reader as a sentence, not the wire envelope
    Given the platform refuses an action and names the reason
    When the command reports the refusal
    Then it emits the CLI failure document carrying the platform's code and sentence

  @unit
  Scenario: Only the claiming user's session may complete an action
    Given one user's session claimed the action
    When a different session reports a completion
    Then the completion is dropped and the claimant's completion still lands

  # A team conversation lets a teammate's tab follow a running turn it did not
  # start. The page actions and navigation that turn asks for belong to the
  # person who started it, so they run only in that person's own tabs.
  @unit
  Scenario: Only the turn's own user may claim its action
    Given an action published for one member's turn in a team conversation
    When another member's session claims it
    Then the claim is refused and the turn's own user can still claim it

  @unit
  Scenario: Only the turn's own user may complete its action
    Given an action published for one member's turn and claimed by another member
    When that other member reports a completion
    Then the completion is dropped and the action stays pending

  @unit
  Scenario: An action recorded without its turn's user is refused
    Given a pending action recorded before actions named their turn's user
    When any session claims or completes it
    Then the claim and the completion are both refused

  @integration
  Scenario: A tab following another person's turn does not act on the page
    Given a tab shows a team conversation's running turn that another member started
    When the turn asks the page to navigate or to run a page action
    Then the tab stays where it is and does not claim the action

  @integration
  Scenario: A late instruction from another person's settled turn does not act on the page
    Given a tab followed another member's turn, which settled while its stream stayed open
    And the tab has adopted the conversation's next running turn
    When the settled turn's stream still delivers a navigation or a page action
    Then the tab stays where it is and does not claim the action

  @integration
  Scenario: The turn's own user still acts on the page from any of their tabs
    Given the member who started the turn opens it after a reload or in a second tab
    When the turn asks the page to navigate or to run a page action
    Then that tab navigates and claims the action

  @unit
  Scenario: The card for an action on the open page links nowhere else
    Given the user's open page carried out an action
    When Langy's result card renders
    Then the card names the action
    And it offers no link, as the user is already on the page that changed

  @unit
  Scenario: The worker env carries the conversation id for the UI channel
    Given a worker is spawned for a conversation
    Then its environment names that conversation for the CLI's ui call

  @unit
  Scenario: A run scoped to a target and a row subset covers only those cells
    Given the agent dispatches workbench.run naming one target and a row subset
    When the run starts on either the browser or the backend path
    Then only that target's cells for those rows execute
    And neither filter is silently dropped in favor of the other

  # A team conversation's key belongs to no person. A page action it asks for is
  # done for the member who sent the running turn, within what the key and that
  # member may both do. ADR-232, decision 8.
  Rule: A team turn acts on a page for the member who sent it

    @unit
    Scenario: A team turn's action runs in its sender's own tab
      Given a team conversation another member started
      And a member sent the turn that is running now
      When that turn asks for a page action
      Then the action is published for the member who sent the turn
      And only that member's session can claim it

    @unit
    Scenario: A team turn's action needs the sender's own permission
      Given the team key holds the permission an action needs and the turn's sender does not
      When the turn asks for that action
      Then it is refused with langy_ui_member_denied and nothing reaches any page

    @unit
    Scenario: A team turn's action needs every permission it names from its sender
      Given an action names two permissions and the turn's sender holds one of them
      When the turn asks for that action
      Then it is refused with langy_ui_member_denied and nothing reaches any page

    @unit
    Scenario: A team turn's spending is quoted in its sender's own tab
      Given a member's running team turn asks to test the online evaluation they have open
      When the page of that member answers what the test costs
      Then the conversation asks for a yes to that cost, and nothing starts before it

    @unit
    Scenario: A team turn's action needs the team key's permission
      Given the turn's sender holds the permission an action needs and the team key does not
      When the turn asks for that action
      Then it is refused with api_key_permission_denied and nothing reaches any page

    @unit
    Scenario: A team key acts in its own conversation alone
      Given a team conversation's key
      When it names another conversation of the same project
      Then the dispatch answers not found, the same as for no conversation at all

    @unit
    Scenario: A team key whose conversation is not known acts for no member
      Given a team key bound to no conversation, or to one of another project
      When it asks for a page action or for the list of them
      Then it is refused with langy_api_key_unowned

    @unit
    Scenario: A team key acts for no member while no turn runs
      Given a team conversation whose last turn has ended
      When its key asks for a page action
      Then it is refused with langy_ui_turn_inactive

    @unit
    Scenario: An action asked for in one member's turn never reaches the next sender's page
      Given a team turn's action was asked for as that turn ended
      When another member's turn is running by the time the dispatch reads the conversation
      Then it is refused with langy_ui_turn_inactive and nothing reaches any page

    @unit
    Scenario: A team turn changes no saved document behind a closed page
      Given the turn's sender has no page open that answers the action
      When the claim window ends
      Then an action on a saved document is refused with langy_ui_no_browser
      And an action that only opens a page answers with its link

    @unit
    Scenario: A key no person owns still starts no turn
      Given a team conversation's key
      When it is used to start a Langy conversation through the API
      Then it is refused with langy_api_key_unowned

    @unit
    Scenario: The audit log names the member a team turn acted for
      Given a team turn's page action, done or refused
      When the audit log is read
      Then its entry names the member who sent the turn and the key that was used

    @unit
    Scenario: A sender refused for having no Langy access is still named in the audit log
      Given the member who sent the running team turn has no access to Langy
      When the turn asks for a page action
      Then it is refused with langy_api_key_no_langy_access and nothing reaches any page
      And the audit log's entry names that member

  Rule: An action the browser ran is saved before the agent is told it worked

    The agent reads a successful action as "the document now says this", and
    its next step is almost always a server-side one: start a run, read the
    state over REST, take a version. All of those read the SAVED document.

    Left on the ordinary autosave debounce, an agent's edit lived only in the
    tab that ran it. The run that followed computed from a document without
    that edit, wrote its results as a newer version, and the tab's pending save
    was then refused as out of date. From there the edit could never be saved
    at all, so the agent went on working against a page nothing else could see,
    and the customer read "Failed to save" over work they had just watched
    Langy do.

    A page can also reach a state where it cannot save at all: once the server
    holds a newer version, autosave stands down, because writing then would
    clobber it. Answering "done" from there is the same false success by
    another door, so the page refuses and names the state. The agent's remedy
    is the backend path, which writes the saved document directly.

    The write can also just fail: the connection drops, or the server rejects
    the document. Autosave reports that on the badge and keeps the edit for its
    next try, which is right for the customer watching the page. For the agent
    it read as a save that landed, so the page refuses that too, under its own
    code.

    @integration
    Scenario: A page that cannot save refuses the action instead of reporting success
      Given a page whose save was refused for a newer version
      When the agent dispatches a workbench action the browser handles
      Then the action is refused as out of date
      And the page is not changed

    @integration
    Scenario: A page that cannot save does not run the document it holds
      Given a page whose save was refused for a newer version
      When the agent dispatches a run
      Then the action is refused as out of date
      And no run is started

    @integration
    Scenario: A save that does not land is refused rather than reported as done
      Given a page whose save fails for a reason other than a newer version
      When the agent dispatches a workbench action the browser handles
      Then the action is refused as unsaved

    @integration
    Scenario: A save that does not land stops the run that would follow it
      Given a page whose save fails for a reason other than a newer version
      When the agent dispatches a run
      Then the action is refused as unsaved
      And no run is started

    @unit
    Scenario: A refused action tells the agent how to write anyway
      Given a page refused an action for a newer version
      When the agent reads the refusal
      Then it is told to apply the change to the saved evaluation instead

    @integration
    Scenario: An agent edit is on the server before the action reports success
      Given the agent dispatches a workbench action the browser handles
      When the handler has applied it to the page
      Then the action does not report success until the save is acknowledged
      And the version the page holds is the one the save returned

    @integration
    Scenario: A run waits for the page's own edits to be saved first
      Given the page holds an edit the agent has just made
      When the agent dispatches workbench.run
      Then the edit is saved before the run starts

    @integration
    Scenario: A run answers with the id of the run it started
      Given the page holds an edit the agent has just made
      When the agent dispatches workbench.run
      Then the answer carries the id of the run and says it is running
      And the answer does not wait for the run to finish

    @integration
    Scenario: Two saves never overlap
      Given a save is already in flight
      When another save is asked for
      Then it waits for the first, so neither is refused for the other's version

  Rule: The browser leg is proven end to end against a live stack

    Every scenario above pins one part of the channel with a mock on the other
    side of it. None of them proves the parts fit together on a real stack, and
    the parts are spread across a CLI, an HTTP route, Redis, an SSE stream, a
    browser store and an execution pipeline.

    The real workbench page closes that gap, opened in a headless browser
    (apps/ui/e2e/langy/workbench-page.ts). Its Langy panel follows the
    suite's conversation, claims through the same mutation, applies the same
    transforms to the same store, saves the same document, and starts runs
    through its own run buttons, so a suite with it attached exercises the leg
    the no-page suites can never reach.

    @e2e
    Scenario: A live conversation's actions are claimed and carried out by the open page
      Given a workbench page is attached to a running conversation
      When Langy dispatches workbench actions during the turn
      Then the page claims them and applies them to its own state
      And the result the agent reads says the browser carried them out

    @e2e
    Scenario: A run the open page starts covers the columns its comparisons depend on
      Given a comparison column judging two prompt columns that already have outputs
      When the page starts a run scoped to the comparison column alone
      Then every row of the comparison carries a verdict
      And no row says it is waiting on a column the run did not cover

    @e2e
    Scenario: One column re-run on its own still gets its comparison judged
      Given a comparison judging two prompt columns that already have outputs
      When the page starts a run scoped to one of those columns alone
      Then every row of the comparison carries a verdict
      And no row says it is waiting on the column that was not re-run

  Rule: The customer can read what the agent asked the page to do

    The actions a page accepts are told apart by what they do, and most carry
    no display name of their own. The card that lists them numbered the rows
    instead, so the customer read "UI action 1, UI action 2" and learned
    nothing about any of them.

    @unit
    Scenario: The listed actions read as what they do
      Given listed actions that say what they do and carry no display name
      When Langy shows the list
      Then each row reads as what that action does
      And no row reads as a numbered noun

    @unit
    Scenario: A listed action with a display name keeps it
      Given listed actions that carry a display name as well
      When Langy shows the list
      Then each row reads as its display name

  @unit
  Scenario: An action that arrives while its page is still mounting is held for that page
    Given the browser is on the page that owns the dispatched kind
    And the page has not registered its handlers yet
    When the action entry reaches it
    Then the page claims the action at once, so the server does not fall back to saved state
    And the handler runs as soon as the page registers it
    And the completion reports what the live page did

  @unit
  Scenario: A page that never finishes mounting reports it instead of leaving the agent waiting
    Given the browser is on the page that owns the dispatched kind
    And the page never registers a handler for it
    When the hold runs out
    Then the action completes as failed with the code "langy_ui_page_not_ready"

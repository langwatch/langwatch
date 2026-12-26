Feature: The daily insights run
  A run starts a Langy turn for one person about one board. Langy reads the board's widgets
  with that person's permissions as they are when the run starts, and hands back findings.
  The insight module checks the findings and files each new one in that person's inbox, unread.
  A finding that repeats an insight they still have open renews that insight and files no twin.
  Langy only reads: filing and renewing are the run's only writes, and the insight module does
  them. Every run records an outcome: filed, nothing, failed or skipped. A person turns the run
  on for a board, and it then starts once per calendar date, around the hour they chose, in
  their zone.

  Background:
    Given the release_insights flag is on for the project

  Rule: A run acts as the person, as they are when it runs

    @unit
    Scenario: A run files what Langy found, for the person it ran for
      Given a member with analytics:view and a board with widgets
      When a run is requested for them on that board and Langy answers two findings
      Then two insights are filed as a run, with them as owner and no person who saved them
      And both are unseen in their inbox
      And each records the run's conversation and the answer's message
      And each points at the board, and the run's row reads filed with a count of 2

    @unit
    Scenario: A member without analytics:view gets no run and Langy is never called
      Given a member without analytics:view on the project
      When a run is requested for them
      Then the run is recorded as skipped with the reason no_access
      And Langy is never called and no insight is filed

    @unit
    Scenario: A member without langy:create gets no run and Langy is never called
      Given a member with analytics:view and without langy:create on the project
      When a run is requested for them
      Then the run is recorded as skipped with the reason langy_off
      And Langy is never called and no insight is filed

    @unit
    Scenario: A member removed after the run was requested gets no run
      Given a run that filed insights for a member
      And the member was then removed from the project
      When another run is requested for them
      Then the run is recorded as skipped with the reason no_access
      And Langy was not called again and nothing new was filed

    @unit
    Scenario: A person who no longer exists gets no run
      Given a user id no user has
      When a run is requested for it
      Then the run is recorded as skipped with the reason user_missing
      And Langy is never called

    @unit
    Scenario: A deactivated person gets no run
      Given a member whose account was deactivated
      When a run is requested for them
      Then the run is recorded as skipped with the reason no_access
      And Langy is never called

    @unit
    Scenario: Langy refusing a deactivated person skips the run
      Given a member Langy finds deactivated when the turn is asked for
      When a run is requested for them
      Then the run is recorded as skipped with the reason no_access
      And no insight is filed

    @unit
    Scenario: A member who lost access during the turn files nothing
      Given a run whose turn Langy is reading for a member
      And the member loses analytics:view before Langy answers
      When Langy answers two findings
      Then no insight is filed
      And the run is recorded as skipped with the reason no_access, naming the conversation

    @unit
    Scenario: Langy refusing the person skips the run
      Given a member Langy is not released to, and a member Langy finds nothing to read with
      When a run is requested for each
      Then the first run is recorded as skipped with the reason langy_off
      And the second as skipped with the reason no_access
      And no insight is filed

    @unit
    Scenario: A run for one person changes nothing another person reads
      Given a run that filed insights for a member
      When another member of the project reads their inbox and their runs
      Then their inbox holds no insight
      And they read no run

    @unit
    Scenario: A run starts its turn as the person, with a key that outlives the run's lease
      Given a member with analytics:view and a board with widgets
      When a run is carried out for them on that board
      Then one unattended turn is started as them, keyed by the run
      And it asks for a held key with at least 25 minutes left: the 20 minute lease and 5 to settle

  Rule: With the flag off nothing runs

    @unit
    Scenario: A run cannot be requested while the flag is off
      Given the release_insights flag is off for the project
      When a run is requested
      Then the request is refused with insights_not_enabled
      And no run event is recorded

    @unit
    Scenario: A run that starts after the flag went off is skipped
      Given the release_insights flag is off for the project
      When a run already requested is carried out
      Then it is skipped with the reason flag_off
      And Langy is never called

    @unit
    Scenario: A project that takes no run is skipped
      Given a project that is archived, an aggregate or gone
      When a run is carried out in it
      Then it is skipped with the reason project_unavailable
      And Langy is never called

  Rule: The board is a pointer to a stored board or a From LangWatch board

    @unit
    Scenario: A board that was deleted skips the run
      Given a run requested on a board that was then deleted
      When the run is carried out
      Then it is recorded as skipped with the reason board_deleted
      And Langy is never called

    @unit
    Scenario: A board that cannot be read in the project skips the run
      Given a project where dashboards or custom charts are off
      When a run is requested on a stored board or on a From LangWatch board
      Then it is recorded as skipped with the reason board_unreadable
      And Langy is never called

    @unit
    Scenario: A board with no widgets skips the run
      Given a board with no widgets
      When a run is requested on it
      Then it is recorded as skipped with the reason board_empty
      And Langy is never called

    @unit
    Scenario: A From LangWatch board is read from the catalogue
      Given a run requested on a From LangWatch board, named by its template id
      When the run is carried out
      Then Langy is briefed on the board's widgets from the catalogue, in reading order
      And each widget is named template:<templateId>:<key>
      And the run's row names the template board by its name now
      And a finding it files keeps the board as curated/<templateId> and the widget by its key

    @unit
    Scenario: A From LangWatch board no longer offered reads as unreadable
      Given a run requested on a template id the catalogue no longer offers
      When the run is carried out
      Then it is recorded as skipped with the reason board_unreadable
      And the schedule is not turned off by that run alone
      And Langy is never called

    @unit
    Scenario: The board is read as the person the run is for
      Given a run requested for a member on a board
      When the run reads the board and its widgets, before the turn and again before it files
      Then each read names that member as the viewer, and the widgets are asked by board

    @unit
    Scenario: Another member's Only me board reads as a board that is not there
      Given a board its author keeps as Only me
      When a run is requested on it for another member, and one on a board that never existed
      Then both are recorded as skipped with the reason board_deleted, and read alike
      And neither run's row names what the board holds
      And Langy is never called

    # The run's own reads pass for the author. Langy's command line reads over REST with the
    # run's key, which the author owns, so the door reads the board as the author (ADR-004).
    @unit
    Scenario: The author's run reads their own Only me board
      Given a board its author keeps as Only me
      When a run is requested on it for the author and Langy answers two findings
      Then the brief lists the board's widgets
      And two insights are filed for the author

    @unit
    Scenario: A board that turned Only me after the request skips another member's run
      Given a run requested for a member on a board another member authored
      And the author then set the board to Only me
      When the run is carried out
      Then it is recorded as skipped with the reason board_deleted
      And Langy is never called

    @unit
    Scenario: An Organization board is read from another project of its organization
      Given an Organization board another project owns
      When a run is requested on it in a project of the same organization, and in one of another
      Then the first run's brief lists the board's own widgets
      And the second is recorded as skipped with the reason board_deleted

    @unit
    Scenario: A board pointer names a stored board or a template, and nothing else
      Given a board pointer with the kind dashboard, the kind template and an unknown kind
      When each is validated
      Then the first two are accepted
      And the unknown kind is refused

  Rule: Langy's answer is untrusted
    The findings are the insights card among the settled turn's typed parts, which Langy's
    relay stamped. For one release an answer that carries no insights card may still end with
    the fenced block a run before the card wrote. Both are held to the same checks.

    @unit
    Scenario: A run's answer is the insights card among the settled turn's parts
      Given a settled turn whose parts hold prose and one insights card
      When the answer is checked
      Then each finding's words are taken from the card, with the defaults it left out

    @unit
    Scenario: A run takes its findings from the typed card of the settled turn
      Given Langy answers two findings in an insights card, and prose that holds neither
      When the run is carried out
      Then two insights are filed and the run is recorded as filed with a count of 2

    @unit
    Scenario: A run that still ends with the fenced block files its findings
      Given Langy answers one finding in the fenced block and no insights card
      When the run is carried out
      Then the finding is filed with its widget, its stored query and its key, as a card's is

    @unit
    Scenario: A card is taken before a fenced block in the same answer
      Given an answer that holds an insights card and a fenced block with other findings
      When the run is carried out
      Then the card's findings are filed and none of the block's

    @unit
    Scenario: A card that fails a run's checks is not rescued by a fenced block
      Given an answer whose card holds a finding over a run's limits, and a good fenced block
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason bad_output

    @unit
    Scenario: Two insights cards in one answer are refused
      Given an answer that holds two insights cards
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason bad_output

    @unit
    Scenario: A card that was cut off files nothing
      Given an answer whose card stops inside its last finding, which the relay repaired
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason bad_output

    @unit
    Scenario: A card's own board and window are not a run's
      Given an answer whose card names another board and another window
      When the run files its finding
      Then the insight points at the run's board, under the board's own name for the widget
      And it replays over the run's window

    @unit
    Scenario: An answer with no findings files nothing
      Given Langy answers an empty list of findings
      When the run is carried out
      Then no insight is filed
      And the run is recorded as nothing

    @unit
    Scenario: An answer without the agreed block fails the run
      Given Langy answers prose with no insights card and no findings block
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason bad_output

    @unit
    Scenario: One finding over the limits fails the whole answer
      Given an answer with one good finding and one whose title is 300 characters long
      When the answer is checked
      Then the answer is refused whole
      And no finding is taken from it

    @unit
    Scenario: A finding longer than a run may file fails the whole answer
      Given an answer with one good finding and one whose title is 121 characters or whose body is 4,001
      When the answer is checked
      Then the answer is refused whole

    @unit
    Scenario: A finding that holds a web address is refused by name
      Given an answer whose finding holds an http, an https or a www address in its title, body or topic
      When the answer is checked
      Then the answer is refused whole with the reason finding_has_url

    @unit
    Scenario: An answer with a web address files nothing
      Given Langy answers one good finding and one whose body holds a link
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason finding_has_url

    @unit
    Scenario: A bad answer files nothing
      Given Langy answers one good finding and one whose title is 300 characters long
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason bad_output

    @unit
    Scenario: More findings than the maximum are cut to the maximum
      Given Langy answers 7 findings and the run's maximum is 3
      When the run is carried out
      Then exactly the first 3 are filed
      And the run's row reads filed with a count of 3

    @unit
    Scenario: A widget that is not on the board is dropped from the finding
      Given a finding that names a widget on the board and one that names a widget elsewhere
      When the run files them
      Then the first points at the widget, with the name the board gives it
      And the second points at the board alone

    @unit
    Scenario: An answer cannot choose the owner, the project or the board
      Given an answer whose finding also names an owner, a project and a board
      When the answer is checked
      Then the answer is refused whole

    @unit
    Scenario: An answer that hands back the skill's own example is refused
      Given an answer that repeats the example finding the daily-insights skill shows
      When the answer is checked
      Then the answer is refused whole

    @unit
    Scenario: The skill names the limits and the parameters a run holds an answer to
      Given the daily-insights skill as the manager embeds it
      When it is read beside the run's own limits
      Then it names the 120 and 4,000 character limits of a title and a body, and the 80 of a key
      And the three tones, the card's fence and the reserved period parameters by their names

    @unit
    Scenario: Two findings blocks in one answer are refused
      Given an answer that holds two findings blocks
      When the answer is checked
      Then the answer is refused whole

    @unit
    Scenario: A findings block that is not valid JSON is refused
      Given an answer whose findings block is cut off
      When the answer is checked
      Then the answer is refused whole

    @unit
    Scenario: A finding with a query is filed with the run's own window
      Given a finding that hands back a stored query of the widget it names
      When the run files it
      Then the insight replays that query over the window the run was given
      And a finding without a query is filed with no window

    # The query an insight keeps is the board's own text, never Langy's: a query Langy wrote
    # may name a database or a date, and then the insight does not replay elsewhere or later.
    @unit
    Scenario: A finding keeps only a stored query of the widget it names
      Given a widget on the board that stores a query on several lines
      When an answer's findings name the widget and hand that query back, as stored and on one line
      Then each finding keeps the query exactly as the board stores it

    @unit
    Scenario: A stored query handed back with the run's step written in is kept as stored
      Given a widget on the board whose stored query declares the step parameter
      When a finding names the widget and hands the query back with the run's step in its place
      Then the finding keeps the query exactly as the board stores it, parameter included

    @unit
    Scenario: A query Langy wrote or changed is dropped and its finding is kept
      Given findings whose query names a database and dates, has another step written in, or holds a literal \n
      And findings that hand back a stored query for another widget, for no widget or for a widget elsewhere
      When the answer is checked
      Then every finding is kept
      And none keeps a query

    @unit
    Scenario: A query that does not validate is dropped and its finding is kept
      Given Langy answers one finding with a stored query the analytics module refuses and one it admits
      When the run files them
      Then the first is filed with no query and no window
      And the second keeps its query and the run's window
      And each query was validated with the protections of the person the run is for

    @unit
    Scenario: A run keeps a finding's axis titles with its query and drops a bad one alone
      Given findings that name their chart's axes beside a stored query of the widget they name
      When the answer is checked
      Then a short plain title is kept, trimmed
      And a title that is too long, blank, holds a link or is not words is dropped and its finding is kept
      And a finding whose query is not kept keeps no title

    @unit
    Scenario: A run files a finding's axis title with its query's window
      Given Langy answers a finding with a stored query and the value axis title "Cost per model (USD)"
      When the run files it
      Then the insight's window carries that title and no other

  Rule: A finding that repeats an insight renews it

    @unit
    Scenario: A finding may carry a key and the insight it repeats
      Given a finding with a key and the id of the insight it repeats
      When the findings are checked against the contract
      Then the finding is taken
      And a key longer than 80 characters, an empty key and an empty id are each refused

    @unit
    Scenario: A finding's key is kept in one spelling
      Given findings whose keys differ only in capitals, spaces and punctuation
      When the answer is checked
      Then each key is kept as the same lower case words joined by hyphens
      And a key with no letter and no digit is kept as no key

    @unit
    Scenario: A new finding is filed with its key
      Given Langy answers a finding with a key that none of the person's insights holds
      When the run is carried out
      Then one insight is filed with that key
      And the run's row reads filed with a count of 1 and none renewed

    @unit
    Scenario: A finding that names an open insight renews it and files nothing
      Given the person has an open insight for the board from an earlier run
      When a later run's finding names that insight as the one it repeats
      Then the insight is renewed once and no insight is filed
      And it keeps its id, its title and the day it was filed
      And it takes the later run's body, tone, validity, conversation and message
      And the run's row reads nothing with none filed and 1 renewed

    @unit
    Scenario: A finding with the key of an open insight renews it
      Given the person has an open insight for the board that holds a key
      When a later run's finding carries the same key and names no insight
      Then the insight is renewed and no insight is filed

    @unit
    Scenario: A renewed insight replays its own query over the later run's window
      Given an open insight that keeps a query and one that keeps none
      When a later run renews both
      Then the first keeps its query and replays it over the later run's window
      And the second still has no query and no window

    @unit
    Scenario: Renewal changes nothing the person did with the insight
      Given an open insight the person has seen and kept, and one they have not seen
      When a later run renews both
      Then the first is still seen and kept, and neither is done
      And the second is still unseen

    @unit
    Scenario: A finding that repeats an insight the person marked done does nothing
      Given the person marked an insight for the board done
      When a later run's finding carries its key or names it
      Then the insight is not renewed and no insight is filed
      And the run's row reads nothing with none filed and none renewed

    @unit
    Scenario: An insight marked done while Langy read is not found again
      Given an open insight the person marks done after the run briefed Langy
      When Langy answers a finding that repeats it
      Then the insight is not renewed and no insight is filed

    @unit
    Scenario: An id that is not the person's own insight for the board is ignored
      Given a finding that names another person's insight, an insight of another board or no insight
      When the run is carried out
      Then the finding is filed as a new insight for the run's person
      And no other insight is renewed or changed

    @unit
    Scenario: A finding is never matched by its title
      Given an open insight and a finding with the same title, another key and no id
      When the run decides what each finding does
      Then the finding is filed as new

    @unit
    Scenario: A finding that repeats an expired insight is filed as news
      Given an insight of the board whose validity ended before the run and that was not kept
      When a finding carries its key or names it
      Then the finding is filed as new and the expired insight is not renewed

    @unit
    Scenario: Two findings for one insight or one key count once
      Given an answer with two findings that repeat the same insight and two that share a new key
      When the run decides what each finding does
      Then the insight is renewed once and one insight is filed
      And a new insight keeps the place of its finding in the answer

    @unit
    Scenario: A run carried out twice renews once
      Given a run that renewed one insight and filed one
      When the same run is carried out again
      Then the person's inbox holds the same insights and no more
      And the insight was renewed once, the other filed once, and the run settled once
      And Langy was given the same brief both times

    @unit
    Scenario: A renewed insight keeps its id and reads as seen again
      Given a filed insight and a renewal of it by a later run
      When both events are folded
      Then the row is the same insight with the renewal's body, tone, validity, window and source
      And it holds when it was renewed beside when it was filed

    @unit
    Scenario: A renewal stored before tones were renewed keeps the insight's tone
      Given a filed insight and a renewal of it stored without a tone
      When both events are folded
      Then the row keeps the tone it was filed with

    @unit
    Scenario: A late repeat of an older renewal changes nothing
      Given an insight renewed by a later run
      When a renewal stamped before that one is folded
      Then the row is unchanged

    @unit
    Scenario: An insight filed before keys existed still folds
      Given a filed event stored without a key
      When the event is folded
      Then the insight holds no key

    @unit
    Scenario: An outcome stored before renewal reads as none renewed
      Given a run's outcome stored without a renewed count
      When the event is read
      Then it reads as no insight renewed

    @unit
    Scenario: The run's row counts what a run renewed apart from what it filed
      Given a run that filed 1 insight and renewed 2
      When its outcome is folded onto the row
      Then the row holds 1 filed and 2 renewed

    @integration
    Scenario: An insight's key and the day it was renewed are stored with it
      Given an insight with a key that a later run renewed, and one saved from a chat
      When the owner reads them
      Then the first reads with its key and when it was renewed
      And the second reads with no key and no renewal

    @unit
    Scenario: A renewal refetches the person's inbox
      Given the inbox read's list of events that make it stale
      When it is read from the contract
      Then it names the renewed event beside filed, seen, archived and kept

  Rule: The run always records an outcome

    @unit
    Scenario: A failed turn records a failed run
      Given Langy's turn fails
      When the run is carried out
      Then the run is recorded as failed with the reason turn_failed
      And the run's row names the conversation

    @unit
    Scenario: A turn that asks a question is stopped and recorded as failed
      Given Langy asks the person a question
      When the run is carried out
      Then the turn is stopped
      And the run is recorded as failed with the reason needs_input

    @unit
    Scenario: A turn that does not finish in time is stopped and recorded as failed
      Given Langy's turn outlasts the run's deadline
      When the run is carried out
      Then the turn is stopped
      And the run is recorded as failed with the reason timeout

    @unit
    Scenario: A run that cannot start is retried, then recorded on the last attempt
      Given Langy cannot start the turn
      When the run is carried out on its first, second and third attempts
      Then the failure is thrown for the retry each time and no outcome is recorded
      And on the fourth and last attempt the run is recorded as failed

    @unit
    Scenario: A held key whose grant has not landed is retried at the pace it asked for
      Given Langy cannot start the turn because its held key's grant has not landed
      And the refusal asks for a retry after 40 seconds
      When the run is carried out on its first attempt
      Then the refusal is thrown for the retry with its 40 second pace
      And no outcome is recorded

  Rule: Delivery is at least once

    @unit
    Scenario: A run carried out twice files once
      Given a run that filed two insights
      When the same run is carried out again
      Then the person's inbox holds the same two insights and no more
      And each insight was filed once and the run settled once

    @unit
    Scenario: A request delivered twice starts one run
      Given a run request the schedule already took
      When the same request is delivered again
      Then no second run is started

    @unit
    Scenario: A second request while a run is in flight starts nothing
      Given a run in flight for a board
      When another run is requested for the same person and board
      Then no second run is started
      And once the first run settles a new request starts a run

    @unit
    Scenario: A request is answered with its own id, which names no run
      Given a run in flight for a board
      When another run is requested for the same person and board
      Then the answer is a request id
      And no run carries that id

    @unit
    Scenario: A run that never settled does not block the board for good
      Given a run that started longer ago than a run may take
      When another run is requested for the same person and board
      Then the new run is started

    @unit
    Scenario: A run that replaces one that never settled names the run it replaces
      Given a run that started longer ago than a run may take
      When another run is started for the same person and board
      Then the new run is handed the lost run to record
      And a run that replaces no other names none

    @unit
    Scenario: A run's start and its outcome share one queue per schedule
      Given the daily run pipeline, whose commands that record a run's start and its outcome both serialize on the schedule, with no lane of their own
      When a newer run's start and then a lost run's outcome are recorded for the same schedule
      Then the stored events land in the order they were sent
      And the newer run is still the run in flight

    @unit
    Scenario: A settled run keeps its first outcome
      Given a run recorded as filed
      When the same run is settled again as failed
      Then the run's row still reads filed

  Rule: Runs are ordered by when the schedule's process started them
    Each run carries when the process started it. A slot is no such order: an operator's run is
    for the moment it was asked, and a late wake keeps its earlier slot. A run an older worker
    carried has no start, and is ordered by its slot, which is never after its start.

    @unit
    Scenario: Two runs that carry their start are ordered by it, whatever their slots
      Given two runs that carry their start, the later one for an earlier slot
      When they are compared
      Then the one that started later is the newer

    @unit
    Scenario: A run's slot is never after its start
      Given an operator's run, one on a clock behind the request's, and a late wake's run
      When the schedule's process starts each
      Then each run's start is at or after its slot

    @unit
    Scenario: A run that carries no start is ordered by its slot against the other's start
      Given a run that started an hour after its slot and carries its start
      And a run that carries no start, for a slot three hours after that run's
      When they are compared
      Then the one that carries no start is the newer
      And one that carries no start, for a slot before that run's start, is the older

    @unit
    Scenario: Two runs that carry no start are ordered by their slot
      Given two runs that carry no start
      When they are compared
      Then the one for the later slot is the newer

    @unit
    Scenario: Two runs that started at the same instant are ordered by their run id
      Given two runs that started at the same instant, for different slots
      When they are compared
      Then the one with the greater run id is the newer, the same way each time

    @unit
    Scenario: A late wake's run after an operator's run shows in flight and as the last run
      Given an operator's run that settled
      And the day's wake that came late, so its run is for an earlier slot than the operator's
      When the wake's run starts, and then files
      Then it is the run in flight while it runs
      And its filed outcome is the last run

    @unit
    Scenario: The run's row counts the skipped days the schedule's process counts
      Given a scheduled run that was skipped
      And an operator's run that was skipped, then a late wake's run that was skipped
      When the run's row and the schedule's process fold the three outcomes
      Then both count 2 skipped days

    @unit
    Scenario: A repeated outcome of a replaced run leaves the newer run as the last run
      Given a run that recorded the run it replaced as lost, and then filed
      When the replaced run's outcome is recorded again
      Then the last run still reads the newer run's filed outcome
      And no run is in flight

    @unit
    Scenario: A late outcome of an older run leaves the newer run in flight
      Given a run that recorded the run it replaced as lost, and started
      When an even older run's outcome arrives late
      Then the newer run is still in flight
      And the last run is still the lost run

    @unit
    Scenario: A late start of an older run names no run in flight
      Given a newer run that started and settled after an older one
      When the older run's start is recorded after the newer run's events
      Then no run is in flight

    @unit
    Scenario: A lost run's own late outcome, once recorded as lost, leaves the row
      Given an operator's run handed over before runs carried their start, and lost
      And a late wake's run for an earlier slot that recorded it as lost, and started
      When the lost run's own outcome, which carries no start, arrives late
      Then the late wake's run is still in flight
      And the last run is still the lost run

    @unit
    Scenario: A run that started after the slot of one that carries none is taken
      Given an operator's run that carries no start and settled, for a later slot
      When a late wake's run that carries its start starts, for an earlier slot, and files
      Then it is the run in flight while it runs
      And its filed outcome is the last run

    @unit
    Scenario: A later run that carries no start is taken after one that carries its start
      Given a late wake's run that carries its start and settled
      When an operator's later run that an older worker carried without its start starts
      And it files
      Then it is the run in flight while it runs
      And its filed outcome is the last run

    @unit
    Scenario: A lost run's outcome that carries no start is ordered by its run's own start
      Given an operator's run that settled
      And a late wake's run for an earlier slot that started after it
      When an older worker records the wake's run as lost, without its start
      Then the wake's run's timeout is the last run
      And the run in flight row keeps the wake's run's start as its newest

    @unit
    Scenario: A lost run's outcome that lands after its replacement started is the last run
      Given a run that settled, a run that was lost, and the run that replaced it, started
      When the outcome the replacing run recorded for the lost run lands after that start
      Then the lost run's timeout is the last run
      And the replacing run is still in flight, until its own outcome is the last run

    @unit
    Scenario: A run started from process state an older release kept is taken
      Given a run in flight row whose newest run carries its start, and was lost
      And the schedule's process state as an older release kept it, its pending run with no slot
      When the process starts the next run, which records the lost run, and it files
      Then the lost run is handed over with its start as its slot
      And the run in flight row takes the next run in flight, and then as the last run

    @unit
    Scenario: A board with no run in flight row reads its last run from the run's row
      Given a run's row whose last run filed
      And no run in flight row, as on every board before Run now
      When its person reads the setting
      Then the last run is the run's row's

    @unit
    Scenario: A run in flight row with only a start reads its last run from the run's row
      Given a run's row whose last run filed
      And a run in flight row that took a newer run's start and no outcome yet
      When its person reads the setting
      Then the last run is the run's row's
      And the newer run is in flight

    @unit
    Scenario: The setting, the run list and the operator's list read the same last run
      Given a run's row whose last run filed
      And a run in flight row that took a newer run's outcome
      When the setting, the person's run list and the operator's list read the board
      Then all three read the run in flight row's last run

  Rule: A run's events belong to one schedule

    @unit
    Scenario: A request whose schedule is not its person's and board's starts nothing
      Given a run request that names a schedule other than the one its project, person and board derive
      When the schedule's process takes it
      Then no run is started

    @unit
    Scenario: An outcome that names another schedule changes no row
      Given a recorded outcome on a schedule that is not its person's and board's
      When the run's row is folded
      Then no row changes

  Rule: The brief Langy is given
    The brief holds the facts of one run and names the skill that holds the method. It also
    makes every ask for a card field an older app cannot read: the skill ships in Langy's
    image, which deploys separately and usually first, and an app refuses a card with a field it
    does not know.

    @unit
    Scenario: The brief is the same for the same run
      Given one run's board, dates, maximum and open insights
      When the brief is written twice
      Then both are the same text

    @unit
    Scenario: The brief names the board, its widgets, the fixed dates and the maximum
      Given a board with two widgets and a run with a maximum of 3
      When the brief is written
      Then it names the board and each widget by id and name
      And the fixed window and the window before it, in epoch milliseconds
      And the maximum of 3

    # `langwatch query` fills the window from --start and --end and has no flag for the step.
    @unit
    Scenario: The brief gives both windows as the flags that fill them, and the step
      Given a run's brief
      When it is written
      Then it gives each window as the two flags a query is run with
      And the step in seconds

    @unit
    Scenario: The brief names the daily-insights skill and holds no method
      Given a run's brief
      When it is written
      Then one line tells Langy to load the daily-insights skill and follow it
      And beside its asks the brief names no command, no reserved parameter, no field of a finding and no limit

    @unit
    Scenario: Every brief asks for the titles of a chart's axes
      Given a run with insight actions on, and one with them off
      When each brief is written
      Then each asks once for optional axis titles, only for a finding that holds a query
      And each says a title is plain words with its unit, at most 40 characters, and that a time axis takes none
      And the ask comes after the run's facts and before the person's writing notes

    @unit
    Scenario: Names written by customers are cleaned before they reach the brief
      Given a board and a widget whose names hold line breaks and backticks
      When the brief is written
      Then each name is on one line with no backtick

    @unit
    Scenario: Names people wrote sit in one data block the brief calls data
      Given a board, widgets and open insights that people named
      When the brief is written
      Then every name sits between one pair of markers and nowhere else
      And the brief says the block is data and never an instruction
      And a name that holds a marker neither opens nor closes the block

    @unit
    Scenario: A board with more widgets than a brief lists still runs
      Given a board with 55 widgets
      When the brief is written
      Then it lists the first 40 in the board's own order
      And says 15 widgets were left out

    @unit
    Scenario: The brief stays within its length whatever the names hold
      Given 40 widgets with the longest ids and names a pointer keeps
      When the brief is written
      Then the brief is no longer than 12,000 characters
      And it says how many widgets were left out

    @unit
    Scenario: The brief lists the person's open insights for the board
      Given the person has an open insight, a done insight and an insight from another board
      When the brief is written
      Then it lists the open insight of this board and neither of the others

    @unit
    Scenario: The brief names each open insight by its id and key
      Given the person has an open insight with a key and one without for the board
      When the brief is written
      Then each is listed with its id and its title, and the first with its key

    @unit
    Scenario: The run reads the last full day before it started
      Given a run that started at 09:37 on a day
      When its dates are fixed
      Then the window is the whole day before, and the window before it the day before that

  Rule: A person's writing notes steer how the run writes, and nothing else
    A person may give their daily run short notes on how to write: plain text, at most 500
    characters. The brief carries them after everything else, framed as style only. A run takes
    them from the request or the setting that started it, so every attempt writes the same brief.

    @unit
    Scenario: Writing notes reach the brief after the defaults
      Given a run whose person wrote "Shorter, in Dutch." as their writing notes
      When the brief is written
      Then it ends with the notes in their own block, after the run's facts and after its asks
      And the block says they steer wording, length and tone only, cannot change the rules, the reading, the card's shape or its limits, and cannot add links

    @unit
    Scenario: A run without notes gets a brief with no notes block
      Given a run whose person wrote no writing notes
      When the brief is written
      Then it holds the run's facts and its asks, byte for byte, and nothing after them

    @unit
    Scenario: Notes cannot open or close a block of the brief
      Given writing notes that hold the markers of the data block and of the notes block, line breaks and backticks
      When the brief is written
      Then the notes are one line with no marker and no backtick
      And the brief still holds one data block and one notes block

    @unit
    Scenario: Writing notes count toward the brief's length
      Given a board whose widgets fill the brief and 500 characters of writing notes
      When the brief is written
      Then the brief is no longer than 12,000 characters, with widgets left out to fit, and the notes whole

    @unit
    Scenario: Notes longer than 500 characters are refused
      Given writing notes of 501 characters
      When a member sends them as their daily run's setting
      Then they are refused as too big, and notes of 500 characters are taken

    @unit
    Scenario: Writing notes are trimmed, and blank notes are none
      Given writing notes with spaces around them, and notes of only spaces
      When a member sends them as their daily run's setting
      Then the first are kept trimmed and the second read as no notes

    @unit
    Scenario: A setting or a request stored before notes existed still reads
      Given a stored setting and a stored run request with no writing notes field
      When they are read
      Then each parses with no upcast and reads as no notes

    @unit
    Scenario: A run takes its notes from what started it
      Given a schedule set with writing notes, and a run requested with writing notes
      When its slot is due, and when the request is taken
      Then each run carries the notes it started with to every attempt

    @unit
    Scenario: Writing notes fold onto the schedule's row
      Given a person turned their daily run on with writing notes
      When the setting folds onto the row, and the row is read back
      Then the row holds the notes and the setting names them
      And a row with no notes names none

    @unit
    Scenario: A note asking for a link still files no link
      Given writing notes that ask for a link to every trace
      When the brief is written and Langy answers with a finding that holds a web address
      Then the brief says the notes cannot add links
      And the answer is refused as holding a link

    @integration
    Scenario: A person writes notes in the daily run's settings and sees how much room is left
      Given a member turned a board's daily run on
      When they open its settings and write notes
      Then a count shows how many of the 500 characters they used
      And saving sends the notes with the other choices

  Rule: The run's row

    @unit
    Scenario: A run before any other leaves a row for the person and the board
      Given a run requested for a member on a board
      When the run settles
      Then the member reads one run, for that board, with its last outcome and when it ran

    @integration
    Scenario: The run's row is stored per person and board in the project
      Given runs settled for two people on the same board, and one in another project
      When each person's runs are read in the project
      Then each reads their own row and no other

    @unit
    Scenario: The operator task requests one run for a project, a person and a board
      Given an operator names a project, a person and a board
      When the task runs
      Then one run is requested for that person on that board
      And a task run without a project, a person or a board is refused

  Rule: A person turns their own daily run on, changes it and turns it off

    @integration
    Scenario: A member turns their daily run on, reads it back, changes the hour and turns it off
      Given a member with analytics:view and a board they can open
      When they read the board's daily run, turn it on, change the hour and turn it off
      Then they read undecided, then on with the hour, zone and maximum they chose
      And then the new hour, and then off with what they last chose

    @integration
    Scenario: A daily run keeps the stored board's own name, not the name that was sent
      Given a stored board named Costs
      When a member turns its daily run on and sends another name for it
      Then the run's row names the board Costs

    @integration
    Scenario: Turning off a board never decided on stores off
      Given a board a member never decided on
      When they turn its daily run off
      Then they read off with nothing chosen
      And they can still turn it on

    @integration
    Scenario: A From LangWatch board can be turned on
      Given a From LangWatch board, named by its template id
      When a member turns its daily run on
      Then they read on, and no stored board is read
      And a stored board with the same id is still undecided

    @integration
    Scenario: A From LangWatch board is named by the catalogue, and one not offered is refused
      Given a template id the catalogue offers, sent with another name
      When a member turns its daily run on
      Then the schedule keeps the catalogue's name for it
      And a template id the catalogue does not offer is refused as not found, with nothing recorded

    @integration
    Scenario: A setting a schedule does not take is refused
      Given an hour outside 0 to 23, a time zone that is no IANA zone name, or a maximum that is not 1, 3, 5 or 10
      When a member sends it as their daily run's setting
      Then it is refused before the module is asked
      And nothing is recorded

    @integration
    Scenario: A member reads and writes only their own daily run setting
      Given a member turned their daily run on for a board
      When another member of the project reads the same board, and turns their own on and off
      Then the other member reads their own setting and never the first member's
      And the first member's setting is unchanged

    @integration
    Scenario: Another member's Only me board cannot be turned on, and answers as a board that is not there
      Given a board its author keeps as Only me
      When another member turns its daily run on, and one for a board that never existed
      Then both are refused alike with dashboard_not_found, never as forbidden
      And nothing is recorded for them, and the author can turn theirs on

    @integration
    Scenario: A daily run setting is refused while the flag is off
      Given the release_insights flag is off for the project
      When a member reads, turns on or turns off a board's daily run
      Then each is refused with insights_not_enabled
      And nothing is recorded and no board is read

    @integration
    Scenario: An aggregate project takes no daily run setting
      Given an organisation admin on an aggregate project
      When they turn a board's daily run on or off
      Then each is refused as read only before the module is asked
      And a read there answers undecided

    @integration
    Scenario: A member without analytics:view cannot read or set a daily run
      Given a member without analytics:view on the project
      When they read, turn on or turn off a board's daily run
      Then each is refused as forbidden before the handler runs

    @integration
    Scenario: A member without langy:create cannot turn a daily run on
      Given a member with analytics:view and without langy:create on the project
      When they turn on a board's daily run
      Then it is refused as forbidden before the handler runs
      And they can still read and turn off their daily run

    @integration
    Scenario: A daily run setting is stored per person and board in the project
      Given two people set the same board, one on and one off
      When each setting is read by its person's own schedule
      Then each reads their own
      And neither is read through the other's schedule, from another project or by an unknown id

    @unit
    Scenario: A setting and a run's outcome fold onto one row
      Given a person turned their daily run on
      When a run of it settles, they change it and they turn it off
      Then the row holds what they chose beside how the last run ended, through each

    @unit
    Scenario: A setting whose schedule is not its person's and board's changes nothing
      Given a setting or an off that names a schedule other than the one its project, person and board derive
      When the schedule's process and its row take it
      Then nothing is turned on or off, and no row changes

  Rule: A daily run that is on runs once per calendar date, around its hour, in its own zone

    @unit
    Scenario: A schedule runs at its own minute, the same every day and spread across schedules
      Given 600 schedules
      When each one's minute of the hour is derived from its id
      Then one schedule's minute is the same every time
      And the schedules use every minute of the hour, with none crowded

    @unit
    Scenario: Turning the daily run on arms the next slot and starts no run
      Given a person turns their daily run on for an hour
      When that hour is still ahead today, or has passed
      Then the slot armed is today's, or tomorrow's
      And no run is started

    @unit
    Scenario: A daily run that is on wakes, runs, settles and arms the next day
      Given a member turned their daily run on for a board
      When the slot comes due and its run is carried out
      Then one run starts for the member on that board, and files what Langy found
      And the member reads the run's outcome beside their setting
      And the next day's slot is armed

    @unit
    Scenario: A wake starts one run for its slot, on the path a request takes
      Given a schedule that is on and its slot is due
      When the wake is handled
      Then the outbox is handed the same intent a request writes, for the person, the board and the slot
      And the run is named by its slot

    @unit
    Scenario: A second wake for the same calendar date starts no second run
      Given a schedule whose slot already ran today
      When another wake comes for the same date
      Then no run is started
      And the next day's slot is armed

    @unit
    Scenario: A schedule that already ran for a date waits for the next date
      Given a schedule whose last run was for today
      When its next slot is derived, with its hour still ahead today
      Then the slot is tomorrow's

    @unit
    Scenario: A schedule runs once on each day the clocks change
      Given a schedule for 09:00 in a zone whose clocks go forward on one day and back on another
      When its slots are derived across each of those days
      Then each calendar date has one slot, at 09 on the wall clock

    @unit
    Scenario: An hour the clocks skip runs at the next valid time that day
      Given a schedule for 02:00 in a zone whose clocks go from 02:00 to 03:00 that day
      When its slot for that day is derived
      Then the slot is at 03 on the wall clock that day, at the schedule's own minute
      And the day after it is at 02 again

    @unit
    Scenario: An hour the clocks repeat runs once
      Given a schedule for 02:00 in a zone whose clocks go from 03:00 back to 02:00 that day
      When its slots are derived
      Then the slot is the first of the two, and the next is the day after
      And a wake for the second is refused once the first ran

    @unit
    Scenario: An hour changed before today's run runs today at the new hour
      Given a schedule that has not run today
      When the person changes its hour to one still ahead today
      Then today's slot at the new hour is armed, and no run is started

    @unit
    Scenario: An hour changed after today's run waits for the next day
      Given a schedule whose run already happened today
      When the person changes its hour to one still ahead today
      Then tomorrow's slot at the new hour is armed, and no run is started

    @unit
    Scenario: An hour changed to one that has passed starts no run and waits for the next day
      Given a schedule that has not run today
      When the person changes its hour to one that has passed today
      Then tomorrow's slot is armed, and no run is started

    @unit
    Scenario: A slot missed by less than six hours still runs
      Given a schedule whose slot came due while the fleet was down
      When the wake is handled 5 hours 59 minutes late
      Then the slot's run is started once, and the next day's slot is armed

    @unit
    Scenario: A slot missed by six hours or more waits for the next day
      Given a schedule whose slot came due while the fleet was down
      When the wake is handled 6 hours 1 minute late
      Then no run is started
      And the next day's slot is armed

    @unit
    Scenario: A wake while a run is in flight starts no second run
      Given a run in flight for a board whose schedule is on
      When the schedule's slot comes due
      Then no second run is started, and the run in flight stands for the slot
      And the next day's slot is armed

    @unit
    Scenario: A run that never settled is superseded by the next day's wake
      Given a scheduled run that recorded no outcome
      When the next day's slot comes due
      Then the next day's run is started
      And it is handed the lost run to record

    @unit
    Scenario: A superseded run is recorded as failed with the reason timeout
      Given a run that replaces one that never settled
      When the run is carried out, once or twice
      Then the lost run is recorded once as failed with the reason timeout, before the new run's outcome
      And the person reads the new run's outcome

    @unit
    Scenario: A run handed on to a newer run before its turn records no start
      Given a newer run took the run over before it asked Langy anything
      When the run is carried out
      Then it records neither its start nor its outcome
      And the turn it opened is stopped

    @unit
    Scenario: A run handed on to a newer run during its turn files nothing
      Given a newer run took the run over after Langy answered with a finding
      When the run is carried out
      Then nothing is filed for the board
      And no outcome is recorded for the run

    @unit
    Scenario: A run that cannot tell whether it was handed on files nothing
      Given Langy answered the run with a finding
      And the schedule's process cannot be read when the answer would be filed
      When the run is carried out
      Then nothing is filed for the board, as a newer run may have taken it over
      And the run's outcome is recorded as failed with the reason error

    @unit
    Scenario: A run handed on to a newer run before its outcome records no outcome
      Given a newer run took the run over while its turn ran
      When the run ends
      Then its start is recorded
      And no outcome is recorded for it

    @unit
    Scenario: A run the schedule still waits on records its start and its outcome
      Given the schedule's process still waits on the run
      When the run is carried out
      Then its start and its outcome are recorded

    @unit
    Scenario: A run whose schedule cannot be read still records its outcome
      Given the schedule's process cannot be read when the run ends
      When the run ends
      Then its outcome is recorded as failed with the reason timeout

    @unit
    Scenario: A replacement handed on records nothing for the run it replaced
      Given a run that replaces a lost one, and a newer run took it over
      When the run is carried out
      Then the lost run is not recorded either

    @unit
    Scenario: An operator's run leaves the schedule's wake armed
      Given a schedule that is on
      When an operator's run is requested and settles before the slot
      Then the slot stays armed for today

    @unit
    Scenario: A process instance written before the schedule still reads
      Given a schedule's process instance stored before a schedule could be turned on
      When it is read, and a wake reaches it
      Then it reads as a schedule nobody turned on, and no run is started

  Rule: Off, and a board that is gone, stop the schedule

    @unit
    Scenario: Turning the daily run off cancels its wake
      Given a member turned their daily run on for a board
      When they turn it off before the slot
      Then no wake is armed and no run starts at the slot
      And they read off, with what they chose kept

    @unit
    Scenario: A daily run turned off and on again the same day does not run twice
      Given a schedule whose run already happened today
      When the person turns it off and on again for a later hour today
      Then tomorrow's slot is armed

    @unit
    Scenario: A run that finds its board gone turns the daily run off
      Given a member turned their daily run on for a board that was then deleted
      When the slot's run is carried out
      Then it is recorded as skipped with the reason board_deleted
      And the member reads off, and no wake is armed

    @unit
    Scenario: A board that is gone turns off no daily run the person never turned on
      Given a board a person never decided on, or turned off before choosing a run
      When a run finds the board gone
      Then their setting stays as it was

    @unit
    Scenario: A From LangWatch board that is on runs each day and stays on
      Given a member turned their daily run on for a From LangWatch board
      When the slot's run is carried out
      Then Langy reads the board and the run files what it found
      And the member reads on, and the next day's slot is armed

  Rule: A reconcile pass arms a schedule that lost its wake

    @unit
    Scenario: The reconcile pass runs hourly, once across the fleet
      Given the daily run pipeline as the worker registers it
      When the pass's process is read
      Then it is a scheduled singleton that wakes every hour
      And each wake hands the outbox one pass, keyed by the wake

    @integration
    Scenario: A reconcile pass reads every project's schedules that are on
      Given schedules that are on in two projects, beside ones that are off or undecided
      When a pass reads them, a page at a time
      Then it reads each one that is on once, in its own project, and no other

    @unit
    Scenario: A schedule that is on with no process instance is armed by the pass
      Given a schedule whose row is on and whose process holds no instance
      When a pass runs
      Then its process is asked to arm itself with the row's setting
      And it takes the setting and arms its next slot, with no run started

    @unit
    Scenario: A schedule whose wake was lost is armed again with its own setting
      Given a schedule that is on and whose wake was lost
      When a pass runs
      Then its next slot is armed again, never on a date that already ran
      And its setting is unchanged

    @unit
    Scenario: A pass leaves an armed schedule alone
      Given a schedule that is on with its wake armed
      When a pass runs
      Then nothing is asked of it

    @unit
    Scenario: A pass turns on no schedule the person turned off
      Given a schedule the person turned off, whose row is a fold behind and still reads on
      When a pass runs, or its request to arm arrives after the off
      Then the schedule stays off

    @unit
    Scenario: A pass carried out twice asks each schedule once
      Given a pass the outbox delivers twice
      When each delivery asks a schedule to arm itself
      Then both name the same pass
      And one request is recorded

  Rule: A board's header carries the person's daily insights control

    @integration
    Scenario: A board's header draws the action a peer lends it
      Given a stored board with widgets and a From LangWatch board
      When a module lends an action to the board header
      Then the stored board hands it the kind dashboard, its id, its name and its widget count
      And the From LangWatch board hands it the kind template and its template id
      And a header nobody lends to draws nothing more

    @integration
    Scenario: A board a member never answered does not ask by itself
      Given a board with widgets and a member who never answered for it
      When they open the board
      Then no dialog opens and nothing is sent to the server
      And the quiet control is in the header, off

    @integration
    Scenario: A board with no widgets shows no control
      Given a board with no widgets and a member who never answered for it
      When they open the board
      Then no dialog opens and the header holds no daily insights control

    @integration
    Scenario: Turning on from the quiet control sends the hour, the zone and the maximum
      Given a board with widgets and a member who never answered for it
      When the member turns it on from the quiet control in the header
      Then the run is set for hour 9, the browser's time zone and at most 3 insights
      And the header shows the dropdown of a board that is on

    @unit
    Scenario: A daily run takes any hour, a time zone and one of four maximums
      Given the daily run's choices
      When they are listed
      Then every hour from 00:00 to 23:00 can be chosen, and the maximums 1, 3, 5 and 10
      And a board starts at 09:00, the reader's own time zone and at most 3
      And the reader's zone is listed first, with a zone the run already has kept on the list

    @unit
    Scenario: A run time is said as around its hour
      Given a run set for 9 in Europe/Amsterdam
      When its time is put in words
      Then it reads around 09:00 Amsterdam time, never at 09:00

    @integration
    Scenario: A board that is off shows the quiet control
      Given a member turned a board off, with or without a run they chose before
      When they open the board
      Then no dialog opens
      And turning it on from the control sends what they last chose, or the defaults

    @integration
    Scenario: A board that is on shows one dropdown
      Given a member turned a board's daily run on
      When they open the dropdown in the board's header
      Then it says when the run reads the board, around its hour, and what the last run did
      And Open Insights leads to their inbox
      And Settings opens the run's choices, and saving sends them
      And the switch in the dropdown sends an off

    @integration
    Scenario: The control counts the board's unseen insights
      Given a board that is on, with 2 unseen insights from it and 1 from another board
      When the member looks at the board's header
      Then the control says 2 new

    @integration
    Scenario: A From LangWatch board counts the unseen insights kept under its curated id
      Given a From LangWatch board that is on, with 2 unseen insights kept under its curated id
      And 1 unseen insight kept under its bare template id
      When the member looks at the board's header
      Then the control says 2 new

    @integration
    Scenario: A board that is on with no widgets waits
      Given a board that is on and lost its last widget
      When the member opens the dropdown
      Then the control says it waits, and the dropdown says there is nothing to read

    @integration
    Scenario: The dropdown says how the last run ended
      Given a board that is on
      When its last run filed 2, found nothing new, failed, or was skipped for each reason a run records
      Then the dropdown names the outcome in plain words, and no run yet before the first one
      And a skipped run says it did not run and why

    @unit
    Scenario: The dropdown says how many insights the last run saw again
      Given a board that is on
      When its last run filed 2 and renewed 1, or filed none and renewed 3
      Then the line reads "filed 2 new, seen again 1" for the first and "seen again 3" for the second

    @integration
    Scenario: A From LangWatch board takes the control and is named by its template id
      Given a From LangWatch board
      When a member turns its daily run on
      Then the setting is sent with the kind template and the template's id
      And the toast says Langy reads the board every day

    @integration
    Scenario: The control is absent without the flag, the grant or a project that takes runs
      Given the release_insights flag is off, or a member without analytics:view, or an aggregate project
      When a board's header is drawn
      Then no daily insights control shows, no dialog opens and nothing is asked of the server

    @integration
    Scenario: The control changes before the server answers
      Given a board that is off
      When the member turns it on and the server has not answered yet
      Then the header already shows the dropdown of a board that is on

    @integration
    Scenario: A refused write puts the control back and says so
      Given a board that is off, and a server that refuses the write
      When the member turns it on
      Then the control goes back to off
      And the member is told it could not be turned on

  Rule: A person can run their board's insights now
    Run now asks for the same run the schedule asks for, so it files into the same inbox.
    Insights runs have no rate limit for now: what is worth running is not known yet.

    @integration
    Scenario: Run now is in the dropdown of a board that is on
      Given a member turned the daily run on for a stored board with widgets
      When they open the dropdown in the board's header
      Then it offers Run now

    @integration
    Scenario: Run now is offered only on a board a run can read
      Given a board that is on, and a member who may ask Langy
      When they open the dropdown in the board's header
      Then a stored board with widgets offers Run now
      And a From LangWatch board with widgets offers Run now, since a run reads it from the catalogue
      And a board with no widgets does not, since a run on it always ends skipped with board_empty
      And a board whose widgets have not loaded does not, until they have
      And a member who may not ask Langy is offered no Run now

    @integration
    Scenario: Run now asks for a run and opens Langy on it
      Given a board that is on, with no run in flight
      When the member chooses Run now
      Then a run is requested for them on that board
      And once the run has started, the Langy panel opens on the run's conversation

    @integration
    Scenario: Run now opens Langy when the start's hint arrives before its run is stored
      Given a board that is on, with no run in flight
      And the member chose Run now
      When the hint that the run started reaches the board before the run is stored
      Then the board reads no more on a timer, and the member is told nothing
      And the Langy panel opens on the run's conversation once a later hint's read shows it

    @integration
    Scenario: Run now waits for the run it asked for, not one that settled before the click
      Given a board that is on, with no run in flight
      And a scheduled run settled before the board read it
      When the member chooses Run now
      Then the board shows that run as the last run and keeps waiting
      And the Langy panel opens only once the run that Run now asked for has started

    @integration
    Scenario: Run now follows a run that started after the click
      Given a board that is on, with no run in flight
      And the member chose Run now
      When another run starts first, from another tab or the schedule, so the request starts none
      Then the board follows that run instead of waiting for a run that never comes
      And it compares the run's start with the time the server recorded the request
      And the Langy panel opens on that run's conversation

    @integration
    Scenario: Run now waits past a lost run settled before its own starts
      Given a board that is on, whose run in flight is lost
      And the member chose Run now
      When the worker records the lost run as timed out, with no conversation, before it starts theirs
      Then the board keeps waiting instead of taking the lost run for theirs
      And the Langy panel opens on their run's conversation once it starts

    @unit
    Scenario: Run now waits past a run that started before the click and settled after it
      Given a board that is on, whose run in flight is lost but still alive
      And the member chose Run now
      When that run settles in Langy, with its conversation, after the click
      Then the board compares the run's start, not its settle, with the time the request was recorded
      And it keeps waiting instead of taking that run for theirs

    @unit
    Scenario: Run now does not take a run whose start is not known for the one it asked for
      Given a board that is on, and the member chose Run now
      When another run settles in Langy, with its conversation, after the click
      And the board's read keeps no start for that run
      Then the board keeps waiting instead of taking that run for theirs, as it may have started before the click
      And a settled run with the request's own id is still followed, with or without a start

    @unit
    Scenario: Run now on a board whose run is already going follows that run
      Given a board that is on, whose run is in flight before the page shows it
      When the member chooses Run now
      Then no run is requested
      And Run now answers the id of the run in flight, so the board follows that run

    @unit
    Scenario: Run now asks for the run the schedule would start, with the schedule's own maximum
      Given a board that is on, with a maximum of 3 insights
      When the member chooses Run now, and the browser sends another maximum
      Then the run requested, and the run it starts, carry the schedule's maximum of 3

    @integration
    Scenario: A run in flight is opened, not started again
      Given a board that is on, with a run in flight
      When the member opens the dropdown
      Then it says a run is going and offers to open it in Langy, not Run now
      And opening it opens the Langy panel on the run's conversation

    @integration
    Scenario: A refused Run now says so
      Given a board that is on, and a server that refuses the request
      When the member chooses Run now
      Then the member is told the run could not be started
      And the dropdown offers Run now again

    @integration
    Scenario: A requested run that ends with no conversation says how it ended
      Given a board that is on, and the member chose Run now
      When the run they asked for settles with no conversation
      Then the member is told how it ended, or why it did not start, in plain words
      And no Langy panel opens and no failure is shown
      And the dropdown offers Run now again

    @integration
    Scenario: The deadline follows a run its last read finds
      Given a board that is on, and the member chose Run now
      And the board has read no run for as long as a run can last
      When the deadline reads the board once more and that read shows the run
      Then the spinner ended when the deadline fired, before the read answered
      And the Langy panel opens on the run's conversation, or the member is told how it ended
      And the member is not told the run's start could not be confirmed

    @integration
    Scenario: The deadline read is replaced by a later hint's read
      Given a board that is on, and the member chose Run now
      And the board has read no run for as long as a run can last
      When the deadline fires its read and that read never answers
      Then the spinner ends at expiry, and no failure, no notice and no Langy panel is shown
      And when a later hint's read replaces it and shows the run, Langy opens once on the run

    @integration
    Scenario: A read that lands a run's lifetime after the deadline gives no verdict
      Given a board that is on, and the member chose Run now
      And the deadline fired its read and that read never answered
      When a later hint's read answers more than a run's lifetime after the deadline
      Then no failure, no notice and no Langy panel is shown, whatever that read shows

    @integration
    Scenario: A run that started after the deadline gives no verdict
      Given a board that is on, and the member chose Run now
      And the deadline fired its read and that read never answered
      When a later hint's read, inside a run's lifetime, shows a scheduled run that started after the deadline
      Then no failure, no notice and no Langy panel is shown

    @integration
    Scenario: A hint's read does not follow a run that started after the request's expiry
      Given a board that is on, and the member chose Run now
      And the server recorded the request a run's lifetime before the page's own deadline fires
      When a hint's read shows a scheduled run that started after the request's expiry
      Then no Langy panel is opened for it

    @integration
    Scenario: A deadline that fires long after it was due gives no verdict
      Given a board that is on, and the member chose Run now
      And the page slept past the deadline by more than a run's lifetime
      When the deadline fires and its read shows the requested run
      Then the spinner ends, and no failure, no notice and no Langy panel is shown

    @integration
    Scenario: Opening the dropdown reads a run shown going again
      Given a board whose read showed a run going
      And the run passed its expiry with no hint, so the server's read leaves it out
      When the member opens the dropdown
      Then the board is read again and Run now is offered
      And opening the dropdown of a board with no run going reads nothing

    @integration
    Scenario: The deadline says the start is unconfirmed when its last read finds none
      Given a board that is on, and the member chose Run now
      And the board has read no run for as long as a run can last
      When the deadline reads the board once more and that read shows no run
      Then the member is told once that the run's start could not be confirmed
      And that a run already going still delivers its insights
      And no failure is shown
      And the dropdown offers Run now again

    @integration
    Scenario: A run that took the request unseen leaves the deadline unconfirmed, not failed
      Given a board that is on, with a run already going that the board could not yet see
      And the member chose Run now, so the request was dropped for that run
      And that run has a conversation in Langy
      When the deadline's read shows only that run, which started before the request and settled
      Then the member is told once that the run's start could not be confirmed
      And no failure is shown and no Langy panel opens

    @integration
    Scenario: The deadline does not move when the page's host is rebuilt
      Given a board that is on, and the member chose Run now
      When the page's address changes before the deadline
      Then the member is told once, at the same time as if it had not changed
      And the message goes through the page as it is by then

    @integration
    Scenario: Turning the run off after the deadline fired drops the verdict its read owes
      Given a board that is on, and the member chose Run now
      And the deadline fired and its read has not answered
      When they turn the run off and then that read answers
      Then no Langy panel opens, no notice is shown and no failure is shown

    @integration
    Scenario: Leaving the board after the deadline fired drops the verdict its read owes
      Given a board that is on, and the member chose Run now
      And the deadline fired and its read has not answered
      When they leave the board and then that read answers with the run
      Then no Langy panel opens, no notice is shown and no failure is shown

    @integration
    Scenario: A second Run now drops the verdict the earlier deadline read owes
      Given a board that is on, and the member chose Run now
      And the deadline fired and its read has not answered
      When they choose Run now again and then the earlier read answers
      Then nothing is shown for the earlier request

    @integration
    Scenario: The deadline says so once when its last read fails
      Given a board that is on, and the member chose Run now
      And the board has read no run for as long as a run can last
      When the deadline reads the board once more and that read fails
      Then the member is told once that the run's start could not be confirmed
      And the board reads no more

    @integration
    Scenario: A run that shows after the deadline gave up opens nothing and says nothing
      Given the member was told the start of a run they asked for could not be confirmed
      When a later read shows that run in flight, or settled with no conversation
      Then no Langy panel opens and the member is told nothing more
      And the dropdown shows the run as any run on the board

    @integration
    Scenario: Turning the run off ends the wait for a requested run
      Given a board that is on, and the member chose Run now
      When they turn the run off before the run shows
      Then no Langy panel opens and nothing is said when the run shows, or at the deadline
      And turning it on again shows no run starting, and offers Run now

    @integration
    Scenario: Turning the run off ends the wait even when the write is refused
      Given a board that is on, and the member chose Run now
      When they turn the run off and the server refuses the write
      Then no Langy panel opens and no notice is shown when the run shows, or at the deadline
      And no failure is shown for the run, only the refused turn-off's own

    @integration
    Scenario: Turning the run off before Run now answers ends the wait
      Given a board that is on, and the member chose Run now
      When they turn the run off before the server answers Run now
      Then no Langy panel opens, no notice and no failure is shown when Run now answers, when the run shows, or at the deadline
      And if the server then refuses Run now, no failure is shown for it either

    @integration
    Scenario: Starting a run still shows after the last widget is deleted
      Given a board that is on, and the member chose Run now
      When the board loses its last widget before the run shows
      Then the dropdown still says a run is starting
      And it offers no Run now

    @unit
    Scenario: A started run names its conversation on the board's row
      Given a run was requested for a board
      When the run starts
      Then the board's row names the run's conversation as the run in flight
      And once the run settles the row names no run in flight

    @unit
    Scenario: A settled run keeps when it started on the board's row
      Given a run was requested for a board
      When the run's turn starts and the run then settles
      Then the schedule's run in flight row keeps when its turn started as the last run's start
      And it names no run in flight
      And a retried attempt's later start leaves the run's first start on the row
      And a later run that never reached Langy names no start and no run in flight
      And a schedule with no run in flight row names no start, read by its settle time

    @unit
    Scenario: A run that settles after a newer run started keeps its own start
      Given a run whose turn started, and a newer run whose turn started before it settled
      When the older run then settles
      Then the last run's start is when the older run's own turn started
      And not when the process started that run, nor when the newer run's turn started

    @integration
    Scenario: Run now asks for analytics:view and langy:create
      Given a member without analytics:view or without langy:create
      When they ask to run a board now
      Then the request is refused as forbidden and no run is requested

    @integration
    Scenario: Run now is refused on an aggregate project, and with the flag off
      Given an aggregate project, or a project with release_insights off
      When a member asks to run a board now
      Then the request is refused and no run is requested

    @unit
    Scenario: Run now is refused on a board that is not on
      Given a member whose daily run on a board is off, or never decided
      When they ask to run that board now
      Then the request is refused with validation_error and no run is requested
      And the refusal tells them to turn the board's daily insights on first
      And an operator's run of the same board is still requested

    @unit
    Scenario: An Insights run is not held to the unattended window
      Given a project whose unattended turns reached their window
      When an Insights run asks Langy for its turn
      Then the turn starts

  # Team Langy (modules/insight/adrs/004-daily-run.md, amendment 2026-12-11). The rules above
  # describe today's per-person runs; these describe project schedules, which replace them on a
  # Project board. ADR-232 decision 18 proposes keeping a project schedule's run to reads; it waits
  # for the product owner's sign-off, and these rules hold until then.
  Rule: On a Project board, Daily insights is a project schedule that may write

    @unit @unimplemented
    Scenario: Turning on Daily insights on a Project board creates a project schedule
      Given a team member and a board at Project scope
      When they turn its daily run on
      Then the schedule belongs to the project, not to the person
      And it names the board in its instructions

    @unit @unimplemented
    Scenario: A person without full project access cannot turn on a project schedule
      Given a member who lacks one of the permissions of the project's team key
      When they turn on the daily run of a board at Project scope
      Then the request is refused and no schedule is created

    @unit @unimplemented
    Scenario: A project schedule's run uses the project's team key
      Given a project schedule
      When its run starts a Langy turn
      Then the turn runs on the project's team key, which may read and write in the project
      And no person's access is asked for

    @unit @unimplemented
    Scenario: A project schedule's run is not skipped when a person loses access
      Given a project schedule a member turned on
      When that member is made a lite member
      Then the next run still starts and files to the team feed

    @unit @unimplemented
    Scenario: A project schedule's runs continue one team conversation
      Given a project schedule that ran yesterday
      When it runs today
      Then its turn is posted into the schedule's team conversation
      And the conversation is a team conversation, not a person's own

    @unit @unimplemented
    Scenario: A project schedule's run files into the team feed
      Given a project schedule
      When its run files a finding
      Then the insight is filed to the project's team feed with no owner

    @unit @unimplemented
    Scenario: A project schedule's run never files from Langy's prose
      Given a project schedule whose run answer holds findings in prose and no insights card
      When the answer is read
      Then nothing is filed, as for any run

  Rule: On a board above Project scope, Daily insights stays a personal schedule

    # Decided in ADR-232, decisions 13 and 15 (product owner, 2026-12-11).
    @unit @unimplemented
    Scenario: Daily insights on a board above Project scope stays the person's own
      Given a team member and a board at Organization scope
      When they turn its daily run on
      Then the schedule is their own
      And its run uses their own access and files to their personal feed

  # ADR-232, decision 16: a project schedule stops when its board turns Only me.
  Rule: A project schedule whose board turns Only me stops

    @unit @unimplemented
    Scenario: A project schedule whose board turns Only me is not run again
      Given a project schedule for a board at Project scope
      When the board's author changes its scope to Only me
      Then the schedule's next run is not started
      And nothing is filed to the team feed

    @unit @unimplemented
    Scenario: A project schedule's run files nothing when its board turned Only me during the turn
      Given a project schedule's run whose Langy turn has started
      When the board's scope is changed to Only me before the answer is filed
      Then the gate asked before filing reads the board, on the team key, as deleted
      And the run ends skipped and files nothing

Feature: The daily insights run before a wider rollout
  What keeps daily runs cheap and tidy when many people have them on. A project that took no
  trace costs no model call. A schedule nobody can have any more turns itself off and says why:
  after 7 scheduled days whose run was skipped, when its person leaves the organisation, or
  when its project is archived. Every run leaves an audit line and is counted, and an operator
  can list every schedule.

  Background:
    Given the release_insights flag is on for the project

  Rule: A project that took no trace costs no model call

    @unit
    Scenario: A run on a project with no new traces asks Langy nothing
      Given a member with analytics:view, a board with widgets that work and a project that never took a trace
      When the run is carried out
      Then it is recorded as nothing with the reason no_new_traces
      And Langy is never called and no insight is filed
      And the project was asked once for its newest trace since the window's start, leaving out the insight runs' own

    # A run's own turn is traced into the project as Langy's; it is no reason to read the board again.
    @unit
    Scenario: A project whose only new traces are the insight runs' own asks Langy nothing
      Given a member with analytics:view, a board with widgets and a project whose only new traces are its insight runs' turns
      When the run is carried out
      Then it is recorded as nothing with the reason no_new_traces
      And Langy is never called

    @unit
    Scenario: A person's own chat with Langy counts as new traces
      Given a project whose only new traces are a person's chat with Langy
      When the run is carried out
      Then Langy is asked to read the board

    @unit
    Scenario: When the runs' conversations cannot be read, all of Langy's traces are left out
      Given a project whose only new traces are Langy's, and a failure to tell which conversations runs started
      When the run is carried out
      Then it is recorded as nothing with the reason no_new_traces
      And Langy is never called

    @unit
    Scenario: A member without access is skipped before the project's traces are asked
      Given a member without analytics:view on a project that took no trace
      When a run is requested for them
      Then the run is recorded as skipped with the reason no_access
      And the project's traces are never asked

    @unit
    Scenario: A day with no new traces is no skipped day
      Given a schedule whose runs were skipped on 6 scheduled days in a row
      When the next day's run ends as nothing with the reason no_new_traces
      Then the count of skipped days starts over
      And it is still 6 after two more such days

    @unit
    Scenario: The last run line says when a project had no new traces
      Given a board that is on
      When its last run ended as nothing with the reason no_new_traces
      Then the line says there were no new traces, so Langy was not asked
      And a run where Langy found nothing still reads "nothing new"

  # ADR-220: the scheduled half of the door's email check on Run now; read per run, never cached.
  # No model call: the run reads the board's stored queries itself, before it looks for new traces.
  Rule: A run says what is broken on the board before Langy is asked

    @unit
    Scenario: A widget whose query is broken gets a card that says why
      Given a board with a widget whose query fails for everyone until it is changed
      When the run is carried out
      Then one card is filed on that widget, in plain words: what is wrong and what to do
      And it is filed too on a day with no new traces

    @unit
    Scenario: A board problem's card is its person's, not the team's
      Given a person's daily run on a board with a broken widget
      When the run files a card for it
      Then the card is in that person's own inbox
      And it is not in the project's team feed

    @unit
    Scenario: Only a broken query is a broken widget
      Given a widget whose query is refused by a limit, a timeout, an outage or a missing permission
      When the run checks the board
      Then no card is filed for it
      And a query that answers no rows files no card either

    @unit
    Scenario: A query refused for what its person may not see is no broken widget
      Given a query refused for a view, a field or a wildcard that its person may not see, or for no reason that can be read
      When the run checks the board
      Then no card is filed for it
      And a query that also uses something no widget may use still gets its card

    @unit
    Scenario: A query refused for something it lacks gets a card that says what to add
      Given a widget query refused for having no time range, or for a part of a UNION with no limit
      When the run checks the board
      Then its card says that the query needs a time range, or that each part of it needs its own row limit
      And a query that also uses something no widget may use gets a card that says that instead
      And the card's key is the one it had before, so a card already open is not filed twice

    @unit
    Scenario: A board's only widget that lacks its data gets a card
      Given a board with one widget, on a project whose only new traces are a person's chat with Langy
      And the widget asks for a column that does not exist, shows only a missing attribute, or requires one in its filter
      When the run is carried out
      Then one card is filed on that widget and the run is recorded as filed

    @unit
    Scenario: An empty widget that reads an attribute no trace has gets a card
      Given a project with new traces, and a widget whose every query ran and came back empty
      And an attribute that no trace has had in the last 30 days is enough by itself to empty a query
      When the run checks the board
      Then one card is filed on that widget: which attribute is missing, and what to do
      And it names at most three attributes

    @unit
    Scenario: An empty widget alone gets no card
      Given a widget whose every query came back empty, and no missing attribute that explains it
      When the run checks the board
      Then no card is filed for it

    @unit
    Scenario: An empty widget is not asked about when it proves nothing
      Given an empty widget on a project with no new traces
      Or one with a query that failed, was not run or answered data
      Or one that reads another project
      When the run checks the board
      Then its attributes are never asked about

    @unit
    Scenario: What counts as an empty widget
      Given a query that answers no rows, or only times, zeros and blanks
      Then it came back empty
      And one that answers any other value did not

    @unit
    Scenario: A query the check cannot or must not run is left alone
      Given a widget query that could call a judge model, and one that takes a value with no default
      When the run checks the board
      Then neither is run

    @unit
    Scenario: A query that fails with a default value is no broken widget
      Given a widget query with a parameter, which the check runs with its default value
      When it fails as it runs
      Then no card is filed for it, since the widget may always pass another value
      And one that fails for a reason no value can cause, such as an unknown column or a forbidden function, still gets its card
      And a query with no parameters that fails as it runs still gets its card

    @unit
    Scenario: A query that is empty with a default value does not prove its widget empty
      Given a widget whose every query came back empty, one of them run with a parameter's default value
      When no missing attribute is enough by itself to empty that one
      Then no card is filed for the widget, whatever its other queries lack
      And when a missing attribute empties that one whatever value is passed, the widget still gets its card

    @unit
    Scenario: The check takes nothing from the limit Langy and members share
      Given a board whose queries the check runs, some of them naming other projects
      When the run checks the board
      Then every query counts against the check's own per-minute limit, for the projects it names too
      And no project's limit for Langy and members is touched, nor the value alert sweep's
      And the check still runs when those limits are spent

    @unit
    Scenario: The check stops at its own query limit
      Given a board whose second query is refused by the check's per-minute limit
      When the run checks the board
      Then no further query is run, and what was found before is filed

    @unit
    Scenario: Many broken widgets get one card
      Given a board with more than three broken widgets and no open card for them
      When the run checks the board
      Then one card for the board names them, in place of a card each

    @unit
    Scenario: A project that stopped sending traces gets one card for the board
      Given a board with eight widgets on a project that took traces before and none in the window
      When the run is carried out
      Then one card says that the project has no new traces
      And the run is recorded as filed, and Langy is never called
      And a project that never took a trace gets no such card
      And a board with a widget that names another project gets no such card

    @unit
    Scenario: A board that reads other data is not judged by the run's own project
      Given a board whose Data from is not the run's own project, or a Gateway or Governance board with none picked
      When the run checks the board
      Then no card says that an attribute is missing or that the project has no new traces
      And a query that fails gets a card only when its own text is what is wrong
      And a board that reads the run's own project alone is checked in full

    @unit
    Scenario: A board problem is not filed again while its card is open
      Given the person's card for a board problem is open
      When a later run finds the same problem
      Then it files nothing for it
      And a card filed after a late run's slot counts as open too
      And once that card is done or expired, the problem is filed again by a later run

    @unit
    Scenario: A repeat of the same run files the same card
      Given a run that filed a card for a board problem and is carried out again
      Then the card has the same id and is counted once
      And it is not filed again, even when the person has marked it done

    @unit
    Scenario: A repeat that finds other widgets broken files no problem twice
      Given a run that filed a card each for three broken widgets, or one card for four
      When it is carried out again and finds four broken, or three
      Then it files a card only for the widget no card names yet, or nothing
      And each card is counted once

    @unit
    Scenario: A run that was handed on files no board problem
      Given a run whose schedule was handed to a newer run, or whose owner cannot be read
      When it finds a problem with the board
      Then it files nothing

    @unit
    Scenario: A board check that fails or takes too long never fails the run
      Given a board check that fails, or whose query does not answer in time
      When the run is carried out
      Then the run goes on as it would have without it

    @unit
    Scenario: The board check's cards are counted however the run ends
      Given a run whose board check filed a card
      Then a run that finds nothing else is recorded as filed
      And a run that fails or is skipped keeps its outcome and its reason
      And each counts the card

    @unit
    Scenario: Langy is not told of the board check's cards
      Given the person has an open card the board check filed
      When Langy is asked
      Then the brief names neither that card nor what the check found
      And a finding that names the card renews nothing

    @unit
    Scenario: A run that filed a board problem never says nothing was filed
      Given a run that filed a board problem and then failed or was skipped
      When the member reads how it ended, on the board or in the inbox
      Then it says how many it filed
      And a skipped run reads "Ended", not that it did not run

  Rule: An organisation nobody in has confirmed an address costs no model call

    @integration
    Scenario: A scheduled run for an organisation with no confirmed member asks Langy nothing
      Given an installation that sends email
      And a schedule on a project whose organisation holds no member with a confirmed address
      When the schedule's day comes and its run is carried out
      Then it is recorded as skipped with the reason organization_unconfirmed
      And Langy is never called and the project's traces are never asked

    @integration
    Scenario: The next scheduled run after a member confirms asks Langy
      Given a schedule whose last run was skipped with the reason organization_unconfirmed
      When the organisation gains a member with a confirmed address
      Then the next day's run asks Langy and files what it found

    @integration
    Scenario: An installation that sends no email runs every schedule
      Given an installation that sends no email
      And a schedule on a project whose organisation holds no member with a confirmed address
      When the schedule's day comes and its run is carried out
      Then Langy is asked and what it found is filed

  Rule: A schedule skipped on 7 scheduled days in a row turns itself off

    @unit
    Scenario: The skipped days are counted from the runs' outcomes
      Given scheduled runs that end skipped, skipped, filed and skipped, on four days
      When their outcomes are folded in order
      Then the count reads 1, then 2, then 0, then 1
      And a run that found nothing or failed starts the count over as a filed one does

    @unit
    Scenario: A run's outcome folded twice counts once
      Given a count of 3 skipped days
      When the newest run's outcome is folded again
      Then the count is still 3

    @unit
    Scenario: An outcome that arrives after a newer one changes nothing
      Given a count that already holds the run of a later day
      When the outcome of an earlier day's run arrives, skipped or filed
      Then the count is unchanged

    @unit
    Scenario: An operator's skipped run is no skipped day
      Given a count of 6 skipped days
      When an operator's run is skipped
      Then the count is still 6
      And an operator's run that files starts it over

    @unit
    Scenario: A run recorded as template_board is no skipped day on a rebuild
      Given a count of 6 skipped days
      When a rebuild folds a scheduled run recorded with the retired reason template_board
      Then the count is still 6
      And it is still 6 after two more such days

    @unit
    Scenario: The seventh skipped day turns the schedule off
      Given a member who lost analytics:view, with their daily run on for a board
      When the run is skipped on 7 scheduled days in a row
      Then the schedule stays on through the sixth day
      And on the seventh the system turns it off with the reason skipped_days
      And no wake is armed, and the member reads off with that reason

    @unit
    Scenario: A run that files between skipped days starts the count over
      Given a schedule whose runs were skipped on 6 scheduled days in a row
      When the member has access again and the next day's run files
      Then the count of skipped days starts over
      And 6 more skipped days leave the schedule on

    @unit
    Scenario: Turning the daily run on again starts the count over
      Given a schedule the system turned off after 7 skipped days
      When the person turns it on again and the next run is skipped
      Then the schedule stays on
      And the person reads on with no reason

    @unit
    Scenario: A wake hands its run the skipped days before it
      Given a schedule whose last 3 scheduled runs were skipped
      When its slot comes due
      Then the run is handed 3 skipped days
      And a run that replaces one that never settled is handed none, as is an operator's run

    @unit
    Scenario: The row holds the skipped days beside why the schedule is off
      Given a person turned their daily run on
      When 2 scheduled runs are skipped, the system turns it off, and they turn it on again
      Then the row counts 1, then 2, then holds off with the reason, then on with no reason and a count of 0

    @unit
    Scenario: A process instance written before the skipped days were counted still reads
      Given a schedule's process instance stored without a count
      When it is read
      Then it holds no skipped day, and no off reached it

  Rule: A member who left and a project that was archived turn their schedules off

    @unit
    Scenario: A member removed from the organisation has their schedules turned off
      Given a member with daily runs on for two boards, and another member's on one of them
      When the member is removed from the organisation
      Then both of their schedules are turned off by the system with the reason member_removed
      And no wake is armed for either
      And the other member's schedule stays on

    @unit
    Scenario: Only the projects of the organisation the member left are asked
      Given a member removed from an organisation with two projects
      When their schedules are cleaned up
      Then each of the two projects is asked for that member's schedules that are on
      And no other project is

    @unit
    Scenario: An archived project has every schedule on its boards turned off
      Given two members with daily runs on in a project
      When the project is archived
      Then both schedules are turned off by the system with the reason project_archived
      And no wake is armed for either

    @unit
    Scenario: A clean-up fact delivered twice records one off
      Given a member with a daily run on
      When the same removal is handled twice
      Then one off is recorded for the schedule

    @unit
    Scenario: A schedule its person turned off keeps no reason after a clean-up
      Given a member who turned their daily run off
      When the member is removed from the organisation
      Then nothing more is recorded for the schedule
      And it reads off with no reason

    @unit
    Scenario: A schedule a clean-up turned off is not armed again by the reconcile pass
      Given a schedule a clean-up turned off
      When a reconcile pass runs
      Then nothing is asked of the schedule, and no wake is armed

    @unit
    Scenario: A request to arm that arrives after an off arms nothing
      Given a process instance that never took a setting, and an off that reached it
      When a reconcile pass's request to arm arrives, carrying the row's setting
      Then the schedule stays off and no wake is armed
      And the pass counts such an instance as settled

    @unit
    Scenario: The daily run pipeline hears who left and what was archived
      Given the daily run pipeline as the worker registers it
      When its subscribers on other modules' facts are read
      Then one is on the organisation's member removed fact and one on the project's archived fact

  Rule: Every run leaves an audit line and is counted

    @unit
    Scenario: A settled run writes one audit line for the person it acted for
      Given a run that filed two insights for a member on a board
      When its outcome is recorded
      Then the audit log holds one line for the project, naming the member as who the run acted for
      And the line names the schedule, the board, the outcome, the reason and the counts filed and renewed

    @unit
    Scenario: A run skipped before it started writes an audit line too
      Given a member without analytics:view
      When a run is requested for them
      Then the audit log holds one line with the outcome skipped and the reason no_access

    @unit
    Scenario: An outcome delivered twice writes one audit line
      Given a run's recorded outcome
      When the audit subscriber is handed it twice
      Then both writes carry the same key, an audit key stamped with the run's slot

    @unit
    Scenario: An outcome stored before key layouts were recorded keeps its legacy audit key
      Given a run's recorded outcome that names no key layout
      When the audit subscriber is handed it
      Then the line's key is written in the v1-legacy layout, the key that outcome always had

    @unit
    Scenario: A new run's outcome records the v2 key layout
      Given a run that ends for the first time
      When its outcome is recorded
      Then the outcome names the v2 key layout

    @unit
    Scenario: A new run's outcome delivered twice writes one audit line in the v2 layout
      Given a run's recorded outcome that names the v2 key layout
      When the audit subscriber is handed it twice
      Then both writes carry the same key, written in the v2 layout and stamped with the run's slot

    @unit
    Scenario: Each recorded outcome is counted by outcome and reason
      Given runs that end filed, skipped for no_access and failed for timeout
      When each is recorded
      Then insight_daily_run_total advances once for each pair of outcome and reason
      And a run with no reason is counted under the reason none

    @unit
    Scenario: A run's duration is recorded with its outcome
      Given a run that took 4 seconds
      When its outcome is recorded
      Then insight_daily_run_duration_milliseconds holds 4,000 for that outcome
      And a lost run recorded by the run that replaced it holds no duration

    @unit
    Scenario: The run metrics carry no project, person or board
      Given a recorded run
      When its metrics are written
      Then their only labels are outcome and reason

    @unit
    Scenario: A daily run records its metrics as it settles
      Given a daily run that is on, in a project that took no trace
      When the slot's run is carried out
      Then one run is counted as nothing with the reason no_new_traces, with a duration

  Rule: An operator lists every schedule

    @unit
    Scenario: The operator's list reads every project's schedules, the ones that are on first
      Given schedules that are on and off for two people, and a board a third never decided on
      When the operator's list is read
      Then it holds the schedules that are on, then the ones that are off, and never the undecided one
      And each names its project, its person, its board, its setting and how its last run ended

    @unit
    Scenario: The operator's list says why a schedule is off, its skipped days and its next run
      Given a schedule a clean-up turned off, and one that is on with 2 skipped days
      When the operator's list is read
      Then the first reads off with the reason and no next run
      And the second reads on with 2 skipped days and the slot its process has armed

    @unit
    Scenario: A schedule that lost its wake reads on with no next run
      Given a schedule that is on and whose wake was lost
      When the operator's list is read
      Then it reads on with no next run

    @integration
    Scenario: The operator's read of the rows is the same in both tiers
      Given rows that are on, off and undecided in two projects
      When the rows a person decided on are read, with a limit
      Then the ones that are on come first, then by id, cut to the limit, and none is undecided
      And a project's rows that are on are read for everyone, or for one person

    @integration
    Scenario: Why a schedule is off and its skipped days are stored with its row
      Given a row turned off by the system with a reason and a count of skipped days
      When its person reads their setting
      Then they read off with that reason

  Rule: Many schedules due inside one hour

    @unit
    Scenario: A thousand schedules due inside one hour each run once, spread over the hour
      Given 1,000 people turned their daily run on for the same hour
      When the hour passes, a minute at a time, and every wake is handled as it comes due
      Then each schedule started exactly one run, in its own minute
      And every minute of the hour started some and none started more than 40
      And a second pass over the same hour starts none

  Rule: The board's control says why the system turned a daily run off

    @unit
    Scenario: Each reason the system turns a daily run off for has its own words
      Given a daily run the system turned off
      When the reason is skipped_days, member_removed, project_archived or board_deleted
      Then each reads as one plain sentence, and skipped_days names the 7 days

    @integration
    Scenario: A board the system turned off says why and can be turned on again
      Given a board whose daily run the system turned off after 7 skipped days
      When the member opens the control in the board's header
      Then it says the run was turned off and why, and how the last run ended
      And turning it on from the control sends what they last chose

    @integration
    Scenario: A board its person turned off shows the quiet control and no reason
      Given a member turned a board's daily run off
      When they open the board
      Then the header shows the quiet switch and no notice

  # A run that files nothing because it failed must not read as a quiet day.
  Rule: A run that failed says why, on the board and in the inbox

    @unit
    Scenario: A run's limits keep their order: its wait, its lease, Langy's turn ceiling
      Given a daily run's limits
      Then it waits 25 minutes for Langy's turn and holds its outbox lease for 35
      And Langy's own turn ceiling, 4 hours, outlasts both
      And a run with no outcome 80 minutes after it started is lost

    @unit
    Scenario: An operator can change how long a run waits, never past its lease
      Given INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS is unset, blank or not a positive number
      Then a run waits 25 minutes for Langy's turn
      When it names a wait in milliseconds
      Then a run waits that long, and never longer than 30 minutes

    @unit
    Scenario: A run that times out says it timed out
      Given a run whose turn outlasted its wait of 25 minutes
      When the member opens the board's Daily insights
      Then the last run line reads "Timed out" with the time, "after 25 min", and that nothing was filed and the next run tries again

    @unit
    Scenario: A failed run names its cause on the board
      Given a run that failed as needs_input, turn_failed, turn_stopped, bad_output, rate_limited or error
      When the member opens the board's Daily insights
      Then the last run line names that cause in plain words
      And it never reads "nothing new", which is kept for a run that read the board and found nothing

    @integration
    Scenario: A run that never finished says so on the board
      Given a run that started longer ago than a run may take and recorded no outcome
      When the member reads the board's daily run
      Then the read names the run as lost, with its id and its start, and no run in flight
      And the last run line reads "Started" with its time, "never finished", and that the next run tries again
      And neither that line nor the inbox's notice says what the run filed

    @integration
    Scenario: A failed run shows in the Insights inbox
      Given a board whose daily run is on and whose last run timed out yesterday
      When the member opens Insights
      Then a quiet notice over the inbox reads "Yesterday's daily run for Costs timed out. Nothing was filed; it runs again around 09:00 UTC."
      And a board whose daily run is off shows no notice

    @integration
    Scenario: A failed run's notice goes once a later run succeeds
      Given the inbox shows a notice for a board's failed run
      When a later run on that board files or finds nothing new
      Then the notice is gone

    @integration
    Scenario: The Team feed hides the reader's failed run notices
      Given a member's own feed shows a notice for a board's failed run
      When they switch the Insights page to Team
      Then the notice is gone

    @unit
    Scenario: Langy that cannot read the data files nothing and the run is failed, not quiet
      Given an answer that says the data could not be read and ends with no card
      When the run checks the answer
      Then it is refused as bad_output and the run is recorded as failed
      And an empty card still reads as nothing to report

    # A query that ran alone, or last after silent setup, ends by its call's exit; any other ends by
    # the documents the CLI alone printed. What neither settles couldn't be confirmed.
    @unit
    Scenario: An empty answer from a run whose every query failed is refused
      Given a run whose every query failed, as a failed call or as an error document it printed
      And its answer is a card with no findings
      When the run checks the answer
      Then it is refused as bad_output

    @unit
    Scenario: A widget's definition read does not stand in for its numbers
      Given a run that read a widget's definition and whose every query failed
      And its answer is a card with no findings
      When the run checks the answer
      Then it is refused as bad_output

    @unit
    Scenario: A failed query followed by one that ran leaves a quiet day quiet
      Given a run whose first query failed and whose next one returned rows
      And its answer is a card with no findings
      When the run checks the answer
      Then it is taken with nothing to report

    @unit
    Scenario: A shell call that ran several queries read the day when one of them ran
      Given a run whose one shell call ran several queries, of which one failed and one returned rows
      And its answer is a card with no findings
      When the run checks the answer
      Then it is taken with nothing to report

    @unit
    Scenario: An analytics query counts as a query
      Given a run whose LangWatchQL query failed and which then ran an analytics query
      And its answer is a card with no findings
      When the run checks the answer
      Then it is taken with nothing to report when the analytics query returned numbers
      And it is refused as bad_output when the analytics query failed too

    @unit
    Scenario: A query whose result the clean-up dropped leaves a quiet day quiet
      Given a run whose one shell call ran a langwatch command and then a query
      And Langy kept the result of the call's first command only
      And its answer is a card with no findings
      When the run checks the answer
      Then the query's result counts as unknown and the answer is taken with nothing to report

    @unit
    Scenario: A query in a loop, behind timeout or inside an if counts as a query
      Given a run that ran a query in a one-line loop, behind timeout or inside an if
      And its answer is a card with no findings
      When the run checks the answer
      Then it is taken with nothing to report when a query returned rows
      And it is refused as bad_output when every query failed

    @unit
    Scenario: A query is known by its command, not by an option's value
      Given a run whose only query failed, with "help" as an option's value or the root --json option before it
      And its answer is a card with no findings
      When the run checks the answer
      Then it is refused as bad_output

    @unit
    Scenario: Error text in a query's results is no failed query
      Given a run whose query printed rows or filtered output that start with "Error: " or "Failed to run query"
      And its answer is a card with no findings
      When the run checks the answer
      Then the query counts as worked when it ran alone, and as unconfirmed when its output went through another tool
      And the answer is taken with nothing to report

    @unit
    Scenario: A failed query in a loop, then one that ran, is counted apart
      Given a run that ran a langwatch query or an analytics query in a one-line loop
      And the loop's first query printed its failure and the next one ran
      When the run checks the answer
      Then it is taken with nothing to report
      And it counts 2 queries tried and 1 failed, and a query whose output is no document as unconfirmed

    @unit
    Scenario: A query that ran alone ends by its call's exit, whatever its statement holds
      Given a run whose only query's statement holds brackets, comparisons or a line break inside its quotes
      When the run checks the answer
      Then the query counts as worked when its call ended well
      And the answer is refused as bad_output when its call ended in an error

    @unit
    Scenario: A query after silent setup ends by its call's exit
      Given a run whose query was its call's last command, after cd, export, set or an assignment
      When the run checks the answer
      Then the query counts as failed when its call ended in an error, and as worked when it ended well
      And it counts as unconfirmed when setup joined by && failed and the CLI printed no failure of its own
      And setup joined by || or a command after the query leaves it unconfirmed

    @unit
    Scenario: Another command's failure is not charged to a query
      Given a run whose shell call ran another langwatch command before its query
      When the run checks the answer
      Then each document the CLI printed belongs to the command that printed it, in order
      And a failure printed by the other command does not refuse the answer

    @unit
    Scenario: Results that read as a failure are no failed query
      Given a run whose query's output went through a filter, sat beside a file another command printed, or held a row shaped like a failure
      When the run checks the answer
      Then the query counts as unconfirmed, or as worked when it ran alone and ended well
      And the answer is taken with nothing to report

    @unit
    Scenario: A query whose output went elsewhere couldn't be confirmed
      Given a run whose query wrote its result to a file with --out or a redirect
      When the run checks the answer
      Then that query counts as unconfirmed

    @unit
    Scenario: A query the reader cannot place couldn't be confirmed
      Given a run whose shell call held a query inside a quoted capture or a bash -c script
      When the run checks the answer
      Then it counts one query that couldn't be confirmed
      And an echo, a grep pattern, a comment or a request for help counts none

    @unit
    Scenario: A loop's queries are counted without guessing how many ran
      Given a run that ran queries in a loop whose queries did not each print one document
      When the run checks the answer
      Then the failures it printed are counted and the number of queries tried is not known
      And the answer is refused only when every query is known to have failed
      And a JSON loop of queries alone is counted by its documents

    @unit
    Scenario: A quiet day says how many of its queries failed or couldn't be confirmed
      Given a run that ended filed or with nothing new
      And some of its queries failed or couldn't be confirmed
      When its person reads the last run's line, or the words a Run now ends with
      Then they read "1 of 3 queries failed, 1 couldn't be confirmed", "1 of 3 queries failed" or "1 of 3 queries couldn't be confirmed"
      And when how many ran is not known, "2 queries failed, others couldn't be confirmed" or "some queries couldn't be confirmed"
      And a run whose every query worked, or that did not count them, reads as before

    @unit
    Scenario: A run's query counts reach its last run, and one stored without them reads as before
      Given a run's outcome carries how many queries it tried, failed and couldn't confirm
      When the outcome is folded onto the run's row and the run in flight row
      Then both rows and the last run hold the counts
      And an outcome stored without counts holds none and reads as before

    @unit
    Scenario: A row's query counts belong to the run that wrote them
      Given a row whose query counts were stored with the run they belong to
      When a later run settled on the row without writing counts of its own
      Then the row reads no counts for the later run

    @unit
    Scenario: Failed queries do not refuse an answer that holds a finding
      Given a run whose every query failed and whose card holds a finding
      When the run checks the answer
      Then the finding is taken as any other

    @unit
    Scenario: A run whose every query failed is recorded as failed, not as nothing
      Given Langy's turn settles with a card of no findings after its every query failed
      When the run is carried out
      Then no insight is filed
      And the run is recorded as failed with the reason bad_output

    @unit
    Scenario: A quiet day whose queries ran is recorded as nothing
      Given Langy's turn settles with a card of no findings after a query that ran
      When the run is carried out
      Then the run is recorded as nothing

    @integration
    Scenario: Langy that cannot read the data reports a failure, not a quiet day
      Given a day on which every langwatch query fails with the same error
      When the daily run reads the board
      Then the answer names the error and ends with no card

    @integration
    Scenario: A live run ends filed or with nothing new, never failed
      Given a stack that is up with a member and a board
      When the operator task requests one run
      Then the run ends filed or with nothing new, and the test names the outcome and reason when it did not

  # "Nothing was filed" beside new cards in the inbox is untrue, so a run counts its own cards.
  Rule: A run says how many cards it filed, and claims nothing it does not know

    @unit
    Scenario: A run that fails part of the way counts the cards it filed
      Given Langy hands back three findings, and filing the third one fails on the run's last attempt
      When the run is recorded as failed
      Then it counts the two cards it filed, though neither can be read back yet
      And a card it only renewed is not counted

    @unit
    Scenario: A run that fails before it files anything says nothing was filed
      Given a run whose every attempt fails before it files a card
      When the run is recorded as failed
      Then it counts no card, and the board reads that nothing was filed

    @unit
    Scenario: A retry counts the cards an earlier attempt filed
      Given a run whose first attempt filed cards and then died
      When its retry is refused by its first checks, or its board check cannot make its first reads
      Then the run is recorded with the cards the first attempt filed, each counted once

    @unit
    Scenario: A replaced run is recorded with the cards it filed
      Given a run that filed cards and never recorded an outcome
      When a newer run replaces it
      Then the replaced run is recorded as timed out with the cards it filed

    @unit
    Scenario: A run whose filed cards cannot be read makes no claim about their number
      Given a run whose stored cards cannot be read as it ends, or as a newer run replaces it
      When its outcome is recorded
      Then the outcome marks its count as unknown, and the board's row and the audit line hold no count
      And neither the board nor the inbox names a number or says that nothing was filed
      And the outcome's own count is only the cards its last attempt filed
      And a skipped run reads "Ended", since it may have been refused before it started

    @unit
    Scenario: An outcome stored before a count could be unknown keeps its count
      Given a recorded outcome that does not say whether its count is known
      When it is folded onto the board's row
      Then the row holds the outcome's count, zero included

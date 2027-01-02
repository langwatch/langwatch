Feature: The experiments list shows each experiment's result and opens it inline
  As a person looking after experiments
  I want each row to say how the latest run did and what changed
  So that I can see what moved without opening every experiment

  # Today's endpoints only: the list page; one runs call per visible row (a few at a time, cached five
  # minutes) to complete the row; one run's items once its row is opened. A workbench experiment
  # with no listed dataset also reads its setup once, when its row is opened.
  # The chosen primary metric lives in this browser, not on the server.

  @integration
  Scenario: A closed row draws from the list first and is completed by its runs
    Given a page of 25 experiments, each with a pass rate in the list response
    When I open the experiments list
    Then every row shows its pass rate and the evaluator's name at once
    And each row's runs are then requested once
    And a row with several runs shows its cost, the change against the run before and "Primary metric"
    And the targets of a workbench row come from the latest run's recorded targets, with no item count

  @integration
  Scenario: A row has one headline, open or closed
    Given an experiment whose two runs scored a pass rate of 70% and 80%
    When I open the row with its chevron
    Then the row still shows "80.0%" and the same evaluator name
    And the row says "10.0 pt better" vs run #1
    And the panel shows the run history with costs

  @integration
  Scenario: Closing a row never leaves a stale headline
    Given I opened a row and closed it again
    When the list refetches and now reports 95%
    Then the closed row shows "95.0%"

  @integration
  Scenario: An open panel refetches when the list has moved past its runs
    Given an open row whose cached runs number 2
    When the list reports 3 runs
    Then the panel's runs are requested again, once

  @unit
  Scenario: A change reads as a short chip about an earlier run
    Given a pass rate that moved 1.3 points, a score that rose 0.12, and a metric that did not move
    Then the chips read "1.3 pt better", "up 0.120" and "no change"
    And each names the run it is compared with

  @integration
  Scenario: A failed runs request is an error, not an empty result
    Given the runs of an experiment fail to load
    When I open its row
    Then the panel says it could not load the runs and offers to try again
    And it does not say there are no scored runs

  @integration
  Scenario: Clicking the name or the menu does not open the row
    When I click an experiment's name, its dataset or its actions menu
    Then the row stays closed

  @integration
  Scenario: The experiment's name leads to its page in the same tab
    Given an SDK experiment and a workbench experiment
    When I open the experiments list
    Then the SDK experiment's name links to its results page
    And the workbench experiment's name links to its workbench

  @integration
  Scenario: A row shows its dataset only when one is recorded
    Given an experiment whose list row names the dataset "tickets-v2" and one that records none
    When I open the experiments list
    Then the first row names "tickets-v2"
    And the second row has no dataset line
    When I open a workbench row the list gave no dataset for
    Then its setup is read once and the row names the active dataset

  @integration
  Scenario: The chevron opens a row inline without leaving the list
    Given an experiment whose latest run has two targets
    When I click the row's chevron
    Then the row opens with sample items, every target of the latest run and the run history
    And the panel has a Close button
    And the page does not navigate

  @integration
  Scenario: Clicking a row opens its results
    Given an experiment that has run
    When I click anywhere on its row outside the chevron, the links and the menu
    Then its results page opens and the row does not open inline
    And the row takes the list table's own hover, so no cell stays white under the pointer
    And a never-run workbench experiment opens in its workbench instead

  @integration
  Scenario: A row that never ran has nothing to open inline
    Given an experiment with no runs
    Then its row has no chevron, no panel and no Close button
    And every empty value is the same dash, centred in its cell
    And no runs are asked for

  @integration
  Scenario: A run in an opened row's history opens that run's results
    Given an opened row with two runs
    Then each run number links to the results page with that run picked

  @integration
  Scenario: The primary metric defaults by rule and can be changed per experiment
    Given an experiment whose runs report a pass/fail evaluator and a score evaluator
    Then its row leads with the evaluator the list leads with
    When I open the metric menu
    Then it says in one line what picking does, and the (i) tip opens with the evaluator this row leads with and the step of the default rule that picked it
    When I pick the score evaluator
    Then the row, open or closed, leads with its average score
    And the pick is saved in this browser only

  @integration
  Scenario: Bad browser storage never breaks the page
    Given the saved picks are null, a number, an array, broken JSON or hold non-text values
    Then the page loads with no picks
    When storage refuses a write
    Then the pick still holds for the session

  @unit
  Scenario: A run that recorded no targets still shows what it scored
    Given an SDK run with items and results but no recorded targets
    Then the open row shows one target, "This run", with its results
    And it shows what the run was tested on

  @unit
  Scenario: A tie with the leader is never crowned
    Given two targets whose pass rates differ by less than their 95% interval
    When the targets are ranked
    Then both share rank 1

  @unit
  Scenario: Equal rates at 0% or 100% are a tie
    Given two targets that both pass every item
    Then they are tied and the gap reads "tied"

  @unit
  Scenario: Too few items are never crowned
    Given pass rates of 5/5 against 0/5, and 1/1 against 0/1
    Then the targets are tied and the panel says there are too few items to call a winner
    And a thin target with the same rate as a tied runner-up is not crowned either, in any order

  @unit
  Scenario: A real score is not mistaken for a measurement
    Given evaluators named "token_overlap" and "cost_efficiency"
    Then either may lead by default
    But names such as "latency", "Latency (ms)", "response_time", "duration", "tokens" and "cost" are skipped
    And they are not offered as an average score unless nothing else exists

  @integration
  Scenario: Categories-only evaluators say so
    Given runs whose evaluators report categories and no number
    When I open the row
    Then the panel says "No numeric results" and not "No scored runs yet."

  @unit
  Scenario: A saved score pick keeps its key when pass/fail results appear
    Given a person picked a score-only evaluator
    When a later run reports a pass rate for the same evaluator
    Then the saved pick still leads with the score

  @unit
  Scenario: Skipped results and odd evaluator names do not break a target's numbers
    Given a run with a skipped result that carries a pass flag and an evaluator named "constructor"
    Then the skipped result is not counted and the evaluator is tallied like any other

  @integration
  Scenario: A target stays listed when the picked evaluator is not in the latest run
    Given a picked evaluator that only an earlier run reports
    When the row is opened
    Then every target of the latest run is listed, marked Not scored

  @integration
  Scenario: A run that lacks an earlier score says so
    Given an opened row whose second run has the score and whose first run has none
    Then the second run's change reads "no earlier" score, not "no" score

  @unit
  Scenario: A score is never ranked
    Given a score evaluator with no stored better direction
    When the targets are ranked
    Then no target is ranked or named best

  @integration
  Scenario: Every row action keeps working
    Given I may edit, replicate and delete experiments
    When I open a row's menu
    Then it offers Edit, View results, Replicate and Delete
    And without the replicate and delete permissions those two are not offered
    And Delete asks for confirmation first
    And clicking the menu's padding does not open the row
    And Edit and View results are links that a new tab can open

  @integration
  Scenario: The chevron button is the keyboard path
    When I focus the labelled chevron and press Enter
    Then the row opens, and the row itself is not a tab stop

  @integration
  Scenario: An empty project and a failed load say so
    Given a project with no experiments
    Then the empty state offers to create one
    When the list fails to load
    Then the page says "Couldn't load experiments"


  @integration
  Scenario: At most four rows' runs are requested at once
    Given a page of 25 experiments whose runs have not answered yet
    When I open the experiments list
    Then only four rows' runs are in flight
    And the next row's runs are requested when one answers

  @integration
  Scenario: An opened row waits in the same four slots, at the head of the line
    Given four rows' runs are in flight and a fifth row is waiting
    When I open the fifth row
    Then no more than four runs calls are in flight
    And the opened row is served as soon as one answers

  @integration
  Scenario: A failed runs call leaves the row as the list drew it
    Given the runs of one experiment fail to load
    When I open the experiments list
    Then that row keeps its list result and says no more than it knew
    And the other rows are completed

  @integration
  Scenario: Searching reads the experiments in pages of 100 and filters here
    Given a project with experiments of several kinds
    When I type in the search box
    Then the list is requested 100 experiments at a time
    And only the experiments whose name, dataset or kind match are shown
    And Reset brings every row back

  @unit
  Scenario: Filters read the experiment's kind and its latest run's state
    Given experiments run by the SDK and the workbench, one of them running
    When I filter by "Ran via" and by "Status"
    Then only experiments of that kind and whose latest run is in that state remain
    And no runs call is needed to decide

  @integration
  Scenario: Rows can be grouped by how they ran
    Given experiments run by the SDK and the workbench
    When I group by "How it ran"
    Then each kind has a heading with its count, and a heading collapses its rows

  @integration
  Scenario: An opened row says what the run was tested on
    Given an opened row whose latest run's items number 1,000 and have fields
    Then it shows "Sample items" with how many of the items it shows
    And a small table with one column per field and three example items, one per row

  @unit
  Scenario: Tested-on examples are spread across the set
    Given a run with ten distinct items, each run by two targets
    Then the items are counted once and three examples come from across the set

  @integration
  Scenario: A target is compared with the top target in words
    Given a run where one target is clearly behind the top one and another is within noise
    Then the first reads "pt behind" and the other reads its raw gap in muted text, "within noise"
    And an averaged score reads its raw gap in muted text, "higher" or "lower"
    And a target with errors reads "N errors" and its first error in quotes

  @unit
  Scenario: A tie is said once above the target table
    Given three targets whose pass rates are inside each other's interval
    Then the table is preceded by "No clear winner: all 3 within noise (gaps inside the 95% interval)."

  @integration
  Scenario: A running row says Running only
    Given a workbench experiment whose latest run is running with 1,024 of 1,600 cells done
    Then its status reads Running with no cell count, as nothing refreshes it until the run ends
    And a stopped run still says how many cells it got through

  @unit
  Scenario: A first run waits for its results instead of saying there are no evaluators
    Given a first run that is going and has reported no result yet
    Then the row and the opened panel say the first results are awaited
    And "No evaluators in this experiment's runs" is kept for an ended run that has none

  @unit
  Scenario: The default metric does not depend on the order evaluators come in
    Given the same evaluators stored in any order, and a live run that reports only some of them
    Then the list and the fetched runs lead with the same metric, taken from the latest ended run
    And a pick the person made still wins

  @integration
  Scenario: The table keeps its header while loading
    Given the list is loading
    Then the column headers and placeholder rows are shown

  @integration
  Scenario: A row shows its last run's day in short form
    Given an experiment whose latest run started on 25 September
    Then the row reads "Sep 25" with how it ran, "SDK" or "Workbench", under it
    And an experiment that never ran shows a dash and no source

  @integration
  Scenario: A remounted row with an old cached answer keeps its slot while it refetches
    Given ten rows whose cached runs are older than five minutes
    When the rows ask for their runs
    Then at most four calls are in flight, and the next row's starts as each one ends

  @integration
  Scenario: An open panel offers a retry when the runs stay behind the list
    Given an opened row whose runs are older than the list reports
    When no runs call is on its way or waiting for a slot
    Then the panel says so with Try again, which asks for the runs again, and never loads for ever

  @integration
  Scenario: An open panel hides items that are behind the run while newer ones load
    Given an opened row whose cached items are older than the list's latest run, which has ended
    When the items are fetched again
    Then the panel shows its skeleton, not the old table

  @integration
  Scenario: An open panel keeps its items while a live run moves on
    Given an opened row whose run is still going
    When newer items are fetched
    Then the table stays drawn until they land

  @integration
  Scenario: An open panel that sees the run end brings the row up to date
    Given an opened row that still reads Running
    When its items say the run has ended
    Then the row's runs are asked for again, once

  @integration
  Scenario: A deleted experiment leaves the list at once
    Given a search is active and an experiment is deleted
    When I press Reset before the list has been read again
    Then the deleted experiment is not drawn

  @integration
  Scenario: A finished run whose results are still being stored is not drawn yet
    Given an opened row whose run has finished but whose read says the run is not whole
    Then the panel shows its loading rows, not a table of partial numbers
    And a run that is still going keeps showing what it has

  @integration
  Scenario: A finished run that never reaches its counts is drawn after five minutes
    Given a run that finished more than five minutes ago and whose read still says it is not whole
    Then the panel draws what is stored

  @integration
  Scenario: A run that reused earlier results shows no cost per target
    Given an ended run whose items, named after a target or not, cost more than the run's own cost
    Then each target's cost reads as unknown, with a short note that the run reused earlier results
    And when the costs add up to the run's own, they are shown
    And while the run is live no target's cost is shown, with a note that it comes once the run ends

  @integration
  Scenario: An open panel keeps items that are newer than the run and reads them once
    Given an opened row whose cached items are newer than the list's latest run
    When the panel is drawn
    Then the items stay drawn and no second read is made

  @integration
  Scenario: A row gives its slot back when its call fails or the row goes away
    Given four rows with a call in flight and a fifth waiting
    When one call fails, or one row leaves the list while its call is on the wire
    Then the waiting row's call starts once that call has ended

  @integration
  Scenario: A background refetch keeps the rows
    Given a loaded list that is fetched again in the background
    Then the rows, open panels included, stay and no placeholder rows replace them

  @integration
  Scenario: A failed background refetch keeps the rows
    Given a Status filter is picked and the list loaded
    When the next refresh of the list fails
    Then the rows stay on screen
    And an inline failure offers Try again

  @integration
  Scenario: An open panel waits for fresh runs before asking for items
    Given an opened row whose cached runs are behind the list
    Then no run with items is asked for until the runs are at least as new as the list
    And runs that are newer than the list, such as a run that finished since, count as fresh

  @integration
  Scenario: A closed row whose runs fell behind goes back through the slots
    Given a closed row whose cached runs the list has moved past
    When the list reports a newer run
    Then the row is queued for a fresh runs call instead of refetching at once
    And an open row goes to the head of the same line

  @unit
  Scenario: A finished run replaces the partial numbers of a running one
    Given runs cached while the newest was running
    When the list reports that run as finished
    Then the cached runs are out of date and the row says Finished with the list's numbers

  @unit
  Scenario: A running run shows no change chip
    Given a row whose latest run is still running
    Then the row shows no change chip

  @integration
  Scenario: A row waiting for its runs shows a placeholder
    Given a row whose runs call has not started and whose list result has no headline
    Then the result and the cost show placeholders, not "No result yet"

  @unit
  Scenario: An unfinished run left alone reads Stopped
    Given an unfinished latest run not touched for over five minutes
    Then its status reads Stopped, not Finished

  @integration
  Scenario: A running row asks once when the clock turns it Stopped
    Given a row that reads Running
    When the minute clock makes it read Stopped
    Then its runs are asked for once, and the answer decides whether it stays Stopped
    And a row that stays Running, finishes or already read Stopped asks for nothing

  @unit
  Scenario: The list follows runs that start or finish through read hints
    Given the list read has no timer
    Then it goes stale when a run starts or completes, and not on every result

  @unit
  Scenario: A row counts the runs it has fetched once they are newer than the list
    Given a list that reports 3 runs and fetched runs that hold a fourth, started later
    Then the row says 4 runs and the newest run's start day

  @integration
  Scenario: Closing the panel returns focus to the row's button
    Given an open row
    When I close its panel
    Then focus is back on the row's button, which keeps one name and says whether it is expanded

  @integration
  Scenario: The run history sparkline names what it draws
    Given a row with three scored runs
    Then its sparkline is hidden from assistive technology and "pass rate across 3 scored runs" is read in its place

  @integration
  Scenario: The Status filter narrows the list through the toolbar
    Given experiments that are running, finished, stopped and never run
    When I pick Running and then Stopped in the Status menu
    Then only those experiments are shown, and Reset brings every row back
    And the state is the one the list reports, so a row whose run changed since may differ
    And no timer reloads the list: a run that starts or completes makes it stale through its read hints

  @unit
  Scenario: A search reads the list in bounded pages, one after the other
    Given a project with more than 100 experiments
    When I search or filter
    Then the first 100 are read, then each further page of 100 one after the other, up to 1,000
    And the existing "Showing the first" note says when there are more
    And clearing the search asks for no further page
    And a read hint refetches the first page alone, at most every 15 seconds, and the rest follow in turn

  @integration
  Scenario: A search says it is still reading until every page is in
    Given a search over more experiments than one page
    When later pages are still being read
    Then the matches found so far are shown with a muted line saying more are being read
    And nothing says no experiment matches, and the counts read "so far"
    And the "Showing the first" note only appears once every page is in

  @integration
  Scenario: A page that fails keeps what was read and can be tried again
    Given a search over more experiments than one page
    When a later page fails
    Then the rows read before it stay, with an error banner and Try again
    And a re-read that fails part way keeps the rows an earlier read had shown
    And Try again reads the pages after the first once more, one at a time

  @integration
  Scenario: A read hint refetches the first page of a search, not every page together
    Given a search is open
    When two read hints arrive within 15 seconds
    Then the first page is read once, and the later pages are read again one at a time
    And a further hint inside the 15 seconds reads nothing until the gap has passed

  @integration
  Scenario: Paging a search happens here and starts over with each new search
    Given a search with 26 matches
    Then the first 25 are shown and the count reads 26
    When I go to page 2 and then search again
    Then the new search starts at page 1
    And resetting the search returns to the server's paging

  @integration
  Scenario: Deleting the last row of a filtered page does not leave a blank table
    Given a search with 26 matches, shown on page 2
    When that page's only row is deleted
    Then the last remaining page is shown

  @integration
  Scenario: A search keeps the page size the person chose
    Given the page size is 10
    When I search
    Then 10 matches are shown per page, and changing the size changes the list's own page size

  @unit
  Scenario: A search over more runs than the server reads says older runs may be missing
    Given a search or filter has loaded experiments
    When the run counts of one page of 100 add up to the server's limit of 10,000 runs
    Then a muted note says older runs may be missing

  @integration
  Scenario: A failed search load keeps the toolbar so Reset works
    Given a search is active
    When loading every experiment fails
    Then the error is shown with the toolbar, and Reset returns to the server's page

  @unit
  Scenario: A gap is judged over the items that were decided
    Given two targets with many rows but few decided items
    Then the interval of their gap is sized by the decided items

  @unit
  Scenario: A run that recorded no targets shows no target count
    Given a workbench run with cells but no recorded targets
    Then the row shows no target count and no item count

  @unit
  Scenario: A closed row shows no item count
    Given a workbench run of 10 items over 2 targets with a pairwise comparison, so 30 cells
    Then the closed row shows 2 targets and no item count
    And the opened row reads its items from the run itself

  @integration
  Scenario: An open row leads on to its results and its editor
    Given an opened row of an experiment that has run
    When the person has read its details
    Then the panel links to its results, and to the workbench for someone who may edit it

  @unit
  Scenario: A row reads Waiting only while its run is going
    Given a first run with no result yet that was left unfinished for over five minutes
    Then the row reads Stopped and the panel says there are no scored runs, not that it is waiting

  @unit
  Scenario: Every number in an opened row says what it is
    Given an opened row whose primary metric is the pass rate of "correct"
    Then the target and run tables head that column "Pass rate (correct)"
    And the gap column reads "Gap to" the top target, and latency reads "Median latency"


  @unit
  Scenario: A page of the experiments list reads only the experiments on it
    Given a project with 1,000 experiments
    When one page of the list is read
    Then only that page's experiments are read from the database

  @unit
  Scenario: The experiments list narrows on the server before it cuts a page
    Given a project with experiments of several kinds
    When the list is read with a search, a kind filter or a run state filter
    Then the server narrows the experiments before cutting the page
    And the answer carries only that page's experiments and the narrowed total

  @unit
  Scenario: A search matches an experiment by its name, slug or kind label
    Given experiments with names, slugs and kinds
    When the list is searched on the server
    Then experiments matching by name, slug or kind label are kept
    And the others are left out

  @unit
  Scenario: The server filters by the latest run's state before paging
    Given experiments whose latest runs are running, finished or stopped
    When the list is read with a run state filter
    Then only experiments whose latest run is in that state are counted and paged in

  @unit
  Scenario: A page past the last matching experiment is empty
    Given a project with fewer experiments than the page offset asks past
    When that page is read
    Then the answer has no experiments and still reports the total matches

  @unit
  Scenario: A row whose runs are older than the run read still shows its runs
    Given a row whose runs are not among the runs one list read carries
    When the list row is built from the server's run summary
    Then the row reports its run count and latest run instead of no runs

  @unit
  Scenario: An empty kind list filters nothing, matching Prisma's list page
    Given a list query with an empty kind filter
    Then every active experiment is kept, as Prisma's list page keeps it

  @unit
  Scenario: The status path names the list's filter set as ids before status or paging
    Given experiments of several kinds and a search term
    When the status path asks for the list's candidate ids
    Then the ids carry the project, search and kind filters, before status filtering or paging

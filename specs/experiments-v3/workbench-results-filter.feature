Feature: Workbench results filter, sort and rerun failed
  As a user reviewing a run in the evaluations workbench
  I want to show only failed rows, sort the results and rerun the failures
  So that I can find and fix what went wrong without scrolling through every row

  # Known limit: if a held run ends while a cell is being edited and its row no longer
  # matches the view, the row leaves the table and the inline editor closes with it.

  Background:
    Given a workbench with a dataset, targets and evaluators

  # ============================================================================
  # Row status
  # ============================================================================

  @unit
  Scenario: A row with a failed evaluator counts as failed
    Given an evaluator failed on a row
    Then the row is failed

  @unit
  Scenario: A row whose evaluator errored counts as failed
    Given an evaluator errored on a row
    Then the row is failed

  @unit
  Scenario: A row whose target errored counts as failed
    Given a target errored on a row
    Then the row is failed

  @unit
  Scenario: A row counts as passed only when every evaluator that ran passed
    Given one evaluator passed on a row and another is still pending
    Then the row is not passed
    And once every evaluator passed the row is passed

  @unit
  Scenario: A score without a pass or fail neither passes nor blocks a row
    Given evaluators that passed, only gave a score, were skipped or are still pending
    Then a pass beside a score or a skip is passed, a score alone is neither, a failure beside a score is failed and a pass beside a pending one is neither

  @unit
  Scenario: Rows not run, still running or only skipped are neither passed nor failed
    Given rows that were never run, are running, or only have skipped results
    Then none of them is passed or failed

  @unit
  Scenario: The evaluator filter narrows failures to one evaluator
    Given two evaluators failing on different rows
    When I look at one evaluator
    Then only the rows that evaluator failed are failed

  @unit
  Scenario: The target filter only looks at the chosen target
    Given a row that fails on one target and passes on another
    When I look at the passing target
    Then the row is passed

  @unit
  Scenario: An evaluator-as-target result counts towards the row status
    Given a target that is an evaluator and failed on a row
    Then the row is failed

  @unit
  Scenario: The empty trailing row is never counted or shown when a filter is active
    Given the workbench shows its empty trailing row
    When a filter or sort is active
    Then the empty trailing row is hidden and not counted

  # ============================================================================
  # Sort
  # ============================================================================

  @unit
  Scenario: Sorting by evaluator score puts missing scores last and keeps dataset order for ties
    Given rows with scores, ties and no score
    When I sort by the evaluator score
    Then rows without a score come last and ties stay in dataset order

  @unit
  Scenario: Failures-first sort orders failed, then unscored, then passed rows
    Given failed, unscored and passed rows
    When I sort failures first
    Then failed rows come first and passed rows last

  # ============================================================================
  # Rerun failed and view state
  # ============================================================================

  @unit
  Scenario: An evaluator target can be filtered on and sorted by its score
    Given a target that is itself an evaluator, with its results in the target outputs
    Then it is listed as an evaluator to filter on, offers a score sort and sorts rows by score

  @unit
  Scenario: Rerun failed collects failed rows across the whole dataset, not just visible rows
    Given a filter that hides some failed rows
    Then the failed rows to rerun include the hidden ones

  @unit
  Scenario: A filter on a removed target or evaluator falls back to all rows
    Given a filter on a target that was removed
    Then the view falls back to all rows with no sort

  @integration
  Scenario: Keyboard navigation moves between visible rows only
    Given a filter that shows rows 3 and 7
    When I press the down arrow on row 3
    Then the selection moves to row 7

  # ============================================================================
  # Workbench behaviour
  # ============================================================================

  @integration
  Scenario: The results filter shows counts for all, failed and passed rows
    Given a run with failed and passed rows
    When I open the results filter
    Then it shows the counts for all, failed and passed rows

  @integration
  Scenario: Filtering to failed rows hides passing rows
    Given a run with failed and passed rows
    When I filter to failed rows
    Then only the failed rows are shown

  @integration
  Scenario: Editing a cell while filtered edits the right dataset row
    Given the filter shows dataset rows 3 and 7
    When I edit a cell in the first shown row
    Then dataset row 3 changed

  @integration
  Scenario: Running selected rows while filtered runs the right dataset rows
    Given the filter shows dataset rows 3 and 7
    When I select both and run them
    Then the run covers dataset rows 3 and 7

  @integration
  Scenario: Select all while filtered selects only the visible rows
    Given the filter shows some of the rows
    When I tick the header checkbox
    Then only the visible rows are selected

  @integration
  Scenario: Rerun failed under an evaluator filter says it reruns every evaluator
    Given a run with failed rows
    When I filter by one evaluator and open the results filter
    Then the rerun action says it reruns the rows with all evaluators

  @integration
  Scenario: Rerun failed reruns only failed rows
    Given a run with failed and passed rows
    When I choose rerun failed
    Then the run covers the failed rows only

  @unit
  @integration
  Scenario: Rerunning the failed rows says how many pass now
    Given a run with failed rows
    When I rerun the failed rows and the run ends
    Then a message says how many of them pass now and how many still fail

  @integration
  Scenario: A rerun that never started or was stopped reports nothing
    Given a run with failed rows
    When the rerun is refused, stopped, ends before it is done or hits a run-level error
    Then no message says how many rows pass

  @integration
  Scenario: A rerun reports nothing when the board changed while it ran
    Given a run with failed rows
    When the experiment or the active dataset changes before the rerun is done
    Then no message says how many rows pass

  @integration
  Scenario: A chain of reruns stops when the board changes between two runs
    Given failed rows that need two runs, one per target
    When the experiment, dataset, targets or rows change, or the first run is stopped
    Then no second run starts and no message is shown

  @integration
  Scenario: A later run of a chain sends what the board holds then
    Given failed rows that need two runs, one per target
    When a target or a dataset cell is edited while the first run streams
    Then the second run is sent with the edited target and cell

  @unit
  @integration
  Scenario: A large rerun asks before anything is sent
    Given failed rows that would run more than 25 cells
    When I choose rerun failed
    Then a dialog names the rows and the cells and nothing is sent until I confirm

  @integration
  Scenario: A rerun of 25 cells or fewer runs at once
    Given failed rows that would run 25 cells
    When I choose rerun failed
    Then the run starts without a question

  @unit
  @integration
  Scenario: The dialog counts the cells the run would make
    Given rows that failed on two targets
    When the dialog opens
    Then its cells are the rows times the targets that failed them, and the run sends the same

  @integration
  Scenario: Cancelling a large rerun sends nothing
    Given the rerun dialog is open
    When I cancel it or press Escape
    Then nothing is sent

  @integration
  Scenario: A large rerun is not run from a stale plan
    Given the rerun dialog is open
    When the failed rows or the number of rows change and I confirm
    Then nothing is sent from the old plan and the question is asked again with the new numbers
    And if no failed row is left, a short message says so

  @integration
  Scenario: A switch of dataset closes the question
    Given the rerun dialog is open
    When the active dataset changes
    Then the dialog closes and nothing is sent

  @integration
  Scenario: Focus goes back to the control that opened the question
    Given the rerun dialog was opened from the filter control or from a target header menu
    When I cancel it
    Then focus is on the control that opened it

  @integration
  Scenario: A large rerun reports for the evaluator that was picked
    Given an evaluator filter is on and the rerun dialog is confirmed
    When the run is done
    Then the message counts the rows that pass for that evaluator

  @integration
  Scenario: Confirming twice starts one rerun
    Given failed rows to rerun, with or without the question
    When the rerun is confirmed or clicked twice in one task
    Then one rerun starts and each paid call is made once

  @integration
  Scenario: The menu announces the choice that is on
    Given a filter, a target and a sort are chosen
    When I open the results filter
    Then the chosen Show, Target and Sort entries are checked radio items

  @integration
  Scenario: The trigger's name includes the active filter
    Given a filter is on
    Then the trigger is named after the filter and its count

  @unit
  Scenario: The context value stays the same while results stream during a run
    Given a view is on and a run is going
    When results stream in
    Then the results view value keeps its identity

  @integration
  Scenario: A switch of experiment closes the question
    Given the rerun dialog is open
    When the experiment changes
    Then the dialog closes and nothing is sent

  @unit
  @integration
  Scenario: A rerun counts only the rows that ran
    Given two failed rows and one of them is blank so the run skips it
    When I rerun the failed rows and the run ends
    Then the message counts the one row that ran and does not report the skipped row as failing

  @unit
  @integration
  Scenario: Rerun failed only reruns a row on the targets that failed it
    Given a row that fails on one target and passes on another
    When I choose rerun failed without picking a target
    Then only the target that failed the row runs it again

  @integration
  Scenario: The results filter sits with the dataset and opens beside its trigger
    Given a run with results
    When I look at the dataset header
    Then the filter is there by name and its menu opens beside it

  @integration
  Scenario: A filter scrolled out of sight is still named over the targets
    Given a filter is on
    When I scroll right until the filter control is out of sight
    Then its summary and a clear button show over the targets

  @integration
  Scenario: Rerun failed for one target uses the target-rows scope
    Given a run with failed and passed rows
    When I choose rerun failed from one target's menu
    Then the run covers that target's failed rows only

  @integration
  Scenario: Rerun failed is hidden when no row failed
    Given a run with no failed rows
    Then rerun failed is not offered

  @integration
  Scenario: Rerun failed is disabled while a run is going
    Given a run with failed rows
    When a run is going
    Then rerun failed is disabled

  @integration
  Scenario: Clearing the filter and sort restores dataset order
    Given a filter and sort are active
    When I clear them
    Then every row shows in dataset order

  @integration
  Scenario: A filter with no matches shows an empty message with a clear action
    Given a filter that matches no row
    Then I see an empty message with a clear filter action

  @integration
  Scenario: The results filter is disabled before any run
    Given a workbench that was never run
    Then the results filter is disabled

  @integration
  Scenario: Switching dataset resets the filter
    Given a failed filter is active
    When I switch to another dataset
    Then all rows show again

  @integration
  Scenario: A rerun left behind on another experiment holds nothing up
    Given a rerun of failed rows in two runs is in its first run
    When I open another experiment and rerun its failed rows
    Then they run at once
    And the rerun left behind starts no second run, even when I come back

  @integration
  Scenario: Opening another experiment resets the filter
    Given a failed filter is active
    When I open another experiment whose dataset has the same id
    Then all rows show again

  @integration
  Scenario: Changing the filter does not change the persisted workbench state
    Given a saved workbench state
    When I change the filter and sort
    Then the persisted workbench state is unchanged

  @integration
  Scenario: Changing the filter drops hidden rows from the selection
    Given rows are selected and a filter then hides some of them
    When I run or delete the selected rows
    Then only the rows I can see are run or deleted

  @integration
  Scenario: Picking a target alone counts as an active filter
    Given a run with failures on one target
    When I pick that target and keep the status on all
    Then the trigger shows the filter with a clear action
    And rerun failed names that target

  @integration
  Scenario: A cell on a row the filter hides is deselected
    Given a cell is selected on a row
    When a filter hides that row
    Then no cell is selected

  @integration
  Scenario: Coming back to a dataset does not restore its old filter
    Given a failed filter is active on a dataset
    When I switch to another dataset and back
    Then all rows show

  @integration
  Scenario: Rows hold still during a run and reorder once it ends
    Given a failed filter is active and a run is going
    When a shown row passes during the run
    Then the shown rows do not change until the run ends

  @integration
  Scenario: Rows hold still while a single evaluator is rerun
    Given a failed filter is active
    When one evaluator of a shown row is rerun
    Then the shown rows do not change until it ends and rerun failed is disabled

  @integration
  Scenario: The menu counts match the held rows during a run
    Given a failed filter is active and a run has cleared the failed rows
    When I open the menu
    Then the failed count matches the shown rows and rerun failed is disabled

  @integration
  Scenario: A view turned on mid-run orders rows from the results at that moment
    Given a run is going and row 7 still fails while row 3 is rerunning
    When I choose the failed filter
    Then only row 7 shows, matching the counts

  @integration
  Scenario: An aborted run releases the held rows
    Given a failed filter is active and a run is going
    When the run is aborted
    Then the shown rows follow the results again

  @integration
  Scenario: A selected row that leaves the filter after a run is no longer selected
    Given a failed filter is active and a shown row is selected
    When the row's result changes so it leaves the filter
    Then the selection is empty

  @integration
  Scenario: The results filter stays usable during a full run
    Given a failed filter is active
    When a full run clears every result
    Then the results filter is still enabled

  @unit
  Scenario: The menu counts come from one pass over the results
    Given results for several targets and evaluators
    Then the counts per view, target and evaluator match the single-row verdicts

  @unit
  Scenario: Counting a large dataset gives the right totals
    Given 2000 rows, 3 targets and 5 evaluators
    Then the failed and passed counts add up to every row

  @unit
  Scenario: The model reports which evaluators produced a score
    Given one evaluator gave scores and another only pass or fail
    Then only the scoring evaluator is reported as scored

  @unit
  Scenario: The trigger summary names the evaluator, target or sort in use
    Given views that filter by evaluator, by target or sort by score
    Then each summary names what is applied

  @integration
  Scenario: The trigger is labelled and its summary names the target in use
    Given a run with results
    When I narrow the view to one target only
    Then the trigger is named "Filter and sort results" and does not say "Sorted"

  @unit
  Scenario: A score sort is only offered for a target that has scores
    Given an evaluator that scored one target but not another
    Then it is reported as scored on the first target only

  @integration
  Scenario: A score sort ends when the chosen target has no scores for it
    Given a view sorted by a score that only one target has
    When I pick the other target
    Then the rows are back in dataset order

  @integration
  Scenario: Duplicate target names are numbered like the target headers
    Given two targets with the same name
    When I open the results filter
    Then the targets are listed as "name (1)" and "name (2)"

  @integration
  Scenario: The results menu lists no score sort when evaluators only pass or fail
    Given a run whose evaluators only pass or fail
    When I open the results filter
    Then no score sort is listed

  @unit
  Scenario: A comparison judge is never counted as a failed target
    Given a comparison judge target whose run errored
    Then the row is not failed and the judge is not offered as a target or evaluator

  @unit
  Scenario: The Show counts ignore the picked evaluator
    Given a view narrowed to one evaluator
    Then the Show group counts failed rows over every evaluator

  @unit
  Scenario: A target's menus offer only the results graded on it
    Given a prompt target and an evaluator target
    Then a prompt target lists the evaluators only and an evaluator target adds its own id

  @integration
  Scenario: The view can still be cleared after the results are cleared
    Given a failed filter is on
    When the results are cleared
    Then the trigger is disabled and a clear button is still shown


  @unit
  Scenario: Sort labels do not repeat the word score
    Given an evaluator whose name already ends in score
    Then its sort labels name it once

  @integration
  Scenario: The virtualized body renders only the filtered rows
    Given a virtualized table body showing 3 filtered rows of a larger dataset
    Then it sizes the virtualizer to the shown rows and labels each row with its dataset index

  # ============================================================================
  # Review: what people said about a result
  # ============================================================================

  @unit
  Scenario: A thumbs-down marks the row bad and a thumbs-up marks it good
    Given a result with a thumbs-down and another with a thumbs-up
    When I look at rows marked bad or marked good
    Then each shows only the rows with that verdict

  @unit
  Scenario: A row is read on the targets in scope, and one verdict is enough
    Given a row with a thumbs-down on one of two targets
    When I look at any target and then at the other target
    Then the row is marked bad on any target and not reviewed on the other

  @unit
  Scenario: A verdict that belongs to an earlier result does not count
    Given a verdict on a result that was rerun and now has another trace
    Then the row is not reviewed

  @unit
  Scenario: Two people who disagree both find the row
    Given one person marked a row good and another marked it bad
    When I look at rows marked bad, marked good, or marked bad by one person
    Then the row is in both lists, and with a person picked only that person's verdict counts

  @unit
  Scenario: Not reviewed lists the results that can still be rated
    Given rows with a verdict, with none, with an error, with no output and still running
    When I look at rows not reviewed
    Then only the rows that can be rated and have no verdict show

  @unit
  Scenario: Not reviewed by one person lists what that person has not rated
    Given a row only a colleague rated
    When I look at rows not reviewed by someone else
    Then the row shows

  @unit
  Scenario: A review combines with failed, passed, target and evaluator
    Given rows that failed and rows marked bad
    When I show failed rows marked bad
    Then only the rows that are both show

  @unit
  Scenario: Each review choice is counted as the rows it would show
    Given rows with verdicts and a status filter
    Then the counts of marked bad, marked good and not reviewed match what each shows

  @unit
  Scenario: A review narrows the other counts but never the rerun
    Given failed rows and a review that hides some of them
    Then the Show counts follow the review, the rerun count and plan do not

  @unit
  Scenario: Only people who left a verdict are offered, you first
    Given verdicts by me, a colleague and a deleted account
    Then the people offered are me and the colleague, and I am named "You"

  @unit
  Scenario: The summary names the review and the person
    Given views marked bad, marked good and not reviewed, with and without a person
    Then each summary says so beside the other filters

  @unit
  Scenario: A row the person rated stays while the review is on
    Given a review is on and I rate a shown row so it no longer matches
    Then the row stays shown and counted until the filter changes
    And the pin is dropped when the number of rows changes

  @integration
  Scenario: The review choices appear only once someone left a verdict
    Given a run with no verdicts
    When I open the results filter
    Then there is no Review group
    And once a verdict exists the Review group is offered with counts

  @integration
  Scenario: Showing the rows marked bad, by one person
    Given two people marked rows bad and good
    When I choose marked bad and then one person
    Then only the rows that person marked bad show, and the trigger names them

  @integration
  Scenario: Rating a row while not reviewed is on keeps the row until the filter changes
    Given the not reviewed filter is on
    When I rate a shown row
    Then the row stays under the pointer and leaves when I change the filter

  @integration
  Scenario: Taking back a verdict while a review is on keeps the row until the filter changes
    Given the marked bad filter is on
    When I take back my verdict on a shown row
    Then the row stays under the pointer and leaves when I change the filter

  @unit
  Scenario: Only people whose verdicts still count are offered
    Given a verdict was left on a result that was since rerun
    When I open the review choices
    Then its author is not offered, and a person with a verdict on a shown result is

  @integration
  Scenario: A review that matches no row says so, not that no row failed
    Given the failed filter is on and failed rows exist
    When the review I choose matches none of them
    Then the empty table says no rows match the filter

  @integration
  Scenario: Rows hold still while a run goes with a review on
    Given a review is on and a run is going
    When a colleague's verdict arrives
    Then the shown rows do not change until the run ends

  @integration
  Scenario: The review filter resets with the experiment and dataset and is not saved
    Given a review filter is on
    When I open another experiment or dataset
    Then every row shows and the saved workbench state is unchanged

  # ============================================================================
  # Category: the words people put on a result
  # ============================================================================

  @unit
  Scenario: Rows can be filtered to one or more categories
    Given results that people gave a category
    When I look at one category, and then at two
    Then each shows the rows with a result in that category, or in either

  @unit
  Scenario: A category matches whatever its letter case
    Given colleagues who wrote the same category in different letter case
    When I look at that category
    Then the rows of both show

  @unit
  Scenario: Rows with no category can be picked as No category
    Given rows with a category and rows without
    When I look at No category, alone and beside a category
    Then the rows with no category show, alone or with the rows of that category

  @unit
  Scenario: A category is read on the targets in scope, whoever gave it
    Given a category on one of two targets
    When I look at any target and then at the other target
    Then the row is in the category on any target and has no category on the other

  @unit
  Scenario: A category combines with failed, passed, review, target and evaluator
    Given rows that failed and rows given a category
    When I show failed rows in that category
    Then only the rows that are both show

  @unit
  Scenario: A category is read on the same verdict and person as the review
    Given a row where one person said bad in one category and another said good in another
    When I pick a person or a verdict together with a category
    Then the row shows only if that person or verdict gave that category, and the counts follow

  @unit
  Scenario: Each category is counted as the rows it would show
    Given rows with categories and a status or review filter
    Then the count of each category and of No category match what each shows
    And the review counts follow the category

  @unit
  Scenario: The summary names the categories
    Given views with one category, several, and No category
    Then each summary says so beside the other filters

  @unit
  Scenario: A row the person rated stays while a category is on
    Given a category filter is on and I rate a shown row so it no longer matches
    Then the row stays shown until the filter changes

  @integration
  Scenario: The categories offered are the ones used in the experiment
    Given the experiment's categories and a run with verdicts
    When I open the results filter
    Then a Category group offers each of them and No category, with counts
    And without any category used there is no Category group

  @integration
  Scenario: No category counts the rows of a run nobody rated
    Given the experiment has categories and this run has no verdicts
    When I open the results filter
    Then No category counts every row, and picking it shows every row

  @integration
  Scenario: A category named no-category is a different choice from No category
    Given a category that is literally named no-category
    When I pick No category
    Then the rows with no category show, and the category named no-category stays unticked

  @integration
  Scenario: A chosen category stays offered once the experiment's list drops it
    Given a category is chosen
    When the experiment's list is refreshed without it
    Then the category stays offered and ticked, and can be unticked

  @integration
  Scenario: Rerun failed ignores the category and says so
    Given failed rows and a chosen category
    When I open the results filter
    Then the Rerun failed label says any category

  @integration
  Scenario: Showing the rows in two categories
    Given rows in two categories and one without
    When I choose both categories
    Then only their rows show, and the trigger names them

  @integration
  Scenario: A category that matches no row says so
    Given the failed filter is on and failed rows exist
    When the category I choose matches none of them
    Then the empty table says no rows match the filter

  @integration
  Scenario: The category filter resets with the experiment and dataset and is not saved
    Given a category filter is on
    When I open another experiment or dataset
    Then every row shows and the saved workbench state is unchanged

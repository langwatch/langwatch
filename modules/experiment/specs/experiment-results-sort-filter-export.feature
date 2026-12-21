Feature: People sort, filter and export experiment results column by column
  A run's results table works like a spreadsheet. Clicking a column's name sorts by it and shows
  the sort's direction beside the name; a filter button on the header's right edge, always
  visible and coloured while it acts, opens the column's sort and filter form. A filter bar above the table adds a filter with "+ Filter" (pick a column or
  the "Any check failed" preset, then a condition), shows each filter and the sort as a removable
  chip, offers "Clear all" and says how many of the run's rows show. An evaluator's result in a
  cell offers the same filters from its popover, under one "Sort or filter by this evaluator" row. Every filter lives in one filter list. Sorting
  and filtering run in the browser over the whole run: the results page reads every row of a run
  at once and does not page them from the server. The Export menu downloads a CSV,
  adds the rows to a dataset or creates a dataset from them, always taking the rows the filters
  keep, in the table's order.

  @unit
  Scenario: Sorting a column orders rows by its values and keeps blank cells last
    Given result rows whose "score" values are 0.2, blank, 0.9 and 0.5
    When the rows are sorted by that column ascending, then descending
    Then they read 0.2, 0.5, 0.9 then blank, and 0.9, 0.5, 0.2 then blank
    And numbers sort by value and text sorts naturally, so "item 2" comes before "item 10"

  @unit
  Scenario: A target column sorts by output, cost, duration or an evaluator's score
    Given rows scored by an evaluator on one target
    When the rows are sorted by the target's cost, then by the evaluator's score
    Then each order follows the chosen value

  @unit
  Scenario: A dataset column filters rows by the text it contains
    Given rows whose "question" values differ
    When the "question" column is filtered to cells containing "refund", in any case
    Then only rows whose question contains "refund" remain

  @unit
  Scenario: A column filters rows by a value at a JSON path
    Given a column holding JSON objects, some stored as text
    When it is filtered by "$.answer.score" equals 1, by "$.tags[*]" contains "billing" and by "$..city" exists
    Then only the rows whose JSON holds a matching value remain
    And a quoted key may hold a "]", as in "$['a]b']"

  @unit
  Scenario: A JSON path that does not parse is refused with the reason
    Given a column filter form
    When the path "$.answer[" is applied
    Then the form shows why the path is not valid
    And no filter is applied

  @unit
  Scenario: An evaluator's score is compared with <, ≤, >, ≥, = or a range
    Given rows an evaluator scored 0.2, 0.4 and 0.9, and one it skipped
    When the score is filtered below 0.4, at most 0.4, above 0.4, at least 0.4, equal to 0.4, or between 0.3 and 0.9
    Then each keeps only the scored rows that compare that way, and the skipped row never
    And the chip reads the comparison, such as "score < 0.4"
    And the form reopens with the same comparison and number

  @unit
  Scenario: A score that is not a number is refused with the reason
    Given an evaluator's filter fields
    When the score is "low", or a range runs from 0.8 down to 0.2
    Then the form says why and no score filter is applied

  @unit
  Scenario: A text column filters by contains, does not contain, is empty or is not empty
    Given rows whose "question" holds text, blank text or nothing
    When the column is filtered by each text condition
    Then contains keeps the matching rows, does not contain keeps the rest, and is empty keeps the blank and missing ones

  @unit
  Scenario: Clicking a column's name cycles ascending, descending and off
    Given a column header's name
    When it is clicked three times
    Then the rows sort ascending, then descending, then go back to their order
    And a target already sorted by cost keeps sorting by cost when its name is clicked

  @unit
  Scenario: + Filter offers every dataset column, each output and each evaluator
    Given a run with a dataset column, a target and an evaluator with labels
    When the reader opens "+ Filter"
    Then it lists the dataset column, the target's output and the evaluator, grouped

  @unit
  Scenario: An evaluator filters rows by outcome, score range and label
    Given rows an evaluator passed, failed, errored and skipped, with scores and labels
    When the evaluator is filtered to failed, then to scores from 0.5 to 1, then to the label "toxic"
    Then each filter keeps only the rows with that outcome, a score in that range or that label
    And the three filters together keep only the rows that match all of them

  @unit
  Scenario: A target column filters rows that errored
    Given rows where the target errored on some
    When the target column is filtered to errored rows
    Then only the rows whose target errored remain

  @unit
  Scenario: Any check failed keeps the rows with a failed or errored check
    Given rows where every check passed, one check failed, one errored or the target errored
    When the "Any check failed" filter is on
    Then only the rows with a failed check, an errored check or an errored target remain

  @unit
  Scenario: Any check failed is a preset in the filter list, not a separate switch
    Given rows with failed checks on different questions
    When "Any check failed" and a dataset column filter are both on
    Then only the rows matching both remain, and the preset shows as one more chip

  @unit
  Scenario: A comparison row is kept when any run's version of it matches
    Given two compared runs where only the second failed a row's check
    When the "Any check failed" filter is on
    Then the row stays in the comparison

  @unit
  Scenario: People's thumbs filter and sort a target's rows
    Given rows whose outputs got thumbs up, thumbs down, both, or no rating
    When the target's rating is filtered to thumbs up, to thumbs down, or to not rated
    Then only the rows with that rating remain, an output rated both ways counting as either
    And sorting by rating orders rows by thumbs up minus thumbs down, unrated rows last

  @integration
  Scenario: Filtering a target column by people's thumbs from its header
    Given a run's results table where people rated some outputs
    When the reader filters the target column to thumbs down
    Then only the rows rated thumbs down show and a chip names the rating filter

  @integration
  Scenario: The sort and filter controls show on the header and stay marked while they act
    Given a run's results table
    Then every dataset and target column header shows a sortable name and a filter button without hovering
    And no separate sort button, since the filter button's form already sorts
    When the reader opens a dataset column's filter button and filters it
    Then the button is labelled as filtering and a chip names the filter above the table
    And the table says how many of the run's rows it shows
    And removing the chip shows every row again

  @integration
  Scenario: Sorting from a header shows the direction and a chip
    Given a run's results table
    When the reader clicks a dataset column's name
    Then the rows sort ascending, the name shows the direction beside it and a chip names the sort
    When the reader clicks the name again
    Then the rows sort descending

  @integration
  Scenario: Adding an evaluator score filter from + Filter
    Given a run's results table with an evaluator that scored the rows
    When the reader picks the evaluator in "+ Filter" and sets its score below 0.4
    Then only the rows scored below 0.4 show and a chip reads "score < 0.4"

  @integration
  Scenario: The Any check failed preset from + Filter
    Given a run's results table where some checks failed
    When the reader picks "Any check failed" in "+ Filter"
    Then only the rows with a failed check show, and "Clear all" shows every row again

  @integration
  Scenario: Filtering from an evaluator result's popover in a cell
    Given a run's results table with an evaluator that scored the rows
    Then the popover of a result shows one "Sort or filter by this evaluator" row, its options hidden
    When the reader opens that row and picks "Score below" in the popover of a result scored 1
    Then only the rows scored below 1 show and a chip names the filter

  @integration
  Scenario: Filtering a target column by an evaluator's outcome from its header
    Given a run's results table with an evaluator on a target
    When the reader filters the target column to rows the evaluator failed
    Then only those rows show

  @integration
  Scenario: The Export menu offers CSV, adding to a dataset and creating a dataset
    Given a run's results page with filters keeping 2 of 3 rows
    When the reader opens the Export menu
    Then it offers to download a CSV, add the rows to a dataset and create a dataset, each naming 2 rows
    And it says the export takes the rows the filters keep

  @integration
  Scenario: Download CSV writes only the rows the filters keep
    Given a run's results page with filters keeping 2 of 3 rows
    When the reader downloads the CSV from the Export menu
    Then the file holds those 2 rows in the table's order

  @integration
  Scenario: Create dataset from results opens the dataset drawer filled with the results
    Given a run's results page
    When the reader picks "Create a dataset" in the Export menu
    Then the dataset's create drawer opens with the dataset columns, each target's outputs and each evaluator's score, pass and label as columns
    And one record per exported row

  @integration
  Scenario: Add to existing dataset maps result columns onto the picked dataset
    Given a run's results page and a saved dataset with "input" and "expected_output" columns
    When the reader picks the dataset from the Export menu, keeps the suggested mapping and confirms
    Then each exported row is added to the dataset with "input" filled from the results' "input"

  @integration
  Scenario: The export takes the rows a rating filter keeps
    Given a run's results page with a target filtered to outputs rated thumbs down
    When the reader opens the Export menu
    Then it names the rows the table shows and its actions are enabled

  @integration
  Scenario: A CSV picks its rows by the same ratings it writes
    Given a run's results page with a target filtered to outputs rated thumbs down
    And a rating changed after the table loaded its ratings
    When the reader downloads the CSV
    Then the rows and the rating columns both follow the ratings read when the download started
    And when those ratings cannot be read, the rows follow the table and the rating columns are left out
    And when the read holds only the newest ratings, the rows follow the table and the rating columns are left out

  @integration
  Scenario: While comparing, the export takes the rows the comparison keeps
    Given two compared runs where only the second failed a row's check
    When the "Any check failed" filter is on and the reader exports the shown run
    Then the export holds that run's version of the row, in the comparison's order
    And when the comparison groups its rows by a dataset column, the export follows the groups' order

  @integration
  Scenario: Compare mode with one run left exports that run as the table shows it
    Given compare mode where only one run is still selected, so the table shows that run alone
    When the "Any check failed" filter is on and the reader exports
    Then the export holds the rows that run's table keeps, not a comparison's

  @unit
  Scenario: A comparison leaves out rating filters, which apply again on a single run
    Given a target filtered to thumbs up, or to not rated, while a single run shows
    When the reader starts comparing runs, which have no ratings
    Then the comparison keeps its rows as if no rating filter or rating sort were set
    And the rating filter and sort apply again once a single run shows

  @integration
  Scenario: Adding to a dataset that fails partway adds only the missing rows on retry
    Given more rows than one request holds, and a request that fails after the first one saved
    When the reader adds them to a dataset
    Then the dialog says how many rows are already in the dataset and keeps the mapping
    And adding again sends only the rows that were not saved, with the same record ids
    And the request that failed is removed first, so a request stored with its answer lost is not added twice

  @integration
  Scenario: An experiment that never ran says how to start a run
    Given an experiment with no runs, so none is running
    When its results page opens
    Then it says the experiment has no runs yet instead of waiting for results
    And it says how to start one: from code with the SDK, or from the workbench for a workbench experiment

  @unit
  Scenario: Result columns map onto a dataset's columns by name and type
    Given result columns and the columns of an existing dataset
    When the columns are matched and the rows are reshaped
    Then same-named columns match, ignoring case and punctuation, unmatched ones stay empty
    And each value is stored as its dataset column's type
    And a blank or a JSON value mapped onto a number column stays empty

  @unit
  Scenario: A result column whose values mix types is exported as text
    Given an output field holding a number on one row and text on another
    When the results become dataset columns
    Then the column is text and every value in it is stored as text

  @unit
  Scenario: Exported column names are unique and never a dataset's reserved names
    Given an output field named "id" and output fields "X", "x" and "x_2"
    When the results become dataset columns
    Then "id" becomes "id_" and the others become "x", "x_3" and "x_2"

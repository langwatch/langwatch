Feature: Dataset editor
  As a user managing datasets
  I want a fast spreadsheet-like editor for dataset records
  So that I can view and edit my data inline without fighting the grid

  # The same editor is used everywhere a dataset is edited: the dataset
  # detail page, the workflow dataset node, prompt demonstrations, and the
  # evaluations workbench. One experience, no parallel implementations.

  Background:
    Given I have a dataset with columns "input" and "expected_output"
    And the dataset has some records

  # ============================================================================
  # Viewing
  # ============================================================================

  @integration
  Scenario: Records render in a spreadsheet table
    When I open the dataset in the editor
    Then I see one row per record
    And I see one column per dataset column
    And long cell values are clamped with a fade instead of stretching the row

  Rule: Every column stays wide enough to read, however many there are
    # Thirty columns once shared one card width, one letter per line.

    @integration
    Scenario: A dataset with many columns scrolls sideways instead of squeezing them
      Given the dataset has thirty columns
      When I open the dataset in the editor
      Then no column is narrower than its minimum width
      And the grid scrolls sideways to reach the last column

    @integration
    Scenario: A dataset with few columns still fills the grid
      When I open the dataset in the editor
      Then the columns share the grid's full width
      And the grid does not scroll sideways

    @integration
    Scenario: A column name too long for its header is cut short, not overlapped
      Given a column is named "gold_skill_reason_for_the_thread_analysis"
      When I open the dataset in the editor
      Then its header shows the name on one line ending in an ellipsis
      And hovering the header shows the full name

    @integration
    Scenario: Moving with the keyboard to a column off screen scrolls it into view
      Given the dataset has thirty columns
      And a cell in the first column is selected
      When I press Tab until the last column is selected
      Then the selected cell is scrolled into view

    @integration
    Scenario: Moving with the keyboard to a row that is not rendered brings it into view
      Given the dataset has more rows than the grid renders at once
      And a cell in the first row is selected
      When I press the down arrow until the selection passes the rendered rows
      Then the grid scrolls to the selected row

    @integration
    Scenario: Moving to another column on a row scrolled out of view brings the row back
      Given the dataset has more rows than the grid renders at once
      And a cell in the first row is selected
      When I scroll the grid until the first row is no longer rendered
      Then the grid stays where I scrolled it
      When I press the right arrow
      Then the grid scrolls back to the selected row

  @integration @unimplemented
  Scenario: Large datasets stay responsive
    Given the dataset has thousands of records
    When I open the dataset in the editor
    Then only the visible rows are rendered
    And scrolling through the dataset stays smooth

  # ============================================================================
  # Pagination
  # ============================================================================
  # A dataset larger than one page is read a page at a time instead of loading
  # the whole thing into the browser (which previously stopped at a byte cap and
  # silently hid the rest). The editor shows one page of records with a pager;
  # editing still works on the visible page because edits target each record by
  # its own id.

  @integration
  Scenario: A dataset larger than one page shows the first page with a pager
    Given the dataset has more records than fit on one page
    When I open the dataset in the editor
    Then I see the first page of records
    And I see which page I am on and how many pages there are
    And the total record count reflects the whole dataset, not just this page

  @integration
  Scenario: Move between pages
    Given the dataset has more records than fit on one page
    When I open the dataset in the editor
    And I go to the next page
    Then I see the next page of records
    And I can return to the previous page

  @integration
  Scenario: Edits on a page are saved to the right record
    Given the dataset has more records than fit on one page
    When I move to a later page
    And I edit a cell on that page
    Then the change is saved to that record
    And it is still there when I return to that page

  @integration
  Scenario: Editing another cell of a row keeps its numbers as numbers
    Given a saved dataset with a text column and a number column
    And a row whose number is 3
    When I edit the text cell of that row
    Then the row is saved with the number 3, not the text "3"

  @integration
  Scenario: Editing a number cell saves a number
    Given a saved dataset with a text column and a number column
    When I change the number cell of a row to 4
    Then the row is saved with the number 4, not the text "4"

  @integration
  Scenario: A new row is added on the last page
    Given the dataset has more records than fit on one page
    When I go to the last page
    Then an empty row to add a record is available there
    And it is not offered on earlier, full pages

  @integration
  Scenario: Change how many rows are shown per page
    Given the dataset has more records than fit on one page
    When I change how many rows are shown per page
    Then that many records are loaded
    And I am returned to the first page

  # ============================================================================
  # Searching rows
  # ============================================================================
  # Paging is how you read a dataset in order; it is a poor way to find one row
  # among hundreds. Search narrows the dataset to the rows whose cell values
  # contain what was typed, and the pager then pages the matches.
  #
  # The narrowing happens over the whole dataset, not over the page already on
  # screen: a search that could only find rows the user can already see would
  # not be worth having. That is what the first scenario pins — the matched
  # record starts on a page that was never loaded.

  @integration
  Scenario: Find a record that is not on the page I am looking at
    Given the dataset has more records than fit on one page
    And the only record containing "escalation" is on the last page
    When I open the dataset in the editor
    And I search for "escalation"
    Then I see that record without leaving the first page
    And I see only the records containing "escalation"

  @unit
  Scenario: Search matches regardless of letter case
    Given a record contains "Escalation"
    When I search for "escalation"
    Then that record is shown

  @integration
  Scenario: The record count reports the matches, not the whole dataset
    Given the dataset has more records than fit on one page
    When I search for something matching fewer records than the whole dataset
    Then the record count tells me how many records matched
    And it tells me how many records the dataset holds in total
    # Both numbers, because either alone is a trap: the match count alone reads
    # as the dataset having shrunk, and the total alone hides the result of the
    # search that was just run.

  @integration
  Scenario: The pager pages the matches
    Given a search matches more records than fit on one page
    Then the pager offers one page per page of matches
    And moving to the next page shows the next page of matches

  @integration
  Scenario: Searching returns me to the first page of results
    Given the dataset has more records than fit on one page
    When I go to a later page
    And I search for something that matches many records
    Then I am shown the first page of the matches

  @integration
  Scenario: Clearing the search restores the whole dataset
    Given I have searched for "escalation"
    When I clear the search
    Then I see the whole dataset again
    And the record count reports the whole dataset again
    # Deliberately says nothing about which page you land on. That is settled by
    # "Clearing the search offers adding rows again", which requires the page you
    # searched FROM. An unconditional "and I am on the first page" here
    # contradicted that scenario, and was false about the editor as built.

  @integration
  Scenario: A search that matches nothing says so in the grid
    When I search for something no record contains
    Then the grid tells me no records match what I searched for
    And it repeats what I searched for, so I can see what was actually run
    And the row count reads zero matches

  Rule: Search matches the cell values, not the column names

    A row is a match when one of its values contains the text. Matching the
    column names too would make searching "id" return every row of a dataset
    with a "conversation_id" column — a result the user cannot explain from
    what is on screen.

    @unit
    Scenario: A word that only appears in a column name matches nothing
      Given the dataset has a column named "escalation"
      And no record contains the word "escalation" in any of its values
      When I search for "escalation"
      Then no records match

  Rule: A search never strands an unsaved edit

    Changing the search reloads the grid from the server, which drops the rows
    the previous search returned. An edit still on its way to being saved refers
    to one of those rows, so it would be discarded with nothing shown to the
    user — and the editor would go on believing a save was still pending. The
    editor already blocks page navigation for this reason; searching moves the
    same rows and gets the same gate.

    @integration
    Scenario: Searching waits for a pending save
      Given I have edited a cell and the save has not finished
      Then I cannot change the search until it has
      And once it has saved I can search again

  Rule: Changing the search clears the row selection

    Rows are selected by their position in the grid. A search replaces which
    records occupy those positions, so a selection made before it would, after
    it, name different records — and deleting would delete rows the user never
    picked. Paging already clears the selection for this reason.

    @integration
    Scenario: A selection made before a search does not survive it
      Given I have selected a row
      When I search for something that matches different records
      Then nothing is selected
      And I am not offered the delete action for rows I can no longer see

  Rule: Rows cannot be added while a search is active

    Every way of adding a row appends an empty or unrelated row to the end of
    the dataset, which by construction does not match the search — so it would
    be created and immediately vanish. All three ways are withdrawn together:
    the add-row button, the trailing empty row at the end of the grid, and
    adding rows from a CSV file. All three return once the search is cleared.

    @integration
    Scenario: No way to add a row is offered during a search
      When I search for "escalation"
      Then the add-row button is not offered
      And the trailing empty row is not shown
      And adding rows from a CSV file is not offered

    @integration
    Scenario: The ways to add a row go the moment I start typing
      When I type a search term but the search has not run yet
      Then the add-row button is not offered
      And adding rows from a CSV file is not offered
      # The search box waits for a pause in typing before it runs. Leaving the
      # add-row affordances up during that pause offers a row that the search
      # arriving a moment later will remove from the grid — the user adds a row
      # and watches it disappear, with nothing on screen connecting the two.

    @integration
    Scenario: An import already open when the search lands is withdrawn too
      Given I have opened the CSV import
      When a search takes effect
      Then the import is withdrawn
      # Withdrawing only the button leaves the door open behind it. Rows
      # imported through it land at the end of the dataset, outside the matches
      # on screen.

    @integration
    Scenario: An import withdrawn by a search does not reopen when I clear it
      Given the CSV import was withdrawn by a search
      When I clear the search
      Then the import stays closed until I ask for it again
      # Withdrawing the import unmounts it without recording that it closed, so
      # the flag saying it is open outlives the dialog. Clearing the search
      # would then reopen it on its own, seconds after the user last touched
      # it, and empty of whatever they had selected in it.

    @integration
    Scenario: Clearing the search offers adding rows again
      Given I have searched for "escalation"
      When I clear the search
      Then I am offered the ways to add a row that I had before searching
      # "That I had" is the whole assertion: the add-row button and trailing row
      # live on the LAST page, so returning the user to page 1 rather than the
      # page they searched from withdraws them for the rest of the session. A
      # search must not cost the user their place.

  Rule: A dataset too large to scan is refused, not half-searched

    Finding matches means reading the dataset's rows. Past what the platform
    will read for one search, returning the matches found so far would be a
    wrong answer wearing the clothes of a right one — the user cannot tell an
    empty result from an abandoned scan. The search is refused with its own
    reason, distinct from the one shown when a dataset is too large to export.

    How much a search reads is two numbers, not one. A row count bounds how many
    records are offered to the match test; the bytes those rows occupy bound how
    much has to be pulled out of storage and parsed to produce them. Nothing
    constrains the two to agree: a row is whatever columns it was given, and the
    platform accepts rows from a handful of bytes up to a chunk's worth. A row
    count alone therefore lets a narrow dataset be refused while a dataset many
    times more expensive to scan is allowed through.

    @unit
    Scenario: A dataset over the row limit refuses the search
      Given a dataset with more rows than one search will read
      When a search is run against it
      Then the search is refused as too large to search
      And no partial set of matches is returned

    @unit
    Scenario: A dataset within the row limit but over the byte limit refuses the search
      Given a dataset with few enough rows for one search to read
      But whose rows occupy more bytes than one search will read
      When a search is run against it
      Then the search is refused as too large to search
      And no partial set of matches is returned
      # The dimension that costs a search is bytes pulled out of storage and
      # parsed, not records counted. A dataset of wide rows is under the row
      # limit and still the most expensive thing the search will be asked to
      # read.

    @unit
    Scenario: A dataset too large to search is refused before any of it is read
      Given a dataset too large for one search to read
      When a search is run against it
      Then no chunk of the dataset is read from storage
      # Both limits are known from what the dataset records about itself, so the
      # refusal costs nothing. Discovering it partway through means the work the
      # limit exists to prevent has already been done.

    @unit
    Scenario: A scan that outgrows the limit while it runs is stopped part-way
      Given a dataset just inside what one search will read
      And rows are still being written to it while the search runs
      When the search has read more than one search will read
      Then the search is refused as too large to search
      # The limits are checked against what the dataset said about itself before
      # the scan started. A dataset filling up during the scan passes that check
      # and then outgrows it, so what is actually read has to be counted too —
      # otherwise the scan runs as long as the writer keeps writing.

    @unit
    Scenario: A chunked dataset that records no size is bounded by the row limit alone
      Given a chunked dataset that records no size in bytes
      And with more rows than one search will read
      When a search is run against it
      Then the search is refused as too large to search
      # A dataset written before its size was recorded has none. A byte limit
      # reading a missing size as zero would wave those through as the smallest
      # datasets in the platform, so the row limit has to keep holding on its
      # own terms. It is not the only thing holding — see the scenario below.

    @unit
    Scenario: A dataset that records no size is still bounded by the bytes the scan reads
      Given a chunked dataset that records no size in bytes
      And with few enough rows for one search to read
      But whose rows occupy more bytes than one search will read
      When a search is run against it
      Then the search is refused as too large to search
      And no partial set of matches is returned
      # Sizes recorded against a dataset are numbers a writer wrote down, absent
      # on rows written before sizes were kept and on offsets a half-finished
      # migration left behind. A byte limit judged only on those holds
      # everywhere except on the damaged and legacy rows — which is where an
      # unbounded read is reachable at all. So the scan measures the chunks it
      # reads and is held to the limit on those, refusing once it has gone past
      # rather than reading on to the end.

    @unit
    Scenario: A search counts the bytes storage handed it, not a re-encoding of the rows
      Given a chunked dataset whose chunks storage reports in bytes as it reads them
      When a search is run against it
      Then the bytes the scan is held to are the ones storage read
      And no chunk is re-serialised to weigh it
      # The file in storage is JSONL; weighing the parsed rows as one JSON array
      # measured a different encoding and cost more CPU than the parse itself.

    @unit
    Scenario: The refusal has its own words, not the export refusal's
      Given a search was refused because the dataset is too large
      Then the user is told the dataset is too large to search
      And is not told something about exporting instead
      # Separate codes because the message registry is keyed by code: reusing
      # the export refusal would answer a search with export copy.

    @integration
    Scenario: A refused search does not leave unsearched rows on screen as if they matched
      Given I am looking at a dataset
      When I search it and the search is refused
      Then the rows I was looking at before the search are withdrawn
      And the record count does not report a number of matches
      # The rows on screen were read BEFORE the search and never matched
      # against it. Left in place under a search box, with a count chip
      # reporting them, the screen reads as a finished search that found them —
      # a wrong answer wearing the clothes of a right one, which is the same
      # failure this Rule refuses a partial scan to avoid. The refusal is
      # announced once in a toast that dismisses; what is left on screen has to
      # go on being true after it does.

  Rule: Each dataset is opened unsearched

    A search belongs to the dataset it was typed against. The editor is not torn
    down when the user moves between datasets — the same grid stays on screen
    and the dataset under it changes — so a search left in the box would narrow
    the next dataset by a word nobody typed against it, at a page it may not
    have, with the previous dataset's size still shown as the total. Rows would
    be missing and nothing on screen would say why.

    @integration
    Scenario: Opening another dataset starts it unsearched
      Given I have searched one dataset
      When I open a different dataset without leaving the editor
      Then the search box is empty and the whole dataset is shown
      And I am on its first page
      And the record count reports that dataset's own size

  Rule: A row edited out of its matches stays on screen

    Editing a matching row so that it no longer contains the searched text
    leaves it in the grid until the next search. The alternative is to remove it
    the moment the edit saves, which takes the row out from under the cursor of
    the person who is still working in it — and strands any further edit to the
    same row, whose position in the grid has just been taken by another. The
    grid answers the search as it was run; running it again re-answers it.

    @integration
    Scenario: A row edited so it no longer matches is not pulled out from under me
      Given I have searched for "escalation"
      When I edit the matching row so it no longer contains "escalation"
      Then the row is still there with what I typed in it

  Rule: Search is offered for saved datasets only

    Search narrows a dataset by asking the server for the matching rows. A
    dataset being drafted in the editor has never been saved, so there is no
    server to ask and every row is already on screen — the affordance would
    promise something it could not do. The draft editor keeps its unfiltered
    grid and its ways of adding rows.

    KNOWN GAP: the workflow dataset modal opens saved datasets and drafts
    through the same dialog, so the search box appears in one and not the other
    with nothing on screen explaining the difference. Closing it means selecting
    rows by identity rather than by grid position, which is a larger change than
    this one.

    @integration
    Scenario: A draft dataset offers no search
      Given I am editing a dataset that has not been saved
      Then I am not offered a way to search it
      And I am still offered the ways to add a row

  # ============================================================================
  # Inline cell editing
  # ============================================================================

  @integration
  Scenario: Edit a cell inline
    When I double-click a cell
    Then an editor opens over the cell with the current value
    When I type a new value and press Enter
    Then the cell shows the new value

  @integration
  Scenario: Escape cancels a cell edit
    When I double-click a cell and type a new value
    And I press Escape
    Then the cell keeps its original value

  @integration
  Scenario: Boolean cells validate input
    Given the dataset has a "passed" column of type boolean
    When I edit a "passed" cell and enter "maybe"
    Then the editor shows that the value is invalid
    And the value is not saved until corrected

  @integration
  Scenario: Number cells validate input
    Given the dataset has a "score" column of type number
    When I edit a "score" cell and enter "abc"
    Then the editor shows that the value is invalid
    And the value is not saved until corrected

  # ============================================================================
  # Autosave
  # ============================================================================

  @integration
  Scenario: Cell edits autosave to the dataset
    When I edit a cell and press Enter
    Then the change is saved to the dataset automatically
    And the editor shows a saving indicator while the save is in flight
    And the indicator confirms when the save completes

  @integration
  Scenario: A failed save is visible, never silent
    Given saving to the server fails
    When I edit a cell and press Enter
    Then the editor shows that saving failed
    And my edit is not silently discarded

  # ============================================================================
  # Rows
  # ============================================================================

  @integration
  Scenario: Add a new row
    When I click "Add row"
    Then an empty row appears at the bottom of the table
    And no cell is forced into edit mode

  @integration
  Scenario: Select and delete rows
    When I select two rows with their checkboxes
    And I delete the selected rows
    Then the rows are removed from the table
    And the deletion is saved to the dataset

  @integration
  Scenario: Ticking a row keeps the keyboard on its checkbox
    Given the keyboard is on a row's checkbox
    When I tick it with Space
    Then the row is selected
    And the keyboard is still on that checkbox

  @integration
  Scenario: Bulk delete removes exactly the ticked rows
    Given a saved dataset with two rows
    And a third row typed into the trailing row and saved
    When only the third row is ticked and deleted
    Then the deletion sent names the third row's own id
    And the second row stays in the table

  # Rows added in the editor persist to the database under their
  # client-generated id, so deleting them must send a real server deletion
  # too. Treating any client-generated id as "never saved" left deleted rows
  # in the database and they reappeared on reload.
  @integration
  Scenario: Deleting a row that was added and saved in the editor persists
    Given I added a row and gave it a value so it saved to the dataset
    When I select that row and delete it
    Then a server deletion is queued for that row
    And the row does not reappear when the dataset is reopened

  # ============================================================================
  # Columns
  # ============================================================================

  @integration @unimplemented
  Scenario: Edit columns from the editor
    When I open the column editor
    And I add a column "context" of type string
    And I save
    Then the table shows the new "context" column
    And the column change is saved to the dataset

  @integration @unimplemented
  Scenario: Saving column changes never fails silently
    Given saving column changes is blocked for any reason
    When I save the column editor
    Then I see why the save did not happen
    And the editor does not pretend the save succeeded

  # ============================================================================
  # CSV
  # ============================================================================

  @integration @unimplemented
  Scenario: Add rows from a CSV file
    When I upload a CSV file with matching columns
    Then the rows from the file are appended to the dataset

  @integration @unimplemented
  Scenario: Download the dataset as CSV
    When I download the dataset as CSV
    Then I get a CSV file with all columns and records

  # ============================================================================
  # Running an experiment
  # ============================================================================
  # The legacy Batch Evaluation drawer is gone. The editor offers a single
  # Run experiment action that seeds the evaluations workbench with this
  # dataset, the same workbench used everywhere else.

  @integration
  Scenario: Run an experiment from a dataset
    Given I am editing a saved dataset
    When I click "Run experiment"
    Then I am taken to a new experiment workbench seeded with this dataset

  @integration
  Scenario: An edited dataset's typed name and column are the ones applied
    Given the dataset editor opened on an existing dataset and its values loaded
    When its name and a column name are edited and applied
    Then the applied dataset carries the typed name and column

  @integration
  Scenario: The dataset editor hands back each edited column with the caller's id for it
    Given the dataset editor opened on columns that carry the caller's ids
    When one column is renamed and another is added, then applied or saved
    Then the renamed column comes back with its original id
    And the added column comes back without one
    And the saved column list carries no ids

  @unit
  Scenario: A save that deletes one column and renames another keeps the renamed column's values
    Given a saved dataset with columns "first" and "second", each holding values
    When one save deletes "first" and renames "second" to "renamed"
    Then the save names the rename from "second" to "renamed"
    And every row of "renamed" holds the values "second" held
    And the values of "first" are gone
    And a save that names no renames pairs leftover columns by position, as before
    And this holds whether the rows are stored in Postgres, in chunked files or in a single file from an earlier release

  @unit
  Scenario: A dataset save does not undo a column edit that committed while it ran
    Given a saved dataset with columns "input" and "expected_output"
    And a save that renames the dataset is running
    When another save commits the columns "later" before the first save writes the name
    Then the dataset has the new name
    And its columns are still "later"

  @integration @unit
  Scenario: A record write that arrives during a column edit waits for it and is refused when keyed by a removed column
    Given a saved dataset with columns "input" and "expected_output"
    And a column edit that deletes "input" and renames "expected_output" to "reference" is running
    When a record write keyed by "input" and "expected_output", naming those columns, arrives
    Then the write waits until the column edit has committed
    And it is refused as "dataset_stale_columns"
    And every row of "reference" still holds the values "expected_output" held
    And the same write re-keyed to "reference" and sent again is stored

  @unit
  Scenario: A record write keyed by columns a later edit swapped is refused
    Given a saved dataset with columns "first" and "second"
    And a column edit renames "first" to "second" and "second" to "first"
    When a record write naming the columns "first" then "second" arrives
    Then it is refused as "dataset_stale_columns"
    And a write naming the columns in their current order is stored
    And the workbench, refused after its own reorder, sends the same record again under the new order

  @unit
  Scenario: A column edit that moves no values leaves the stored records untouched
    Given a saved dataset whose records are stored in Postgres
    When a save only changes a column's type, reorders the columns or adds one
    Then the new columns are stored
    And no record is rewritten

  @unit
  Scenario: A column rename that does not match the dataset is refused
    Given a saved dataset with columns "input" and "expected_output"
    When a save names a rename from a column the dataset lacks, to a column the save lacks, or names a column in two renames
    Then the save is refused as "validation_error"
    And the stored columns and records are unchanged

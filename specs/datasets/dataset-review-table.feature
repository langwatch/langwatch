Feature: Reading a dataset: filter by column, hide columns and read a whole row
  As someone reviewing a dataset on its page
  I want to narrow rows by a column, hide columns I do not need and read one row in full
  So that I can find and read the rows that matter without leaving the table

  Rule: A column filter narrows the whole dataset, not just the rows loaded

    @unit
    Scenario: A column filter keeps the rows whose cell contains the text
      Given a row whose "label" cell holds "Spam"
      When the rows are filtered with "label" containing "spa"
      Then the row is kept

    @unit
    Scenario: A column filter can ask for an exact value
      Given a row whose "label" cell holds "Spam"
      When the rows are filtered with "label" being "spam"
      Then the row is not kept
      And a filter of "is" with an empty value finds rows with an empty cell

    @unit
    Scenario: Column filters and search text narrow together
      Given a column filter on "label" and a search text
      Then a row must satisfy every filter and the text

    @unit
    Scenario: A column filter finds rows beyond the first page on a chunked dataset
      Given a dataset in object storage whose matches lie in later chunks
      When a page is read with a column filter and no search text
      Then the matches are returned and counted

    @unit
    Scenario: A column filter finds rows beyond the first page on a postgres dataset
      Given a dataset in the database
      When a page is read with a column filter and no search text
      Then the matches are returned and counted

    @unit
    Scenario: A column filter finds rows beyond the first page on a single-file dataset
      Given a dataset stored as one file
      When a page is read with a column filter and no search text
      Then the matches are returned and counted

    @unit
    Scenario: A column filter on a dataset over the row limit refuses the read
      Given a dataset with more rows than one scan may read
      When a page is read with a column filter
      Then the read is refused whole

    @unit
    Scenario: The editor page read forwards column filters
      Given the editor asks for a page with column filters
      Then the filters reach the page read

    @integration
    Scenario: Filtering from a column header asks the server for the matches
      Given a dataset page with more rows than one page
      When I filter the "label" column by typing text and applying it
      Then the server is asked for the filtered rows and the count reads "N of total records"

    @integration
    Scenario: A value seen in the rows loaded can be picked in one click
      Given a column holding a few short values
      When I open its filter and pick a value
      Then the rows are filtered to exactly that value

    @integration
    Scenario: Two filters and a search narrow together and each can be removed
      Given a filter on two columns and a search text
      When I remove one filter chip
      Then the other filter and the search stay on
      And Clear filters removes every column filter but keeps the search text

    @integration
    Scenario: No way to add a row is offered while filtered
      Given the dataset fits on one page
      When a column filter is on
      Then Add row and Add rows are withdrawn

    @integration
    Scenario: Filters wait for pending saves
      Given an edit is still being saved
      Then applying or removing a filter is disabled

    @integration
    Scenario: An edit made while a read is loading is kept
      Given a filter or search read is still loading
      When I edit a cell and the rows then land
      Then the edit is saved, whether its row stays on the page or leaves it

    @unit
    Scenario: At most 50 column filters are accepted
      Given 50 column filters are set
      When a filter on another column is added
      Then it is refused and the reader is told why, while replacing or removing still works

    @integration
    Scenario: A missing cell is empty, whatever the column is called
      Given a column named like an Object member and a row without that cell
      Then the cell is empty and no inherited value is offered as a filter pick

    @unit
    Scenario: A filter does not match digits that formatting would change
      Given a stored number too large to survive re-serialising
      When a contains filter asks for the rounded digits
      Then the row does not match

    @unit
    Scenario: The browser and the server show a cell as the same text
      Given the same stored value on both sides
      Then both read it as the one text the contract gives

    @integration
    Scenario: Applying an empty filter changes nothing
      Given a dataset on its second page with a row ticked
      When Apply is pressed with an empty box
      Then the page and the ticked row stay as they were

    @integration
    Scenario: A filter that matches nothing says so plainly
      When a column filter matches no rows
      Then the grid says no records match these filters and offers Clear filters

    @integration
    Scenario: Typing a space in the filter box works while a cell is selected
      Given a cell is selected
      When I open a column filter and type "two words"
      Then the box holds "two words"

    @integration
    Scenario: A filter on a column that is gone is dropped
      Given a filter on a column
      When the dataset no longer has that column
      Then the filter is removed

    @integration
    Scenario: A filter change re-reads and removing it returns to the unfiltered read
      Given the real client with a faked network
      When a filter is applied and then removed
      Then the filtered read is sent once and the unfiltered read is served again

    @integration
    Scenario: Selecting rows says the selection is for this page
      Given a dataset of more than one page
      When I tick a row
      Then the bar reads "1 selected on this page"

    Rule: Columns can be hidden and stay hidden

    @unit
    Scenario: Hidden columns read back safely
      Given stored hidden columns that are corrupt, stale or cover every column
      Then nothing is hidden, stale names are dropped and every column shows

    @integration
    Scenario: Hiding a column removes it from the grid and the choice is remembered
      Given a dataset with several columns
      When I hide a column from the Columns menu and reload
      Then it is still hidden, the hidden count is shown and Show all brings it back

    @integration
    Scenario: Hidden columns belong to the signed-in reader
      Given a column is hidden by one reader
      When another reader signs in while the grid stays open
      Then the new reader's own choice shows and the first reader's names are not written to it

    @integration
    Scenario: The last visible column cannot be hidden
      Given every other column is hidden
      Then the remaining column is locked in the menu

    @integration
    Scenario: The CSV download still has every column
      Given a column is hidden
      When I download the CSV
      Then every column is in it

    Rule: A row opens in a side panel

    @integration
    Scenario: A row opens from its button and by Shift+Enter
      Given a dataset with rows
      When I press the open button of a row
      Then the panel shows every column of that row in full
      And Shift+Enter on a selected cell opens the same panel

    @integration
    Scenario: Previous and next follow the filtered order across pages
      Given a filter whose matches span two pages
      When I go next from the last row of page one
      Then the first row of page two is shown

    @integration
    Scenario: The panel's title keeps to the row on screen while a read loads
      Given the panel is open
      When another page, a page size or a filter is still loading
      Then the title still gives the open row's own place and total

    @integration
    Scenario: Previous and next wait while another read loads
      Given the panel is open on the last row of a page
      When the pager's read is still loading
      Then going next is disabled until the read lands

    @integration
    Scenario: The panel shows an unsaved edit
      Given a cell was just edited
      When I open its row
      Then the panel shows the edited value

    @integration
    Scenario: The panel formats a value only when it changes
      Given the panel is open on a row with a large JSON cell
      When the grid re-renders without the value changing
      Then the value is not formatted again

    @integration
    Scenario: Escape cancels a cell edit and leaves the panel open
      Given the panel is open and a cell is being edited
      When I press Escape
      Then the edit ends and the panel stays

    @integration
    Scenario: The panel closes when a filter read fails
      Given the panel is open
      When a filter is applied and the read fails
      Then the panel is closed

    @integration
    Scenario: The open row is marked
      Given the panel is open
      Then its row is marked as current

    @integration
    Scenario: The lent grid is unchanged
      Given the grid is used with a dataset but without the reading tools
      Then it has no filter, Columns menu or open button

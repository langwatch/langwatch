Feature: Sorting a dataset's rows and opening one row from the grid
  The dataset page sorts its rows by one column, next to the column filters, and
  the order holds across every page, not only the one on screen. Each row offers
  an open control at its far end on hover, without moving any column.

  Rule: A page read orders the whole dataset by one column

    @unit
    Scenario: Rows sort by one column across every page
      Given a dataset whose rows are stored out of order
      When a page is read sorted by one column ascending
      Then the page holds the rows that come first in that order, not the first stored rows
      And the total still counts every row

    @unit
    Scenario: Numbers sort as numbers and empty cells go last
      Given a column holding "10", "9", an empty cell and "item 2" and "item 10"
      When the rows are sorted ascending and then descending
      Then "9" comes before "10" ascending and "item 2" before "item 10"
      And the numbers come before the words in both directions
      And the empty cell is last in both directions

    @unit
    Scenario: A long run of digits that is not a number sorts as text at once
      Given a column holding "1.5e3", "-.5", "42" and a 20,000 digit run ending in a letter
      When the rows are sorted ascending
      Then "1.5e3", "-.5" and "42" sort as numbers and the digit run sorts as text
      And the sort finishes within a second

    @unit
    Scenario: A sort on a column the rows do not have keeps the stored order
      Given a sort on a column no row holds
      When a page is read
      Then the rows are listed as they are stored

    @unit
    Scenario: Rows that tie keep their stored order across pages
      Given rows that share the sorted value
      When the pages are read one after another
      Then every row is listed once, ties in stored order

    @unit
    Scenario: A sort with no column or an unknown direction is refused
      Given a read asking a sort with an empty column or a direction other than asc or desc
      When the input is checked
      Then the read is refused before any row is read

    @unit
    Scenario: A sort combines with the column filters
      Given a filter on one column and a sort on another
      When a page is read
      Then only matching rows are listed, in the sorted order

    @unit
    Scenario: A dataset too large to search refuses a sort
      Given a dataset with more rows than one search will read
      When a page is read sorted by a column
      Then the read is refused with dataset_too_large_to_search

  Rule: The header offers the sort beside the filter

    @integration
    Scenario: The sort control cycles ascending, descending and off
      Given the dataset page shows its column headers
      When the user clicks a column's sort control three times
      Then the read asks for that column ascending, then descending, then no order

    @integration
    Scenario: A refused sort says so in the grid and can be cleared
      Given the dataset page with no search and no column filter
      When the user sorts a column and the server refuses the sorted read
      Then the grid shows no rows and says the dataset could not be sorted
      And clicking "Clear sort" reads the rows again in stored order

  Rule: The open control floats over the row's last cell

    @integration
    Scenario: The open control sits at the row's far end and opens only that row
      Given the dataset page with the row panel available
      When the user clicks the open control of the second row
      Then the row panel opens on the second row
      And the selection column is no wider than the checkbox

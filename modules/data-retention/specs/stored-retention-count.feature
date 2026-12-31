Feature: Stored retention is counted per project and table
  Every stored row carries the days it is kept, stamped when it was written. ClickHouse deletes it
  on that stamp, whatever the project's setting says today. Counting the stamps per project and
  table, next to the setting, shows which rows leave too early before they do. The count reads
  days, dates and row counts only, never what a row holds. It asks the server which tables hold a
  retention column, so a table missing from the retention table list is counted too, and marked.

  @integration
  Scenario: Every stored stamp is counted beside the project's setting
    Given a project keeps its traces for 371 days
    And one table holds its rows stamped for 308 days and for 371 days
    When its stored retention is counted
    Then both stamps are answered with their row counts beside the 371 days of the setting
    And the 308 day stamp is marked as shorter than the setting
    And a stamp of more days than the setting is marked as longer

  @integration
  Scenario: Rows already past their date are counted apart
    Given a row stamped for 30 days is 40 days old and still stored
    When its stored retention is counted
    Then it is counted as past its date
    And a row kept forever is never counted as past its date

  @integration
  Scenario: The event log is counted per category
    Given the event log holds trace events, scenario events and events that are never deleted
    When its stored retention is counted
    Then each kind is compared with its own setting
    And events that are never deleted are compared with forever

  # An id index row outlives its source by a week, and marks "kept forever" as 65535 days.
  @integration
  Scenario: An id index is counted beside its source's setting
    Given an id index holds rows on fewer days than the setting, and rows it keeps forever
    When its stored retention is counted
    Then its rows are compared with the setting its source table follows
    And its rows kept forever are answered as 0 days
    And a row counts as past its date a week after its days have passed

  @integration
  Scenario: The event log's id index is counted per category
    Given the event log's id index holds trace events and events of a kind that is never deleted
    When its stored retention is counted
    Then the trace events are compared with the traces setting
    And the kind that is never deleted is compared with forever

  @integration
  Scenario: An event of a kind with a fixed period is not counted
    Given the event log and its id index hold a project's sign-up card and digest send events
    When its stored retention is counted
    Then none of them is compared with the project's setting

  @unit
  Scenario: An id index that copies no retention is compared with forever
    Given an id index of the gateway stamps every row as kept forever
    When its stored retention is counted
    Then it is compared with forever

  @integration
  Scenario: A table in no retention list is counted and marked
    Given a table with a retention column is in no retention list
    When stored retention is counted
    Then its rows are compared with the traces setting
    And the table is marked as not listed

  @integration
  Scenario: A table without its delete rule is counted and marked
    Given a table has a retention column and no rule that deletes by it
    When stored retention is counted
    Then its rows are counted by the time its partitions use
    And the table is marked as having no delete rule

  @integration
  Scenario: Another project's rows are not counted
    Given two projects hold rows in one table
    When one project's stored retention is counted
    Then only its own rows are counted

  @unit
  Scenario: The oldest stored day and the days that may be missing are answered
    Given a project created 400 days ago keeps its traces for 371 days
    And its oldest stored row in a table is 308 days old
    When its stored retention is counted
    Then the oldest day is answered
    And 63 days are answered as the most that can be missing

  @unit
  Scenario: Days before the project was created are never missing
    Given a project created 100 days ago keeps its traces for 371 days
    And its oldest stored row is 100 days old
    When its stored retention is counted
    Then no day is answered as missing

  # The usage meter keeps the day of every billed event for 13 months, on LangWatch Cloud. It is the
  # day the event arrived, and a row's day is the day it started. So a day whose events all started
  # two days or more earlier reads as gone while its rows are stored: check it before acting on it.
  # So does a day of new events on an older trace or run, or of evaluations written again later.
  @unit @integration
  Scenario: Days with metered events and no stored row are answered as gone
    Given the usage meter counted a project's events on a day its setting still keeps
    And a table those events are stored in holds no row of that day or the day before
    When its stored retention is counted
    Then the day is answered as gone, with its number of events
    And days the setting no longer keeps, and today, are left out

  @unit
  Scenario: A table that lost every row of a project is answered too
    Given the usage meter counted a project's spans on a day its setting still keeps
    And the spans table holds no row of the project
    When its stored retention is counted
    Then the table is answered with no stamp and the gone day

  @unit
  Scenario: A meter that cannot be read is named and answers no gone day
    Given the usage meter cannot be read
    When stored retention is counted
    Then the stamps are counted, no gone day is answered and the meter is named as not read

  @unit
  Scenario: A table that cannot be read is named and the rest are counted
    Given reading one table fails
    When stored retention is counted
    Then the other tables are counted
    And the failed table is named as not read

  @unit
  Scenario: A table read in parts is counted as one read whole
    Given reading a project's rows in one table stops at its limit
    When its stored retention is counted
    Then the table is read one partition at a time
    And the counts, days and gone days are those of one read
    And a project with a partition that cannot be read is named as not read, without a count

  @unit
  Scenario: What a count does not reach in its time is named
    Given one table and the usage meter do not answer in time
    When stored retention is counted
    Then the tables read by then are counted
    And that table, the ones not reached and the meter are named as not read

  @unit
  Scenario: Projects on their own ClickHouse server are counted there
    Given one project's organization has its own ClickHouse server
    When stored retention is counted for it and a project on the shared server
    Then each project's rows are read on its own server

  @unit
  Scenario: A project that cannot be counted is named
    Given one project has no project row and another's server cannot be resolved
    When stored retention is counted
    Then both are named as not read, and neither is compared with a default setting

  @unit
  Scenario: Without the settings every project is named unread
    Given the projects' retention settings cannot be read in the time of the call
    When the projects are counted
    Then no count is answered and every project is named as not read

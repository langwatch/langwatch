Feature: A statement that reads no joined column of a view does not run the view's join
  coding_session_events gives each row the attributes declared for its turn through a LEFT JOIN with
  the session's declarations. A view runs its join on every read, so a statement that never reads
  Attributes paid for it too, and so did the completeness report behind it. Such a statement is sent
  to the view's unjoined twin, which holds the same rows without the join. Whether a column is read
  comes from the validator's walk, and any doubt keeps the join. Why:
  modules/analytics/adrs/012-lwql-skip-unused-view-join.md.

  @unit
  Scenario: A statement that reads no joined column is sent to the unjoined twin
    Given statements over coding_session_events that never name Attributes, bare, aliased, database-qualified, behind a WITH, in a UNION, in a self-join and with a bare count(*)
    When they are sent
    Then every read of the view is the unjoined twin, under the name it was written with

  @unit
  Scenario: A statement that may read a joined column keeps the join
    Given statements that read Attributes in the projection, through an alias, a subquery, a WITH, a UNION branch, USING, a filter, ORDER BY, LIMIT BY, a window, a lambda or a subcolumn
    And statements with a star, a COLUMNS matcher, the view's row named as a value, columns named by position or a NATURAL JOIN
    When they are sent
    Then each is sent as written

  @unit
  Scenario: A view read twice keeps both joins when either read uses a joined column
    Given a statement that reads coding_session_events twice, once with Attributes and once without
    When it is sent
    Then both reads keep the join

  @unit
  Scenario: A name the unjoined twin would break keeps the join
    Given a statement that names a column as database.view.column, a WITH or a SELECT alias spelt like the view, the view in quotes, or a FROM where two sources would take the view's name
    When it is sent
    Then it is sent as written

  @unit
  Scenario: A member window's own star does not keep the join
    Given an aggregate's statement that never names Attributes, scoped to its members' windows
    When it is sent
    Then the view inside the window is the unjoined twin

  @unit
  Scenario: Only a join proven to match at most one row has an unjoined twin
    Given the LangWatchQL catalog
    Then coding_session_events alone has an unjoined twin
    And the twin's columns are the view's own without Attributes, read from the same table with no join
    And coding_tool_results, whose join can match several request bodies, is always read with its join

  @unit
  Scenario: The completeness report leaves out the join by the same rule
    Given a windowed statement over coding_session_events
    When its completeness report is read
    Then the report reads the unjoined twin, whether or not the statement itself reads Attributes

  @unit @integration
  Scenario: A read the unjoined twin cannot answer yet is sent with its join
    Given a deployment whose unjoined twin is missing or not granted yet
    When a statement that reads no Attributes runs
    Then it is answered by the view with its join

  @unit
  Scenario: A caller cannot read the unjoined twin directly
    Given a statement that names coding_session_events__unjoined
    Then the validator refuses it

  @unit
  Scenario: An unjoined twin is judged by its own columns
    Given an unjoined twin that ClickHouse reports without the joined columns
    Then the reconvergence check leaves it alone
    And it names the twin as drift once it is missing or lacks another column of the view

  @integration
  Scenario: The unjoined twin gives the same answers as the view
    Given sessions with several declarations, with none, and with rows and declarations written twice
    When statements that read no Attributes run on the view as written and as sent
    Then both give the same rows

  @integration
  Scenario: An unused join is not read
    Given a project with a long history of declarations
    When a statement that reads no Attributes runs as written and as sent
    Then the statement as sent reads fewer rows, by at least the declarations
    And with a window it reads only the window's rows

  @integration
  Scenario: The unjoined twin returns only the calling tenant's rows
    Given rows seeded for two tenants
    When one tenant reads the unjoined twin
    Then it returns rows, and every row is that tenant's

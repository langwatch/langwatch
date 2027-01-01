Feature: Stored-retention changes start a few at a time on the shared ClickHouse servers

  A saved period reaches stored data through updates of the stored rows: one per
  table of the category, one per id index, and one on the event log. ClickHouse
  runs updates in the background and slows down when a table has many unfinished
  ones, so many projects' changes must not all start together.

  A table with no row to change gets no update. On the shared servers one change
  starts at a time across every worker, and none starts while any one table has 30
  unfinished retention updates, whichever projects they are for. 30 leaves room
  under 100, the number to stay below, for deletions and other updates of the same
  tables. A change that cannot start waits on the queue, like one refused by a
  rewrite of its own rows still running, and is never dropped.

  The limit is counted at the start of each change, and one change adds at most
  one update to a table. So a table goes past 30 only when a change is still
  starting five minutes on, a server does not list the last update yet, or a
  project moves between servers while its change starts: by one each time. An operator's own updates are counted but not held back.

  An organization on its own ClickHouse server never waits for another's changes.

  Background:
    Given an organization on a paid plan with stored data

  @integration
  Scenario: A table without a row to change gets no update
    Given a project with old spans on another period and no other stored data
    When its traces are raised or applied to a new period
    Then only the spans table is updated
    And the change is recorded as applied

  @integration
  Scenario: A row of another project or on the new period already starts no update
    Given a project whose traces all have the new period
    And another project with traces on an older period
    When the first project's traces are raised to the new period
    Then no table is updated

  @unit
  Scenario: A look for rows that fails sends the update
    Given the server cannot say whether a table has a row to change
    When the project's traces are raised
    Then the table is updated

  @unit
  Scenario: Every replica is asked whether a row has to change
    Given a server of three replicas
    When the project's traces are raised
    Then the look for rows and the count of unfinished updates each ask all three

  @unit
  Scenario: A replica that is away leaves the unfinished updates uncounted
    Given a server of three replicas, one of them away
    When the unfinished retention updates are counted
    Then the count fails, so a change waits

  @unit
  Scenario: Servers that cannot be asked together are counted on the one reached
    Given an installation of three replicas without a cluster that reads them all
    When the unfinished retention updates are counted
    Then the replica that is reached answers alone

  @integration
  Scenario: Unfinished updates are counted over every project
    Given three projects each with an unfinished retention update of the same table
    And an unfinished update of another kind on that table
    When the unfinished retention updates are counted
    Then the answer is three
    And it is zero once they finish

  @unit
  Scenario: A change waits while a table has the most unfinished updates allowed
    Given one table of the shared servers has the most unfinished retention updates allowed
    When the command to raise or apply a project's traces runs
    Then it waits, as a wait the queue does not count as an attempt
    And no stored row is rewritten and no applied fact is recorded

  @unit
  Scenario: A change waits when the unfinished updates cannot be counted
    Given the unfinished retention updates cannot be counted
    When the command to raise a project's traces runs
    Then it waits, and no stored row is rewritten

  @unit
  Scenario: Changes that ask at the same moment start one at a time
    Given room for one more change
    When several projects' changes ask at the same moment
    Then one starts and the others wait

  @unit
  Scenario: A change asks again within seconds while another is only being started
    Given another project's change is being started
    When the command to raise a project's traces runs
    Then it waits three to six seconds, and no stored row is rewritten

  @unit
  Scenario: A change that fails lets the next one start
    Given a change that fails while it starts
    When another project's change asks
    Then it starts

  @unit
  Scenario: A project on its organization's own ClickHouse server is not slowed by others
    Given one table of the shared servers has the most unfinished retention updates allowed
    And the project's data is on its organization's own ClickHouse server
    When the command to raise or apply the project's traces runs
    Then its stored rows are rewritten at once

  @unit
  Scenario: Applying one project's period directly is recorded when there is no room
    Given one table of the shared servers has the most unfinished retention updates allowed
    When a member applies a project's traces period to its existing data
    Then the ask is recorded for that project and category, and no stored row is rewritten

  @integration
  Scenario: One holder at a time may start a change
    Given a worker holds the right to start a change
    When another worker asks for it
    Then it is refused until the first gives it back or its time runs out
    And a worker whose time ran out cannot give back another's

  @unit
  Scenario: Redis that does not answer holds no change up
    Given Redis keeps the calls of the lease waiting
    When a worker asks for the right to start a change, or gives it back
    Then the call fails within seconds
    And a right that arrives late is given back

  @integration
  Scenario: Waiting changes all apply in the end
    Given more projects with a waiting change than may be unfinished at once
    When their updates finish one after the other
    Then every change is applied once
    And no table ever had more unfinished retention updates than allowed

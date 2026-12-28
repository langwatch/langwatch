Feature: Moving groups of organizations to a placement while the platform runs

  A placement is one database on a managed ClickHouse server that many organizations share
  (clickhouse-placement.feature). Organizations that are on the shared server move there a group at
  a time, with the move that takes one organization to a server of its own
  (clickhouse-live-switch.feature): copy, deltas, a hold of 15 seconds at most, a comparison of
  both servers, and one switch.

  One record in Postgres, by the placement's reserved id, names the organizations of the group. So
  a process reads who moves and how in one moment. A group switches as a whole or not at all.

  Organizations on the list of those that stay are never moved. The old server keeps every row.

  Background:
    Given a shared ClickHouse configured via CLICKHOUSE_URL
    And the placement "placement_free1" has a live route

  # ---------------------------------------------------------------------------
  # What a process does while a group moves
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Only the writes of a group's members go through its move
    Given a group with "org_1" moves to the placement
    When "org_1" and an organization outside the group are written to
    Then the write of "org_1" goes through the database of the move
    And the other write is sent as if there were no placement

  @unit
  Scenario: Only the writes of a group's members wait for the hold
    Given the writes of a group with "org_1" are held
    When "org_1" and an organization outside the group are written to
    Then the write of "org_1" waits until the group is opened again
    And the other write is stored at once

  @unit
  Scenario: A process says how many writes of the members began before the move
    Given a write of "org_1" and one of another organization run
    When a group with "org_1" is prepared
    Then the process reports one earlier write

  @unit
  Scenario: The others on a placement keep writing while a group leaves it
    Given a group with "org_1" moves back from a managed placement
    And its server takes no write that names no role
    When "org_1", another organization of the placement and one of the shared server are written to
    Then "org_1" names the role that the hold closes
    And the other one of the placement names the role that stays, also during the hold
    And the one of the shared server names none

  @unit
  Scenario: A process that cannot read the record holds what a group could take
    Given the record of the placement was not read for longer than 5 minutes
    When an organization without a server of its own is written to
    Then its write waits until the record is read again

  @unit
  Scenario: A process asks again where organizations are at each change of a group's move
    Given a process remembers that "org_1" is on the shared server
    When the record of the placement changes
    Then the next statement reads the label of "org_1" from Postgres
    And an answer that was read before the change is not remembered

  @integration
  Scenario: A process follows a group to the placement and back without a restart
    Given a process that serves "org_1" and an organization outside the group
    When the group with "org_1" moves to the placement and back
    Then each write of "org_1" is stored once, on the server that serves it then
    And the other organization is written on the shared server all the time

  # ---------------------------------------------------------------------------
  # Which organizations move
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Only organizations that nothing keeps on the shared server are in a group
    Given organizations with a subscription, a licence, a storage or a server of their own
    And one that is on the list of those that stay
    And one whose only subscription is cancelled
    When the next group is read
    Then it has the last one, and none of the others

  @integration
  Scenario: An organization on the list of those that stay is refused by name
    Given "org_1" is on the list of those that stay
    When an operator names "org_1" for a group
    Then the task stops, names "org_1", and moves nothing

  @integration
  Scenario: No group moves while the list of those that stay is empty
    When a group is to move and the list has no organization
    Then the task stops and says that the list is empty

  @integration
  Scenario: The group is read again right before it moves
    Given the first group moves
    When an organization gets a subscription before the second group begins
    Then it is not in the second group

  @integration
  Scenario: An organization that may no longer move stops the switch of its group
    Given the copy of a group has ended
    When one of its organizations is put on the list of those that stay
    Then the switch changes no label and names that organization

  # ---------------------------------------------------------------------------
  # The move of a group
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A group moves to a placement and the old server keeps its rows
    Given two organizations on the shared server with rows
    When they move to the placement as one group
    Then the placement serves both and has all of their rows
    And the shared server still has every row it had

  @integration
  Scenario: One organization that fails stops only itself
    Given a group in which the rows of one organization cannot be compared
    When the group moves
    Then every other organization of the group has moved
    And the one that failed is served by the shared server, with its rows, and takes writes
    And the task ends with an error that names it

  @integration
  Scenario: The task stops when too many organizations fail
    Given no organization of a group can move
    When as many as the task takes have failed
    Then the task stops and says how many it did not try again

  @integration
  Scenario: A part of a group builds on the copy of the whole
    Given the full copy of a group has ended and the group did not switch
    When a part of the group is read
    Then its copy began when that of the whole group did
    And a group with any other organization begins with a copy of its own

  @integration
  Scenario: A group moves back with what was written on the placement
    Given a group that moved to the placement and was written to there
    When it moves back to the shared server
    Then the shared server serves it and has every row
    And an organization that began on the placement is still there

  @integration
  Scenario: A way back opens the placement for the others at the switch
    Given a group leaves a managed placement
    When the switch is recorded
    Then the others keep the role they write with until the server takes writes without one

  @integration
  Scenario: Closing a placement waits only for writes from before it closed
    Given a write began before the role of the move was taken away
    And other organizations write to the same server all the time
    When the placement is closed for the group
    Then it is closed once the first write has ended, and does not wait for the others

  @integration
  Scenario: An operator undoes a group's move
    Given a driver that died while its group's move was prepared
    When the operator undoes it
    Then the group is written where it is served, and nothing of the move is left on either server

  @unit
  Scenario: The group task runs only what its flags say
    When the task reads the flags of an operator
    Then it plans unless it is told to run, moves one group unless told how many
    And it refuses a group that is larger than a statement may name

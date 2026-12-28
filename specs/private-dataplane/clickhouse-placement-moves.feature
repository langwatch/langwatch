Feature: Moving groups of organizations to a placement while the platform runs

  A placement is one database on a managed ClickHouse server that many organizations share
  (clickhouse-placement.feature). Organizations that are on the shared server move there a group at
  a time, with the move that takes one organization to a server of its own
  (clickhouse-live-switch.feature): copy, deltas, a hold of 15 seconds at most, a comparison of
  both servers, and one switch.

  One record in Postgres, by the placement's reserved id, names the organizations of the group. So
  a process reads who moves and how in one moment. Each switch is all or nothing. A group that
  fails before its switch goes on in halves, so a run can end with a part of it moved.

  A group takes only organizations that an operator approved. One on the list of those that stay is
  never moved, approved or not. The old server keeps every row.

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
  Scenario: A process that cannot read the record refuses reads that a move can have changed
    Given the record of the placement was not read for longer than 5 minutes
    When an organization without a server of its own is read
    Then the read is refused, as the server it would go to can be the one that was left
    And it runs once the record is read again
    And a read that comes before the first look at the record waits for it

  @integration
  Scenario: A process that heard nothing of a whole move serves no old rows
    Given a process that Postgres does not reach while a group moves out, or back
    When 5 minutes passed since it last read the record
    Then it reads and writes nothing for "org_1"
    And once Postgres answers, it reads and writes on the server that serves "org_1" now

  @integration
  Scenario: A process without the placement's variable never uses the server that was left
    Given a process that began before the move and one that begins after it, both without the route
    When the group with "org_1" is on the placement
    Then neither said that it follows the move, so the driver counts them as behind
    And the one that began after it refuses "org_1", as it has no route to its server
    And the one that began before it does so at most 5 minutes after the switch

  @unit
  Scenario: A process that follows no placement asks again where an organization is
    Given a process remembers that "org_1" is on the shared server
    When 5 minutes have passed
    Then the next statement has the label of "org_1" read from Postgres
    And the statements after that go by what Postgres answered

  @unit
  Scenario: A process whose only movable route is a placement reads the record of moves
    Given a process with the shared server and the route of a placement
    And another process with the shared server and the route of one customer's own server
    When both start
    Then the first one reads the record of moves of that placement
    And the second one reads none

  @integration
  Scenario: The api and the worker follow a group with the variables of the placement alone
    Given an api and a worker started from CLICKHOUSE_URL and the variables of one placement
    When a group moves to the placement
    Then both report that they follow the move, and the switch is made
    And each of them stores its next row on the placement

  @integration
  Scenario: A way back that stopped after its copy leaves the move before it as it was
    Given a group that moved to a placement
    And a way back of it that stopped once its copy was recorded
    When the move to the placement is checked for rows that were left behind
    Then the time of its switch is still known

  @unit
  Scenario: An organization that was not used for 5 minutes waits for its label
    Given a process knew that "org_1" is on the shared server, and sent nothing for it since
    When it sends a statement of "org_1" after more than 5 minutes
    Then the statement waits until Postgres answered and goes to the server that serves "org_1"
    And after one second without an answer it goes by what the process knew

  @unit
  Scenario: A statement never waits for Postgres to say again that nothing is recorded
    Given a process read 5 minutes ago that "org_1" is on the shared server, and used it since
    And Postgres takes the question and does not answer
    When several statements of "org_1" run
    Then each runs at once on the shared server
    And one read of "org_1" runs at a time, and another begins 30 seconds later at the earliest

  @unit
  Scenario: A write that a placement refuses waits for the record of that placement
    Given a process with routes to two placements
    And a write of an organization on the second one, sent before a group leaves that one
    When the server denies the write
    Then it waits for the record of the second placement, and is sent again with the role that stays

  @unit
  Scenario: Postgres away for less than 5 minutes changes nothing for writes
    Given a process with a route to a placement
    When Postgres does not answer for 4 minutes
    Then every write is stored at once, and nothing says that writes wait

  @unit
  Scenario: A log line says once why writes wait
    Given a process with a route to a placement
    When Postgres does not answer for longer than 5 minutes
    Then one error says that writes wait for Postgres
    And once Postgres answers, the writes that waited are stored and a line says so

  @integration
  Scenario: Queued writes outlast Postgres and are stored once it answers
    Given a worker with a route to a placement, and Postgres away for longer than 5 minutes
    When jobs that write are taken from the queue
    Then each goes back to the queue, however often it is taken, and none is given up
    And each is stored once when Postgres answers, with no action of an operator

  @unit
  Scenario: A process without a route to a placement never reads the record
    Given a process whose organizations all are on the shared server
    When Postgres does not answer for longer than 5 minutes
    Then it has read no record, and every write is stored at once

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
  # Reads over every server while a group switches
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A read over every server runs again when a group switched during it
    Given a read of the shared server and of the placement for all organizations
    When a group switches after one of them was read and before the other
    Then both are read again, and the second answer counts

  @unit
  Scenario: A read over every server waits while a move is prepared
    Given a group's move is prepared or held
    When a read over every server begins
    Then it runs once the group is open again
    And it gives up after 5 minutes, and a process with no move reads at once

  @unit
  Scenario: Stalled runs are closed only from a read that no switch fell into
    Given organizations move for as long as the sweep waits
    When the stalled runs are swept
    Then no run is found and not every server counts as read, so the step runs again

  @unit
  Scenario: Copies that a move left behind do not fill the sweep's cap
    Given as many stalled runs on the placement as half the cap, and their copies on the server left
    When the stalled runs are swept
    Then the runs of the placement are found

  @unit
  Scenario: The PII ledger says that a switch fell into its read
    Given an organization switched servers while the ledger was read
    When the ledger answers
    Then it counts one server as not read

  @unit
  Scenario: An open admission read on two servers is settled once
    Given an organization switched between the sweep's reads of two servers
    When the settlement sweep runs
    Then its open admission is found once

  @unit
  Scenario: A lookup that hangs does not hold up the settlement sweep
    Given Postgres does not say which server serves the organizations of a placement
    When the settlement sweep runs
    Then the open admissions of an organization's own server are found
    And those of the other servers wait for the next sweep

  @unit
  Scenario: The settlement sweep reads again when a group switched during it
    Given a group switches after one server was read and before the other
    When the settlement sweep runs
    Then both servers are read again, and the open admission is found
    And where moves leave no time for the read, a warning says that the next sweep settles it

  # ---------------------------------------------------------------------------
  # Which organizations move
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Only organizations that nothing keeps on the shared server are in a group
    Given organizations with a subscription, a licence, a storage or a server of their own
    And one that is approved and on the list of those that stay
    And one that is on no list
    And an approved one whose only subscription is cancelled
    When the next group is read
    Then it has the last one, and none of the others
    And each of the others is refused with its own reason

  @integration
  Scenario: An organization that was not approved is refused with that reason
    Given "org_1" has no agreement and is on no list
    When the next group is read, and an operator names "org_1" for a group
    Then the group is without "org_1"
    And the task stops, says that "org_1" is not on the approved list, and moves nothing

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
  Scenario: A private file of ids fills a list, and only numbers are printed
    Given a file with the ids of organizations, one of them twice, and one id of none
    When an operator puts the file on the approved list
    Then every organization of the file is approved
    And the task prints how many there are, and no id

  @integration
  Scenario: Filling a list writes nothing until it is told to
    When an operator fills a list without --dry-run=false
    Then the task prints how many organizations it would add, and writes nothing

  @integration
  Scenario: An organization on both lists stays
    Given an approved organization
    When it is put on the list of those that stay too
    Then no group may take it
    And a group may once it is taken off that list

  @integration
  Scenario: A hold waits for a switch that began before it
    Given the switch of a group with "org_1" is being recorded
    When an operator puts "org_1" on the list of those that stay
    Then the hold is recorded after the switch
    And the task says that a placement serves a held organization already

  @integration
  Scenario: Two runs that change one list at the same time each count their own changes
    Given two runs of the list task that add or take off the same organization
    When both wait for its row and then go on
    Then one says that it changed one organization, and the other that it changed none

  @unit
  Scenario: A line of the file that is no id stops the task
    Given a file with a line that has more than an id
    When the task reads it
    Then it names the number of the line, does not print it, and writes nothing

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
    Given a group in which the move of one organization fails
    When the group moves
    Then every other organization of the group has moved
    And the one that failed is served by the shared server, with its rows, and takes writes
    And the task ends with an error that names it

  @integration
  Scenario: No other group moves after one that ended with work left
    Given a run of two groups
    When the first one switched, and rows of it are not on the new server
    Then the second one does not move, as a process may still write to the server that was left

  @integration
  Scenario: One that stays after its copy does not keep the next group from moving
    Given an earlier run copied an organization and could not switch it
    When a run of one group begins, and that organization fails again
    Then the next group moves, and the task names the one that stays

  @integration
  Scenario: The task stops when too many organizations fail
    Given no organization of a group can move
    When as many as the task takes have failed
    Then the task stops and says how many it did not try again

  @integration
  Scenario: A check finds rows that reached the server a group left after its move
    Given a group moved to the placement some time ago
    When the task checks what moved last
    Then it writes nothing and says that no row is left behind
    And when a process wrote to the shared server since, the check fails and names each table
    And a move of the same organizations, by name, brings the rows over
    And it checks every organization that switched in the last run, in whatever part of its group

  @integration
  Scenario: A check names the tables it cannot judge
    Given a delete changed a table on the server that a group left, after its switch
    When the task checks the group
    Then it names the table and says that the check is not complete

  @integration
  Scenario: Late rows are brought over by the switch of each organization itself
    Given "org_1" deleted a trace on the placement, moved back, stored it again and moved out again
    And "org_2" is on the placement since the first of these moves
    When an operator names both to bring late rows over
    Then the rows of each are brought over by the time of its own last switch
    And the trace of "org_1" stays on the placement

  @integration
  Scenario: A check after a way back looks for rows that reached the placement
    Given a group moved back to the shared server, and others stay on the placement
    When a process wrote rows of the group to the placement since
    Then the check finds the way of the last move by itself
    And it fails and names each table, without the rows of the others
    And a move back of the same organizations, by name, brings the rows over

  @integration
  Scenario: A plan says how many processes are on the serving list
    Given one api process and two worker processes serve
    When the task plans a group
    Then it says how many there are of each role, so an operator compares them with the pods

  @integration
  Scenario: A part of a group builds on the copy of the whole
    Given the full copy of a group has ended and the group did not switch
    When a part of the group is read
    Then its copy began when that of the whole group did
    And once that part switched, the next part begins with a copy of its own
    And a group with any other organization begins with a copy of its own

  @integration
  Scenario: A group moves back with what was written on the placement
    Given a group that moved to the placement and was written to there
    When it moves back to the shared server
    Then the shared server serves it and has every row
    And an organization that began on the placement is still there

  @integration
  Scenario: A way back waits for a silent process, because the placement opens again
    Given a group moves back from a managed placement that others write to
    And a process was last heard of longer ago than a server that stays closed has to wait
    When the task prepares the move
    Then it names the process and waits until it must have died
    And a row that the process writes meanwhile is on the shared server after the switch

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
  Scenario: An organization whose switch is not recorded is refused where it already is
    Given "org_1" moved back to the shared server and "org_2" never left it
    When an operator names both for the way back
    Then the task refuses "org_2" by name, so the late rows of "org_1" are not left out unsaid

  @integration
  Scenario: An operator undoes a group's move
    Given a driver that died while its group's move was prepared
    When the operator undoes it
    Then the group is written where it is served, and nothing of the move is left on either server

  # Before the switch a move to a placement closes the shared server alone, by the record in
  # Postgres. So nothing that opens it again asks the placement.

  @integration
  Scenario: An operator undoes a move to a placement that does not answer
    Given a driver that died while its group's writes waited, and a placement that does not answer
    When the operator undoes it
    Then the group is written on the shared server again
    And the task says that the placement may keep leftovers of the move

  @integration
  Scenario: A new run opens the group before it asks the placement
    Given a driver that died while its group's writes waited, and a placement that does not answer
    When the task runs again
    Then the group is written on the shared server again
    And the run ends with each of its organizations named as one that stayed

  @unit
  Scenario: A run that lost the upgrade lease opens nothing
    Given a run that opens what an earlier run closed
    When another run takes the upgrade lease before the record is changed
    Then the record stays as the other run needs it

  @integration
  Scenario: A group's hold ends without its driver and without the placement
    Given an api and a worker that wait to write for a held group, and a placement that does not answer
    When the hold's time is over and no driver renewed it
    Then both processes store their rows on the shared server

  @integration
  Scenario: A way back that could not open the placement again says so until it is open
    Given a way back that stopped after it took the write rights of the placement's app user
    When the placement does not give them back
    Then the task says that the placement is still closed and names the undo
    And an undo fails while the placement does not answer, and the others keep the role they write with
    And an undo that reaches it gives the rights back

  @unit
  Scenario: The group task runs only what its flags say
    When the task reads the flags of an operator
    Then it plans unless it is told to run, moves one group unless told how many
    And it refuses a group that is larger than a statement may name
    And preparing a placement and checking a moved group are runs of their own

  # ---------------------------------------------------------------------------
  # The placement's tables have the shape of the shared server's
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A placement is prepared before the first sign-up starts there
    Given a placement whose empty tables have another shape than the shared server's
    When an operator prepares it
    Then its tables have the shape of the shared server's, and it is recorded as prepared
    And no organization moved

  @integration
  Scenario: Tables are changed only while the upgrade lease is held
    Given a placement whose empty tables have another shape than the shared server's
    When the task that gives them that shape loses the upgrade lease
    Then it stops before the next table, and leaves none half made
    And the placement is not recorded as prepared

  @integration
  Scenario: A lease lost while a table is made again stops the next change
    Given a placement with an empty table of another shape
    When the task that makes it again loses the upgrade lease between two of its changes
    Then the next change is not made
    And a table that it left beside the live one is dropped by the next run

  @integration
  Scenario: Preparing a placement stops where a table that differs holds rows
    Given a placement with a row in a table of another shape
    When an operator prepares it
    Then the task fails and names that table
    And the placement is not recorded as prepared

  @integration
  Scenario: A group's move gives the placement's empty tables the shape of the shared server's
    Given a placement that was not prepared, and whose empty tables have another shape
    When a group moves to it
    Then the tables have the shape of the shared server's, and the group is on the placement

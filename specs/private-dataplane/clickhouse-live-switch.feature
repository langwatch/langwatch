Feature: Moving an organization between ClickHouse servers while the platform runs

  An organization moves to a ClickHouse server of its own, or back to the shared server, with no
  restart and no failed page. Every process already holds the staged route
  CLICKHOUSE_STAGED_URL__<label>__<orgId>. The label recorded on the organization in Postgres
  decides which server serves it.

  At any time at most one server accepts the organization's writes. While a move is prepared, those
  writes go through a database made for the move, whose tables are aliases of the real ones.
  Dropping that database closes the server for this organization and for no other. Writes then wait
  until the organization is served by the other server. A managed server has no alias tables, so
  there the writes name a role made for the move, and the server is closed by taking the rights to
  write away from the app's user.

  A hold ends by itself: its driver renews it every two seconds, up to a longest time. When the
  driver is gone, the next process that reads the record opens the organization where it was.

  How rows are copied is in clickhouse-organization-copy.feature.

  Background:
    Given a shared ClickHouse configured via CLICKHOUSE_URL
    And the organization "org_1" has a staged route under the label "acme"
    And no live route names "org_1"

  # ---------------------------------------------------------------------------
  # Which server serves the organization
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A staged organization with no recorded label is served by the shared server
    Given no label is recorded for "org_1"
    When a project of "org_1" is routed
    Then it is routed to the shared server

  @unit
  Scenario: A staged organization recorded under the same label is served by its staged server
    Given the label "acme" is recorded for "org_1"
    When a project of "org_1" is routed
    Then it is routed to the server of the staged route

  @unit
  Scenario: A staged organization recorded under another label is refused
    Given the label "other" is recorded for "org_1"
    When a project of "org_1" is routed
    Then it is refused by the name of the missing variable, never served from the shared server

  @unit
  Scenario: Every list of private servers follows the record
    Given the label "acme" is recorded for "org_1"
    When a background job or an operator page lists the private servers
    Then the staged server of "org_1" is listed once
    And it is no longer listed after the label is removed

  # ---------------------------------------------------------------------------
  # Following a move
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A process follows a recorded move without a restart
    Given a process that serves "org_1" from the shared server
    When the move of "org_1" is recorded as switched to "acme"
    Then at its next look the process serves "org_1" from its staged server
    And no read of "org_1" is refused meanwhile

  @unit
  Scenario: A process with no staged route never reads the moves
    Given a process whose environment has no staged route
    When it runs for a minute
    Then it has read no move

  @unit
  Scenario: A read that began before the switch goes to the server that serves now
    Given a read of "org_1" that looks up where the organization is served
    When the process follows the switch before that answer comes
    Then the read goes to the staged server

  @unit
  Scenario: A Postgres outage stops no organization that is already served
    Given a process that has read the move of "org_1" once
    When Postgres stops answering
    Then "org_1" is served as it was last recorded
    And every other organization is read and written as before

  @unit
  Scenario: A process that has never read the moves refuses only the staged organizations
    Given a process that starts while Postgres does not answer
    When a project of "org_1" and a project of another organization are routed
    Then the first is refused as one to try again
    And a write of the first waits as a held one does
    And the second is routed to the shared server

  @unit
  Scenario: A process reports a phase only when no write of an earlier phase still runs
    Given a write of "org_1" that started before the move was prepared and still runs
    When the process reads that the move is prepared
    Then it reports that one earlier write still runs
    And it reports none once that write has ended

  # ---------------------------------------------------------------------------
  # Writes of a prepared organization
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A prepared organization writes through the database of the move
    Given the move of "org_1" is prepared
    When a row of "org_1" is inserted, updated and deleted
    Then each statement runs in the database of the move
    And the shared tables and the tables their views fill hold what a direct write leaves
    And another organization still writes to the shared database directly

  @integration
  Scenario: A write through the move leaves what a direct write leaves in every table
    Given the move of "org_1" is prepared
    When the same row is inserted into each table directly and through the database of the move
    Then both leave the same values in every column of the table and of the tables its views fill

  @integration
  Scenario: A prepared organization's insert waits until its rows are stored
    Given the move of "org_1" is prepared
    When a row of "org_1" is inserted with a setting that does not wait for the flush
    Then the insert is sent as one that waits for the flush

  @unit
  Scenario: A prepared organization's statement that names the shared database is refused
    Given the move of "org_1" is prepared
    When a statement that changes rows of "org_1" names the shared database itself
    Then it is refused before it is sent

  # ---------------------------------------------------------------------------
  # Writes while the move is held
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A write of an API request waits for the switch and then runs once
    Given an API process that has read that "org_1" is held
    When it is asked to insert a row of "org_1"
    Then the insert waits without a statement slot
    And it runs once on the server that serves "org_1" after the switch

  @unit
  Scenario: A write that waits too long is refused as one to try again
    Given an API process that has read that "org_1" is held
    When the hold lasts longer than a write may wait
    Then the write is refused with a 503 that says to try again
    And a clock that is set back or forward changes nothing about how long it waited

  @unit
  Scenario: A caller that leaves gives up its waiting write
    Given a write of an API request that waits for the switch
    When its caller leaves
    Then the write ends at once, takes no more memory and is never sent

  @unit
  Scenario: Waiting writes take a limited amount of memory
    Given an API process that has read that "org_1" is held
    And as many of its writes wait as may wait
    When one more write of "org_1" arrives
    Then it is refused at once with a 503 that says to try again
    And a write of another organization runs at once

  @unit
  Scenario: A job that writes for a held organization goes back to the queue
    Given a worker that has read that "org_1" is held
    When a job of "org_1" writes
    Then the write is refused at once as held
    And the job goes back to the queue with no attempt used

  @unit
  Scenario: An outbox message for a held organization is released with no attempt used
    Given a worker that has read that "org_1" is held
    When the outbox delivers a message that writes for "org_1"
    Then the message is released with no attempt used
    And it is not reported as a failure

  @integration
  Scenario: A process that missed the hold cannot write to the old server
    Given a process that still reads the move of "org_1" as prepared
    When the database of the move is dropped
    And the process inserts a row of "org_1"
    Then the server refuses the row
    And the write waits like one that saw the hold
    And it runs once after the switch

  @unit
  Scenario: A missing table that is not of the move stays an error
    Given the move of "org_1" is prepared
    When a write fails because a table of another database does not exist
    Then the failure is reported as it is today
    And the write does not wait

  @unit
  Scenario: A write that names no role is refused by the managed server and waits
    Given a process that has not read yet that "org_1" moves back from a managed server
    When the server refuses its write for a missing right
    Then the write waits until the process has read the record of the move again
    And it runs once the way that the record then names

  @unit
  Scenario: A right that is missing for another reason stays an error
    Given the record of the move of "org_1" has not changed
    When a write is refused for a missing right
    Then the failure is reported as it is today

  @unit
  Scenario: A process that no longer hears of the moves holds the writes no fence can refuse
    Given a process that could not read the moves for five minutes
    When it writes to the server's own database for "org_1"
    Then the write is held, since the organization may have moved meanwhile
    And a write that the server itself refuses once the move is closed still runs

  # ---------------------------------------------------------------------------
  # The fence on the server
  # ---------------------------------------------------------------------------

  @integration
  Scenario: The fence closes the server for one organization
    Given the move of "org_1" is prepared
    And an insert of "org_1" waits in the server's own buffer
    When the driver closes the old server
    Then the buffered insert is refused and stores nothing
    And a new insert and a delete of "org_1" are refused
    And every insert of another organization is stored

  @integration
  Scenario: Every insert that was not refused is stored once the server is closed
    Given inserts of "org_1" that wait in the server's own buffer
    And that buffer is emptied again and again, as a move of another organization does
    When the driver closes the old server
    Then every insert the server accepted is stored when it counts as closed
    And no insert is stored after that

  @integration
  Scenario: Closing the server waits for an insert that already runs
    Given an insert of "org_1" that is storing its rows
    When the driver closes the old server
    Then the driver waits until that insert has ended
    And all of its rows are stored

  @unit
  Scenario: The server counts as closed only when every replica refuses
    Given a server of three replicas
    When one of them does not answer, still has the database or did not end the drop in time
    Then the server does not count as closed, and that replica is named

  # A Replicated database lists its servers as a cluster of its own name, beside the configured one.
  @integration
  Scenario: A cluster named like its Replicated database counts each replica once
    Given a server of three replicas whose cluster and Replicated database have the same name
    When the driver reads what the server is
    Then it waits for three replicas, not for six

  @unit
  Scenario: The driver waits until every replica has the rows written before it asked
    Given a server of three replicas with rows that one of them has not fetched
    When the driver waits for the rows of all tables
    Then it asks for every table at once, and goes on when that replica has them
    And it does not wait for rows written after it asked
    And a replica that never gets them stops it, with the table named

  @unit
  Scenario: A replica of the old server that lacks a row stops the switch
    Given a row that one replica of the old server does not have
    When the driver compares both servers
    Then the partition of that row differs, and that replica is named

  # An organization with many rows has some that were written in the same millisecond.
  @integration
  Scenario: A row that differs in its key alone is a difference
    Given a row of the old server and one of the new server with equal times and other keys
    When the driver compares both servers
    Then the partition of those rows differs, though both count one row

  # A query of one week alone reads the row of that week, so it must be there.
  @integration
  Scenario: An old row that a newer one in another week hides is compared as well
    Given a trace with a row in each of two weeks on the old server
    When the new server has the newer row alone
    Then the week of the old row differs

  @integration
  Scenario: An evaluation with another result is a difference
    Given an evaluation that both servers hold at the same revision
    When its status differs, or its label is empty on one of them only
    Then the partition of that evaluation differs

  # Merges and the writes of other organizations go on all the time. A comparison that takes them
  # for changes reads most weeks of most tables while the writes of this one wait.
  @integration
  Scenario Outline: The hold compares every partition where rows of the organization changed
    Given both servers were compared and hold the same rows
    When <change> before writes stop
    Then the hold compares the partition of that row

    Examples:
      | change                                                        |
      | a row is deleted                                              |
      | a row gets a new version                                      |
      | a row arrives in an old week                                  |
      | a row with another key and the same time arrives              |
      | a row arrives and a merge joins it to older ones              |
      | an insert ends that got its number before the comparison      |
      | another organization deletes rows of the same week            |
      | a week is dropped and another organization fills it again     |

  @integration
  Scenario Outline: The hold does not compare what did not change for the organization
    Given both servers were compared and hold the same rows
    When <event> before writes stop
    Then the hold does not compare that partition

    Examples:
      | event                                                         |
      | a merge joins the rows of a week                              |
      | another organization writes to a week the organization has    |

  # A condition on the part that is asked of each row takes a copy of the row for each later insert.
  @integration
  Scenario: Finding what changed takes little memory for any number of rows
    Given many weeks with inserts from after the comparison
    When the hold looks for the partitions to compare
    Then no statement needs more memory for more weeks or more rows

  @integration
  Scenario: Where the parts do not tell what changed, the hold compares every recent partition
    Given a table with a delete that still runs, or a project made since
    When the hold compares the servers
    Then it compares each partition with a part that was written lately

  @integration
  Scenario Outline: A change in an old week during the hold is not lost
    Given a move that is about to stop the writes of the old server
    When <change> in an old week, with an old write time
    Then the last copy brings the row over, and the hold compares all of that week
    And the move switches with every row

    Examples:
      | change               |
      | a row arrives        |
      | a row changes        |

  @integration
  Scenario: A row the last copy does not bring over opens the writes again
    Given a move that is about to stop the writes of the old server
    When a row of the staged server is deleted there
    Then the hold finds that the servers differ, and opens the writes again
    And the move copies that week again and switches with every row

  # The current week of the largest table grows all week. What a hold reads of it must not.
  @integration
  Scenario: The hold reads no more of a week that holds more rows
    Given an organization that writes a few rows after the last comparison
    When the week they are in holds ten times as many older rows
    Then the last copy and the comparison of the hold read as many rows as before

  @integration
  Scenario Outline: The hold compares a whole week where its recent rows do not tell enough
    Given both servers were compared and hold the same rows
    When <reason> before writes stop
    Then the hold compares every row of that partition and not its recent ones alone

    Examples:
      | reason                                                                 |
      | a row is deleted on the old server                                     |
      | a row is deleted on the new server                                     |
      | a row arrives that says it was written long before                     |
      | a row arrives in a week whose older rows differed                      |
      | a row arrives in a table that does not say when a row was written      |
      | a row arrives in a table whose rows are summed                         |

  @integration
  Scenario: Rows that one server merged and the other did not are the same
    Given recent rows with several versions of one key
    When one of the servers merges them
    Then the comparison of the recent rows finds no difference

  @integration @unit
  Scenario Outline: The comparison of the recent rows finds a row that is not the same
    Given a recent row that is on both servers
    When it <is not the same> on one replica of the new server
    Then the comparison of the recent rows names its table, its partition and that replica

    Examples:
      | is not the same     |
      | is missing          |
      | has another version |

  # The old server may have merged the old version of such a row away, and the new one still has it.
  @integration
  Scenario Outline: An old row that is written again leaves its week to the comparison of recent rows
    Given a week whose older rows are the same on both servers
    When the old server gets one of them again with <version>
    Then the comparison says that only the recent rows of that week differ

    Examples:
      | version                                 |
      | a higher version                        |
      | a higher version, and a merge joins it  |
      | the same version                        |
      | a higher version, of 60,000 rows        |

  @integration
  Scenario Outline: A row written again hides no other difference of its week
    Given a week where the old server got an older row again
    When the servers also differ in <difference>
    Then the comparison says that the older rows of that week differ

    Examples:
      | difference                                                          |
      | an older row that is missing on the new server                      |
      | an older row with another version, which also came late with a lower one |
      | a version on the new server that the old one does not have          |
      | more rows written again than are asked for by their keys            |

  @integration
  Scenario: An old row that is written again does not make the hold read its whole week
    Given a row of an old week that is written again between the last delta and the comparison
    When another row of that week is written again just before writes stop
    Then the estimate and the hold compare that week by its latest rows alone
    And the staged server has the newest version of each row

  @integration
  Scenario: A late row with an old time is copied before the hold
    Given a week that is written to all the time
    When a row with an old write time arrives there between the last delta and the comparison
    Then the trial of the hold finds that the older rows differ
    And the week is copied again before writes stop, and one hold is enough

  @integration
  Scenario: A row written again and a delete in the same week are both brought over
    Given a week where one row is written again and another one is deleted, before and during the hold
    When the driver switches the organization
    Then the staged server holds the same rows as the old one

  @integration
  Scenario: A recent row the last copy missed opens the writes again
    Given a row that the last copy did not bring over, and no delete on the new server
    When the hold compares the servers
    Then it opens the writes again, and the next try switches with every row

  @integration
  Scenario: A delete that comes after the estimate makes another one
    Given an estimate of the hold
    When a row is deleted on the old server before writes stop
    Then the delete is repeated on the new server and the hold is estimated again

  # Such a delete writes the parts of every week of the table anew. A hold that begins then would
  # read all of them while writes wait.
  @integration
  Scenario: A delete of another organization after the estimate makes another one
    Given an estimate of the hold
    When another organization deletes a row on the old server before writes stop
    Then the move waits until that delete has ended, and the hold is estimated again

  # An organization with a delete every few seconds has one after each estimate.
  @integration
  Scenario: Deletes that never stop do not stop the move
    Given an organization that deletes a row after each estimate of the hold
    When it moves to the staged server, or back from it
    Then the hold begins after the first estimate that counts the week of those rows in full
    And both servers hold the same rows

  @integration
  Scenario: A delete that takes long makes another estimate, though its week is counted
    Given an estimate that counts a week in full
    When a delete in that week takes longer than the hold has left
    Then the hold is estimated again before it begins

  # A project that is deleted loses its rows table by table.
  @integration
  Scenario: Deletes in one table after the other are each counted
    Given another organization whose rows go from one more table after each estimate
    When that lasts for more estimates than may compare the servers again
    Then the move goes on until an estimate counts them all

  # What changed since the last comparison grows with each estimate, and so does the hold.
  @integration
  Scenario: A long estimate after several deletes compares both servers again
    Given three estimates that a delete made invalid
    When the fourth one says that the hold takes too long
    Then both servers are compared again, and the move goes on

  # The operator decides by these numbers whether a table comes near the most keys the hold leaves out.
  @integration
  Scenario: A dry run says how many rows were written lately
    Given a week with old rows and rows written since the last comparison
    When a dry run reads that week by its latest rows, or in full after a delete
    Then the log names the table with the rows written since, and not the old ones

  @integration
  Scenario: A value that an update changes in place is moved
    Given rows whose values, which no comparison reads, an update changes before the hold and during it
    When the driver switches the organization
    Then the staged server has the new values

  @integration
  Scenario: A week written during the trial is not counted as one the hold reads in full
    Given a trial of the hold while the organization writes
    When the recent rows of a week differ
    Then the estimate counts that week in full only for a row from before the trial
    And the log names the weeks that differ in later rows alone

  @integration
  Scenario: The estimate leaves out what the hold never looks up
    Given a week that the hold reads in full, with rows written since the last comparison
    When the trial needs longer than the hold may take to look up which keys those are
    Then the estimate does not count that time, and the move goes on

  @integration
  Scenario: Rows the new server lost after the comparison are brought over again
    Given a driver that has switched the organization
    When the new server loses a part it had before
    Then every row of that week is looked up on the old server and added again

  # A row whose writer's clock is far behind can be merged into older rows before the hold looks.
  @integration
  Scenario: A row the hold could not tell from older ones is brought over after the switch
    Given a row that arrives just before the hold and says it was written long before
    And a merge that puts it beside older rows
    When the driver has switched the organization
    Then it finds that the older rows of that week differ, and looks every one of them up
    And the staged server has the row

  # A service may keep a system table from its administrator. Found in the middle of a move, that
  # would hold writes for nothing, or make a wait run to its end.
  @integration @unit
  Scenario: A move that may not read what it needs changes nothing
    Given a server whose administrator may not read one of the system tables a move reads
    When the driver plans or starts a move
    Then it stops before anything is copied, recorded or created, and names that table

  @integration
  Scenario: A move is refused while inserts are answered before their rows are stored
    Given a prepared move, and an insert through it that did not wait for its flush
    When the driver is about to hold the writes
    Then it names the table, holds nothing and opens the organization where it was

  # Only the organization's own writes go through the database that a move closes.
  @integration
  Scenario: An early answer to another organization's insert does not stop a move
    Given another organization's insert on the shared server that did not wait for its flush
    When the organization moves
    Then the move ends

  @integration
  Scenario: A managed server is closed by taking a role away
    Given a prepared move of "org_1" away from a managed server
    When a write names no role
    Then it is refused, and a write with the role of the move is stored
    And once the driver closes the server both are refused

  @integration
  Scenario: Closing a managed server waits for a write that already runs
    Given a write of "org_1" that is storing its rows on a managed server
    When the driver closes that server
    Then the driver waits until that write has ended
    And all of its rows are stored

  @integration
  Scenario: A managed server counts as closed only when every replica took the role away
    When one replica still has the role, or accepts a write with it
    Then the server does not count as closed

  @integration
  Scenario: A managed server whose user the fence cannot close starts no move
    Given an app's user with a right outside its one role, or inserts answered before they are stored
    When the driver checks the server
    Then it says what is wrong and starts nothing

  # ---------------------------------------------------------------------------
  # The driver
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Two organizations with one label keep their own ways
    Given two organizations whose servers have the same label
    When the driver drops what the runs of one of them left
    Then the way of the other is still there

  @integration
  Scenario: A dry run of a move plans against a server whose database does not exist yet
    Given a staged server that holds no database for the organization
    When the driver only plans the move
    Then it says how long writes are expected to wait and creates no database

  @integration
  Scenario: A sum that gets its first row just before the hold is moved
    Given a table of sums in which the organization had no row at the last delta
    When it gets one just before the hold
    Then the driver opens the writes again, copies the table in full and holds once more
    And the new server has the sum once

  # LangWatchQL allows one organization on a server and database, and replaces the row policies there.
  @unit
  Scenario: A route to another organization's server starts no move
    Given the staged route of "org_1" names the server and database of another organization's route
    When its move starts, or is only planned
    Then it stops before it reaches a server, and names both variables
    And it stops too where another organization's route cannot be read
    And a route that names no database counts as one to the database "default"

  @unit
  Scenario: The routes of other organizations keep none from leaving or from an undo
    Given a route of another organization that cannot be read
    When the move of "org_1" is undone, or "org_1" moves back
    Then its servers are found as if that route were not there

  @integration
  Scenario: Two labels that begin alike keep their own ways
    Given a stopped move under the label "acme_eu" and another one under "acme"
    When the driver drops what the runs under "acme" left
    Then the way of "acme_eu" is still there

  @integration
  Scenario: The driver moves an organization to its staged server
    Given every process that serves "org_1" follows the move
    When the driver runs the move
    Then the label "acme" is recorded for "org_1"
    And the staged server holds every row of "org_1" once
    And the driver says how long writes waited

  @integration
  Scenario: A move is not prepared while a live process does not follow it
    Given a process of an earlier release that serves and does not report
    When the driver prepares the move
    Then the driver stops and names that process
    And "org_1" is served and written as before the move

  @integration
  Scenario: A process of an earlier release that starts during the hold stops the flip
    Given the move of "org_1" is held
    When a process of an earlier release starts to serve
    Then the flip is refused and names that process
    And no label is recorded for "org_1"

  @integration
  Scenario: A process that begins to serve during the hold is waited for
    Given the move of "org_1" is held
    When a process of the same release begins to serve, with or without the staged route
    Then the flip is refused and names that process, and writes run again on the old server
    And the move is held again only once that process says that it follows
    And the move stops, and names the process, when it never says so

  # An upgrade provisions LangWatchQL, and it waits for the lease a move holds until the move ends.
  @integration
  Scenario: LangWatchQL answers on the staged server from the switch on
    Given a staged managed server with the rows of "org_1" and of another organization
    When the move provisions LangWatchQL there and writes the project keys of "org_1"
    Then a LangWatchQL read with the key of a project of "org_1" gets the rows of that project
    And it gets no row of the other organization, and the other organization's key gets no row
    And a project made after that has its key there once the move prepares the switch

  @integration
  Scenario: A project made just before the switch has its LangWatchQL key soon after it
    Given a move whose keys were written when it prepared the switch
    When the organization is switched to its staged server
    Then the keys are written there once more, before the move watches for late rows

  @integration
  Scenario: A move stops before the copy when LangWatchQL is not ready on the staged server
    Given a staged server LangWatchQL cannot be provisioned on, or a task without its settings
    When the move runs
    Then it fails, and names LangWatchQL
    And no row was copied and the organization is where it was

  @integration
  Scenario: A project made while its organization moves is moved with it
    Given the first copy has ended
    When a project of "org_1" is made and its first row is written on the old server
    Then the staged server has that row when the organization is switched

  # Every table made or dropped goes through the cluster's own queue, one after the other, while
  # writes wait. A rollup's gain is added straight to its table, and the comparison proves it.
  @integration @unit
  Scenario: The last copy of a move makes, renames and drops no table
    Given a rollup of "org_1" that gained rows after the last delta
    When the driver copies the rest while writes wait
    Then the staged server holds the gain once
    And the driver sent inserts alone for it

  # A server waits up to 10 minutes for a replica or for Keeper before it fails an insert.
  @integration
  Scenario: An insert that hangs during the hold opens the writes again soon
    Given one insert of the last copy never answers
    When it has not ended within its own short limit
    Then the driver opens the writes on the old server, long before the hold's limit
    And it tries again later, and the staged server ends with every row once

  @integration
  Scenario: A long delete that began just before the hold opens the writes again soon
    Given a delete of the organization's rows still runs on the old server when the hold begins
    When it has not ended within the same short limit
    Then the driver opens the writes on the old server
    And the delete ends and is repeated on the staged server before the next hold

  @integration
  Scenario: Work that hangs during the hold ends with the hold
    Given the last copy waits for something that never comes
    When the hold reaches its limit
    Then the driver opens the writes on the old server and tries again later
    And what it gave up on sends no insert after that

  # The move holds the platform's upgrade lease, and a statement to a server that went away waits up
  # to 10 minutes for its answer.
  @integration
  Scenario: A server that does not answer keeps no lease
    Given a move that failed during the hold, and a server that does not answer the drop of its database
    When the driver has opened the writes on the old server
    Then it stops within the time a drop may take, and says that leftovers may stay
    And the next run drops them first

  @integration
  Scenario: Closing the old server ends with the hold
    Given the drop that closes the old server never answers
    When the hold reaches its limit
    Then the driver opens the writes on the old server and tries again later

  @unit
  Scenario: A step the driver gave up on repeats no delete
    Given deletes to repeat on the other server
    When the driver gave the step up before they are sent
    Then none of them is sent

  @integration
  Scenario: The switch records the label and opens the writes in one step
    Given the move of "org_1" is held and every process follows it
    When the driver switches
    Then the label is recorded and the writes are open in the same step

  @integration
  Scenario: A silent process is waited for until it must have died
    Given a process that serves and was last heard of five minutes ago
    When the driver asks which processes follow the move
    Then that process counts as silent, and the driver waits for it
    And one that is silent for longer than any process can live on counts no more

  @integration
  Scenario: A hold past its time opens the organization again by itself
    Given the move of "org_1" is held and its driver is gone
    When a process reads the move after the hold has ended
    Then "org_1" is served and written as before the move
    And a driver that wakes later cannot switch

  @integration
  Scenario: A switch that waits for another transaction does not outlast the hold
    Given another transaction has the organization's row until after the hold has ended
    When the driver switches
    Then the switch is refused, no label is recorded, and the organization stays where it was

  @integration
  Scenario: A hold has a longest time that no renewal extends
    Given the move of "org_1" is held
    When its driver renews the hold again and again
    Then the hold ends at its longest time

  @integration
  Scenario: A hold that ends at its longest time fails no request
    Given the move of "org_1" is held and its driver never switches
    When an API process is asked to insert a row of "org_1" as the hold begins
    Then the row is stored on the old server once the hold has ended
    And a client that waits 20 seconds has its answer

  @integration
  Scenario: A hold that reaches its longest time is tried again later
    Given the driver needs longer than a hold may take
    When the hold reaches its longest time
    Then "org_1" is served and written as before the move
    And the driver tries again after a minute of writes on the old server

  @integration
  Scenario: A dry run says how long writes would wait
    When the driver only plans the move
    Then it says how long writes are expected to wait and how long they may
    And the time to find what changed is a part of it
    And it says that the time to write is not
    And it writes nothing

  @integration
  Scenario: The estimate counts the partitions written in the last minutes
    Given the organization wrote to one week, and another organization to another one
    When the driver says how long writes would wait
    Then it counts the comparison of the week the organization wrote to alone

  @integration
  Scenario: The last copy and its comparison are done once while writes run
    Given a row that arrived after the last delta
    When the driver says how long writes would wait
    Then it has copied that row, and counts the time that took
    And a row that arrives after that is copied in the hold

  @integration
  Scenario: The time to close the old server is measured there
    When the driver prepares the move
    Then it closes a second way with no writer, and counts the time that took with a margin
    And nothing of that way is left

  @integration
  Scenario: A delete that would make the hold too long is caught up with first
    Given a delete after the last comparison, and a table that takes long to compare as a whole
    When the driver says how long writes would wait
    Then it compares both servers again before it holds any write
    And it switches in the first hold

  @integration
  Scenario: A hold that is expected to take too long is refused
    Given the last copy is expected to take longer than a hold may
    When the driver runs the move
    Then it stops before it holds a write
    And "org_1" is served and written as before the move

  @unit
  Scenario: A move and an upgrade never run at the same time
    Given an upgrade that runs
    When a move is started or undone
    Then it stops before it reads or changes anything
    And a dry run of a move is still allowed

  @integration @unit
  Scenario: A move that loses the upgrade lease stops
    Given a move that runs
    When another run takes the upgrade lease
    Then the move switches nothing and opens the organization where it was

  # A server runs an insert to its end after its caller has gone, so the move ends it by name.
  @integration
  Scenario: A full copy ends when its move loses the upgrade lease
    Given a move whose full copy inserts rows
    When another run takes the upgrade lease
    Then the insert that runs is ended on its server
    And no other statement of the copy begins, and no full copy is recorded

  @integration
  Scenario: A move waits for memory before each delta and never while writes wait
    Given a move that is given the memory limit of the two servers
    When the move runs
    Then it waits for memory before the full copy and before each delta
    And from the hold to the switch it does not

  @integration
  Scenario: A server that does not say what memory it uses stops the move
    Given a server that does not say how much memory it uses
    When the move runs
    Then it stops before anything is copied or recorded

  @integration
  Scenario: An organization recorded under another label is not moved
    Given "org_1" is recorded under the label "globex"
    When a move of "org_1" is planned or run for the label "acme"
    Then it stops before anything is copied or recorded, and names the label "globex"

  @unit
  Scenario: The move task runs only what its flags say
    When the task is started without --dry-run=false or --undo
    Then it only plans, and --to says in which direction
    And a missing organization, an unknown flag or a dry run of an undo is refused

  @unit
  Scenario: A process counts as dead only after its longest statement
    When a move is asked to count a process as dead after less than 11 minutes of silence
    Then it is refused before anything is read

  @integration
  Scenario Outline: A move that stopped can be continued
    Given the driver stopped after <step>
    When the driver runs the move again
    Then the staged server holds every row of "org_1" once
    And the label "acme" is recorded for "org_1"

    Examples:
      | step                         |
      | the move was prepared        |
      | the move was recorded held   |
      | the old server was closed    |
      | the last copy                |
      | the switch                   |

  @integration
  Scenario Outline: A move that stopped before the flip can be undone
    Given the driver stopped after <step>
    When the driver undoes the move
    Then "org_1" is served and written as before the move
    And no label is recorded for "org_1"
    And no database of the move is left

    Examples:
      | step                       |
      | the move was prepared      |
      | the move was recorded held |
      | the old server was closed  |
      | the last copy              |

  @integration
  Scenario: A move is undone while the staged server is down
    Given the move of "org_1" is prepared and its staged server does not answer
    When the operator undoes the move
    Then "org_1" is served and written as before the move
    And the operator is told that the staged server may keep leftovers

  @unit
  Scenario: A driver that fails during the hold undoes it
    Given the move of "org_1" is held
    When the last copy fails
    Then "org_1" is served and written as before the move
    And the record of the move says why

  # A row is late where its writer did not follow the move. The new server is live by then, so rows
  # are only added to it: never over one as new or newer, and never one it deleted since the switch.
  @integration
  Scenario: A row written to the old server after the switch is brought over
    Given "org_1" was switched to "acme"
    When rows of "org_1" and of another organization reach the shared server after that
    Then the driver adds the late rows of "org_1" to the staged server and says how many
    And a row that was deleted on the staged server since the switch does not come back
    And no row of the other organization is on the staged server

  @integration
  Scenario: Late rows of a large week are looked up by their keys
    Given a week of "org_1" with many rows, some of which are deleted after the switch
    When 5000 rows reach that week of the shared server after the switch
    Then the driver adds them in one pass that reads a small part of that week
    And no deleted row comes back

  @integration
  Scenario: Every replica has the late rows before the move looks what is left
    Given a staged server of three replicas, of which the one that answers fetches rows late
    When the driver adds a late row of "org_1" there
    Then it waits until every replica has the row before it counts what is left
    And it does not report the row as missing

  @integration
  Scenario: A run after a driver that died at the switch brings the late rows over
    Given a driver that died right after it switched "org_1"
    And a row of "org_1" that reached the shared server after that
    When the operator runs the same move again, twice
    Then the late row is on the staged server once

  # Only the run that switched knows which older rows the hold could not tell apart.
  @integration
  Scenario: A run after a driver that died at the switch finds what the hold could not tell
    Given a row that arrived in the hold with an old time, and a merge that put it beside older rows
    And a driver that died right after it switched "org_1"
    When the operator runs the same move again, twice
    Then it compares both servers as a whole, and the row is on the staged server once

  @integration
  Scenario: A table whose rows could not be brought over is named by each run
    Given a row the hold could not tell, and a delete on the staged server that reads another table
    When the operator runs the same move again, twice
    Then each run names the table as one it could not check

  @integration
  Scenario: A run right after the switch waits as long as the first one would have
    Given a driver that died right after it switched "org_1"
    When the same move runs again, and a row of "org_1" reaches the shared server after it began
    Then the late row is on the staged server

  @integration
  Scenario: A row that only another replica had during the hold is looked up
    Given a row with an old time in a part that the replica the hold asked did not have
    When the driver looks for what the hold could not tell
    Then it looks every row of that week up

  # A sum takes no row twice, and no server tells which of its rows is late.
  @integration
  Scenario: A late change that no added row brings over is reported
    Given "org_1" was switched to "acme"
    When a count of "org_1" grows on the shared server after that, and a row is deleted there
    Then the driver names both tables, and changes neither on the staged server

  @integration
  Scenario: A row deleted on the new server while late rows are added stays deleted
    Given "org_1" was switched to "acme" and two of its rows reached the shared server after that
    When the staged server deletes one of them just before the driver adds both
    Then the staged server has the other one only

  # Such a delete is of the earlier stay: the row stored after it is the one that counts.
  @integration
  Scenario: A row stored again before the organization left is kept on the way back
    Given a row of "org_1" that the shared server deleted and stored again
    And "org_1" was switched to "acme" right after that
    When "org_1" moves back at once and a late row of the same table comes over
    Then the shared server has both rows

  # The last step of every move, so no move depends on its other steps to be right.
  @integration
  Scenario: A move that lost rows names them and fails
    Given a step of the move that deletes a row of "org_1" on the staged server after the switch
    When the move ends
    Then it says how many rows of which table the staged server lacks
    And the same move, run again, brings the row over

  @integration
  Scenario: A row the app deleted on the new server is not missing
    Given "org_1" was switched to "acme"
    When the app deletes a row of "org_1" on the staged server
    Then the move ends, and says how many rows of which table were deleted there

  @unit
  Scenario: Missing rows fail the task
    Given a move that ends with rows the new server lacks
    When the task reports its end
    Then it fails, and names the tables, the number of rows and what to do

  @integration
  Scenario: A deleted row that came back is deleted again after a failure
    Given "org_1" was switched to "acme" and two of its rows reached the shared server after that
    And the staged server deletes one of them just before the driver adds both
    When the wait for its replicas fails, and the driver stops
    Then the driver deletes that row again before it stops, or in the next run
    And the staged server has the other one only

  @integration
  Scenario: A late row does not hide a late delete
    Given "org_1" was switched to "acme"
    When a row of "org_1" is deleted on the shared server after that, and another one arrives there
    Then the driver brings the new row over, and still names the table

  @integration
  Scenario: A late delete of the last rows of a week is reported
    Given "org_1" was switched to "acme"
    When the only row "org_1" has in an old week is deleted on the shared server after that
    Then the driver names the table and the partition of that week
    And it names them as well where a late row of that table arrives in another week

  @integration
  Scenario: Deletes the old server no longer remembers are not passed over
    Given a driver that died right after it switched "org_1"
    And the shared server forgot some of the deletes that ran after that
    When the operator runs the same move again
    Then the driver names the table as one it could not check

  @integration
  Scenario: A move that loses the upgrade lease after the switch says that it switched
    Given "org_1" was switched to "acme" and one of its rows reached the shared server after that
    When another run takes the upgrade lease while the driver adds the row
    Then the driver stops, and says that "org_1" is switched and how the late rows come over

  @integration
  Scenario: A server that does not answer after the switch keeps no lease
    Given "org_1" was switched to "acme", and a server that does not answer the drop of a helper table
    When the driver drops what the move made
    Then the move ends within the time a drop may take, and says that leftovers may stay

  @integration
  Scenario: A row that arrives while the driver works after the switch is late as well
    Given the work after the switch of "org_1" takes many minutes
    When a row of "org_1" reaches the shared server at its start
    Then the driver adds the row to the staged server

  @integration
  Scenario: A run after a driver that died at the switch names a late delete
    Given a driver that died right after it switched "org_1"
    And a row of "org_1" that was deleted on the shared server after that
    When the operator runs the same move again
    Then the driver names the table as one it could not check

  # The condition of such a delete matches rows of other partitions as well.
  @integration
  Scenario: A delete of one partition on the new server keeps late rows of its table out
    Given "org_1" was switched to "acme" and the staged server ran a delete in one partition
    When a row of that table reaches the shared server
    Then the driver adds no row to the table, and names it

  @integration
  Scenario: A move whose LangWatchQL keys could not be written says so at its end
    Given the keys of LangWatchQL cannot be written after the switch
    When the move ends
    Then its last lines say that LangWatchQL waits for the keys of new projects

  @unit
  Scenario: A failed migration on a staged server in use stops the deploy
    Given the label "acme" is recorded for "org_1"
    When a migration fails on the staged server
    Then the migrate task fails as it does for a live server

  # ---------------------------------------------------------------------------
  # Tables that the two servers made in different ways
  # ---------------------------------------------------------------------------

  # A server that is older than a change of its migrations can cut a table by another date than a
  # server made today. A move finds rows by the partition they are in, so the new server's empty
  # table is made again as the old server has it. The old server's tables are never changed.
  @integration
  Scenario: An empty table of the new server gets the shape of the old server's
    Given an old server that cuts its evaluations by another date and has another type for a date
    When the driver makes the new server ready
    Then the new server's table has the partitions and the types of the old server's
    And it keeps the settings the new server gave it
    And the tables its views fill still get each new evaluation

  @integration
  Scenario: A table made again keeps the access that its name has
    Given a reader of the new server who may see the rows of one tenant
    When a table with that limit is made again
    Then the reader sees the rows of that tenant and no others

  @integration
  Scenario: Evaluations move out and back between tables that were cut otherwise
    Given evaluations whose versions are in different weeks, on such an old server
    When the organization moves to a server made by the migrations
    Then every version is there in the same partition as on the old server
    And a move back brings what changed since

  @integration
  Scenario: A first copy of another release is not made again
    Given a new server with the shape of the old server's, and a full copy that is recorded
    When rows arrive after that copy and the organization moves
    Then only what changed since the copy is copied, and every row is there

  @integration
  Scenario: A table with rows is not made again
    Given a table of another shape on the new server that holds a row
    When the driver makes the new server ready
    Then it stops before the copy, names the table and leaves it as it was

  @integration
  Scenario: A dry run says what a run makes again, and what would stop it
    Given a table of another shape on the new server
    When a dry run looks at it empty, and again after it got a row
    Then it names the table as one that a run makes again
    And then as one that stops a run, with the rows on each replica and what to do
    And it changes nothing

  @integration
  Scenario: A row that arrives while a table is made again stays in the live table
    Given an insert that reaches the new server just before its table is replaced
    When the driver looks at the replaced table before it drops it
    Then it puts that table back and stops

  @integration
  Scenario: A run that stopped while it made a table again is finished by the next one
    Given a driver that died before or after it replaced a table
    When the move is started again
    Then the table has the shape of the old server's and nothing is left beside it

  @integration
  Scenario: Tables that tell rows apart otherwise stop the move
    Given a table whose engine, sorting key or lack of partitions differs between the servers
    When the driver makes the new server ready
    Then it stops before the copy and changes no table

  @integration
  Scenario: A move back never changes the tables of the shared server
    Given a table that the two servers cut otherwise
    When the organization moves back
    Then the driver stops before the copy and names the difference
    And the tables of both servers are as they were

  # ---------------------------------------------------------------------------
  # Billing
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A gateway debit counts once across the switch and the way back
    Given gateway debits of "org_1" are sent before, during and after a switch and a move back
    When the moves have ended
    Then each debit counts once in the ledger and in the totals of its budget

  # The copy of a move clears its target first. A move the other way finds that delete on what is
  # then its source, so each statement of a copy or a move is marked and never repeated.
  @integration
  Scenario: An organization that moves straight back keeps its rows
    Given an organization that moved to its own server a moment ago
    And its app added a row there and deleted another
    When it moves back
    Then the shared server has its rows as they were on its own server
    And the only delete repeated there is the app's

  # The newest rows are then alone in their partition, so no merge joins what was copied twice soon.
  @integration
  Scenario: A move while a week or a month changes keeps each row and each sum
    Given rows of the last moment before a new week or month, and of the first one after it
    When the organization moves out and back while it writes, and no server merges
    Then a read finds each row once, and every sum counts each row once

  # LangWatchQL fills its key table on the organization's own server. The shared server has no such
  # table, so no replica there would ever answer for it, and the hold would run to its limit.
  @integration @unit
  Scenario: A table on one server only holds no writes up
    Given tables the shared server lacks, one of them filled by LangWatchQL
    And both get a row just before writes wait
    When the organization moves back to the shared server
    Then the move waits for neither of them there
    And no delete of the LangWatchQL table is repeated there

  @integration @unit
  Scenario: A repeated delete reaches the rows of one organization alone
    Given a delete on the organization's own server that names no tenant
    When the organization moves back to the shared server
    Then the delete is repeated there for the organization's rows alone
    And a row of another organization that it would match is still there

  @integration
  Scenario: A table that forgot some of its deletes is copied again in full
    Given a table of the old server that remembers fewer finished deletes than the server's others
    When more rows of it are deleted than it remembers
    Then the move names the table as one to copy again in full

  @integration
  Scenario: A row deleted just before or during the first copy does not come back
    Given a delete that ended before the move, one that still runs, and one sent after the first copy
    When the organization moves
    Then the first copy waits for the delete that still runs
    And none of the three rows is on the new server

  # ---------------------------------------------------------------------------
  # A move back to the server an organization left
  # ---------------------------------------------------------------------------

  # The rows an organization left stay on the old server. A move back starts from them, so it takes
  # as long as what changed since, and needs the disk space of that alone.
  @integration
  Scenario: A move back copies only what changed since the switch
    Given an organization that moved to its own server and left its old rows on the shared one
    And its app added a row, changed a row and deleted a row since
    When it moves back
    Then the shared server has its rows as they were on its own server
    And no full copy ran, and no old row was deleted by the move
    And the rows of another organization are untouched

  @integration
  Scenario: A move back copies again the partitions whose old rows are gone
    Given an organization that moved to its own server
    And its old rows of one week are no longer on the shared server
    When it moves back
    Then the rows of that week are copied again
    And the rows of the other weeks are not

  @integration
  Scenario: A sum is right after a move back that starts from the old rows
    Given an organization whose rollup counted on both servers
    When it moves back
    Then each count is in the shared server's rollup once

  @integration
  Scenario: A move back that stopped goes on from the old rows
    Given a move back that starts from the old rows and stops before the switch
    When it is run again
    Then it moves the organization back and no full copy runs

  @integration
  Scenario: The record keeps the time of a switch for the move back
    Given a move that switched
    When its record is read
    Then it says when it switched, under the same label alone
    And it says so no more once a move back recorded its own copy

  @integration
  Scenario: A table with a longer memory of its deletes is not copied in full
    Given a table that keeps more ended deletes than the server's own setting
    And more deletes than that setting ran on it since the switch
    When the organization moves back
    Then its deletes are repeated and the table is not replaced

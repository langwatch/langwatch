Feature: Moving an organization's ClickHouse data to its own server

  An organization moves from the shared ClickHouse to a server of its own in two steps. First the
  new server is staged: it gets the schema, LangWatchQL provisioning and a copy of the
  organization's rows, while every request and job still reads and writes the shared server.
  Then the route goes live and the organization's statements go to the new server.

  A staged server is named by CLICKHOUSE_STAGED_URL__<label>__<orgId>=<connectionUrl>, beside the
  live family CLICKHOUSE_URL__<label>__<orgId>. Going live renames the variable.

  The copy runs on the target server: it pulls rows from the shared server with remote() or
  remoteSecure() over the native protocol, filtered to the organization's id and its project ids.
  The shared URL's credentials go into those statements only, never into a log or an error.

  A managed target (CLICKHOUSE_SERVER_KIND__<label>__<orgId>=managed) has no remote() and must not
  reach shared. The copy then runs on shared, which writes the rows to the target with
  remoteSecure(), dialling the native TLS address in CLICKHOUSE_COPY_TARGET_ADDRESS. The copy back
  runs on shared for every server, so no managed server ever opens a connection to shared.

  Materialized views: a view's target table is not copied when the view's source table is copied.
  The target server's own view fires on every copied insert and refills it, so copying the view's
  target as well would count each row twice in a rollup. A view whose source table is not copied
  has its target copied like any other table.

  Verification counts each table on both sides after the copy, with FINAL where the engine
  collapses rows. Without --until, rows the shared server takes after the copy began show as a
  shortfall in the report, and a delta copy with --since takes them. With --until the window is
  closed, and a shortfall fails the task.

  A delta copy filters each table by the time its writer stamps on a row, never the time an event
  happened, and may overlap the previous copy: a versioned ReplacingMergeTree whose views count a
  repeated row once takes the overlap without counting it twice. A table that cannot take its rows
  twice is replaced in full while the route is staged, and refused once the route is live.

  Moving back is the same copy with the two servers swapped. clickhouse-copy-organization-back
  reads the organization's own server and writes shared, which pulls the rows with remote(). Shared
  serves every other organization, so every delete and insert it takes is filtered to the moved
  organization's tenant ids. Before the flip back the live route CLICKHOUSE_URL__<label>__<orgId>
  names the source, and shared takes none of the organization's writes. The flip renames it to
  CLICKHOUSE_RETIRED_URL__<label>__<orgId>, which nothing routes to. Its name tells the stores the
  organization moved back from that label, so they serve it from shared at once, and the run after
  the flip reads the source from its URL. Shared still holds the rows the organization had when it moved, so a
  full copy back refuses them unless --replace-existing deletes them first.

  The copy runs one statement at a time, and every statement and count keeps to three limits on both
  servers: --max-threads (2), --max-read-mib-per-second (50 MiB/s from disk) and --max-memory-mib
  (1024). 0 lifts a limit. Inserts are written in blocks of 32 MiB, since a larger block takes more
  memory than that and customers' statements run beside the copy.
  Raise them for the last deltas, where the time the organization is paused counts most.
  Before each table the copy also waits while a replica of either server uses more than
  --max-server-memory-percent (80) of its memory. After 10 minutes it stops.

  Old rows are marked as deleted (DELETE FROM), and their disk space comes back with later merges.
  ALTER TABLE ... DELETE would rewrite every part they share with other organizations. So a full copy
  stops before it writes where it would leave less than --min-free-disk-percent (10) of a disk free.

  A rolling deploy runs old and new processes side by side, and each writes to the server its own
  route names. Stored events and spans are safe: the last delta copy brings them across. A trace
  folded by both is not: each server keeps a summary of its own part, and the newer part wins. So the
  organization's tenants are paused in the Ops console while the route changes. Ingestion goes on,
  and the jobs wait in Redis. In order, the same in both directions:
    1. Copy, then run deltas until one takes little time.
    2. Pause the organization id and each project id, and wait until none of their jobs runs.
    3. Run a delta with --since set to the time the previous one started.
    4. Deploy the changed variable, and wait until the last old process has stopped.
    5. Run the same delta once more, then unpause every tenant.

  Background:
    Given a shared ClickHouse configured via CLICKHOUSE_URL
    And the organization "org_1" with projects "project_a" and "project_b"

  # ---------------------------------------------------------------------------
  # Staged routes
  # ---------------------------------------------------------------------------

  @unit @integration
  Scenario: The Ops console can pause every tenant the copy names
    Given the copy names an organization id, and a project id that does not start with "project_"
    When the operator searches the queue's groups for one of them
    Then the console offers to pause that tenant, also while no group is waiting
    And a search that is a group id or several words offers nothing

  @unit
  Scenario: A staged route is parsed apart from the live routes
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server
    When the routing variables are parsed
    Then the staged family maps "org_1" to that server
    And the live family has no route for "org_1"

  @unit
  Scenario: The stores never route to a staged server
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server beside a shared CLICKHOUSE_URL
    When the process opens its stores
    Then the clickhouse member has no private route for "org_1"

  @unit
  Scenario: Migrations reach a staged server
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server
    When the clickhouse-migrate task or the upgrade runner resolves its endpoints
    Then the staged server is not among them
    And the copy task migrates it before a real copy writes to it

  @unit
  Scenario: A broken staged route never blocks live maintenance
    Given two staged variables name "org_1" beside a live private route for another organization
    When the upgrade runner or LangWatchQL provisioning resolves its live endpoints
    Then the shared server and the live private route resolve as before
    And only the staged family is skipped

  @unit
  Scenario: LangWatchQL provisioning reaches a staged server
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server
    When LangWatchQL provisioning lists its private targets
    Then the staged server is among them

  # ---------------------------------------------------------------------------
  # Planning the copy
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The copy plan reads each table's fate from the catalogue
    Given the shared database holds tenant tables, a materialized view and its target table
    When the copy is planned
    Then each table with a tenant column is copied
    And the materialized view itself is skipped
    And the view's target table is refilled by the view, not copied
    And goose's history, the LangWatchQL key map and a pushed server's project keys are skipped

  # The view fires on every copied row of its source whatever --exclude says, so an excluded target
  # would keep the organization's old rows beside the ones the view adds again.
  @unit @integration
  Scenario: Excluding a view's target while its source is copied is refused
    Given a materialized view writing into a target table from a copied source table
    When the copy is planned with --exclude naming only the target table
    Then the target table is refused before any row is written or deleted, naming the source to exclude too
    And excluding both the source and the target skips both

  @unit
  Scenario: A view whose source table is not copied has its target copied
    Given a materialized view reading a table with no tenant column
    When the copy is planned
    Then the view's target table is copied

  @unit
  Scenario: A windowed copy filters each table by its write-time column
    Given a copy window with --since and --until
    When the copy is planned
    Then each copied table is filtered by the first write-time column it has

  @unit
  Scenario: A windowed copy refuses a table it cannot window and cannot repeat
    Given a copy window and a table with no write-time column that does not collapse repeats
    When the copy is planned
    Then that table is refused, telling the operator to run the delta while the route is still staged
    And --exclude <table> leaves it out of the copy instead

  @unit
  # The shared server merges a cancel row away with the row it cancels, so a later window misses
  # the cancel and the target keeps the old row.
  Scenario: A windowed copy never windows a table whose rows cancel each other
    Given a copy window and a CollapsingMergeTree or VersionedCollapsingMergeTree table
    When the copy is planned
    Then that table is not filtered by a write-time column
    And a staged target replaces the organization's rows in it, while a live target refuses it

  @unit
  Scenario: The copy takes little of the shared server unless told otherwise
    When the copy's arguments name no limit
    Then every statement reads with 2 threads and at most 50 MiB a second from disk
    And every statement takes at most 1 GiB of memory
    And the copy waits while a server uses 80 percent of its memory or more
    And --max-threads, --max-read-mib-per-second, --max-memory-mib and --max-server-memory-percent
      change them, and 0 lifts one
    And anything but a whole number is refused

  @integration
  Scenario: A large insert of the copy takes a small part of the server's memory
    Given an organization with more than 150 MiB of events in one table
    When the copy runs with 384 MiB of memory for each statement
    Then every row is on the target

  # The server's limits in bytes go by the average row, so many large payloads beside each other pass
  # them. Only the number of rows read at once holds.
  @integration
  Scenario: A week with many large payloads is copied row by row
    Given a week with 6 payloads of 10 to 60 MB beside each other, between two weeks of small ones
    When the full copy runs with 500 MiB of memory for each statement
    Then it copies each week by itself, and that week a second time, one row at a time
    And what the first try stored is deleted first, so the target stores every row once
    And a second failure stops the copy and names the table and the partition

  @integration
  Scenario: A full copy that failed goes on where it stopped
    Given a full copy to the staged server that stopped at the third of four weeks
    And a row of the second week that was deleted since, two that were added, and a new week
    When the same move runs again
    Then both servers are compared, and the first week stays as it was copied
    And the staged server holds what the old one does, in the tables its views fill as well
    And the first delta starts from the time the first run began

  @integration
  Scenario: A row written or deleted late in a week that stays reaches the new server
    Given a copied week that differs only in rows written after the first run began
    When the same move runs again
    Then the week is not copied again
    And the deltas add its late rows and repeat its late deletes

  @integration
  Scenario: The start of a copy that failed can be told, and never moves forward
    Given a full copy that failed and kept no time
    When the operator runs the move with --copy-began-at
    Then the first delta starts from that time
    And a time in the future is refused, and of two times the earlier one is kept

  @integration
  Scenario: A table whose view keeps a sum starts again as a whole
    Given a stopped copy that left one of two debits, which the view added to its sum
    When the same move runs again
    Then the table and its sum are deleted and copied as a whole
    And the sum is the old server's

  @integration
  Scenario: A sum is right after a copy that took too much memory
    Given a table whose view keeps a sum, and a copy that runs out of memory in its second month
    When the full copy runs
    Then the table and its sum are deleted, and copied from the first month on, one row at a time
    And each row is stored once and the sum is the old server's

  # The old server forgets its deletes after 100 later ones, and the table is then copied as a whole.
  @integration
  Scenario: A delta that copies a whole table goes on after it took too much memory
    Given two tables, one of them with a sum
    When a delta copies both as a whole and runs out of memory in each
    Then a table that takes its rows twice is copied one partition at a time
    And what took too much memory is deleted and copied again, one row at a time
    And the staged server holds what the old one does, and the sum is right

  # Such a value keeps its key and its version, so a comparison would not find it.
  @integration
  Scenario: A copy that stopped while it deleted the old rows keeps none of them
    Given rows of an earlier copy on the staged server, and a value that changed in place since
    When the full copy stops before those rows are deleted, and runs again
    Then the first run stored no start, so the second one trusts no row that lies there
    And it deletes them and copies every row, and the staged server has the new value

  @integration
  Scenario: An insert of a stopped copy ends before the next one begins
    Given an insert of an earlier run that still runs on the old server
    When the full copy runs
    Then it ends that insert before it deletes or compares anything
    And no row of it is on the staged server

  @integration
  Scenario: An insert of a stopped delta ends before the next delta begins
    Given a recorded full copy, and an insert of a later run that still runs
    When the move runs again
    Then it ends that insert before its first delta, and the sums are right

  @integration
  Scenario: A move ends no insert of another organization's copy
    Given an insert of the copy of another organization to the same database
    When a move ends what its own stopped runs left
    Then that insert runs to its end

  @unit
  Scenario: The server that was sent an insert is told to end it
    Given an insert of a stopped copy that one of the servers was sent
    When the next copy begins
    Then that server is told to end it

  # FINAL opens every part it reads at once, so one statement over all weeks needs more memory with
  # every week. A row can count once in each week, on both servers alike.
  @integration
  Scenario: Counting many weeks takes the memory of one
    Given an organization with rows in 40 weeks, more than one statement can count within its limit
    When the copy counts them
    Then it counts every row, one week at a time

  @integration
  Scenario: A row that is in two weeks counts the same on both servers
    Given a row that shared holds in two weeks
    When the full copy counts both servers
    Then it counts the row twice on each, and the servers match

  @integration
  Scenario: Comparing many weeks takes the memory of one
    Given both servers hold the same rows in 40 weeks, more than one statement can compare
    When the move compares every week, and then again after one row of the oldest week is gone
    Then it finds no difference, and then the one of the oldest week

  @integration
  Scenario: Bringing late rows over takes the same memory for a week of any size
    Given a week with more keys on both servers than one statement can hold within its limit
    And rows of that week that shared alone has
    When the driver adds the late rows
    Then the managed server has every one of them once
    And no statement took more than its limit

  @integration
  Scenario: Rows that came back are deleted again, however many there are
    Given rows that the server in use deleted and the move added again
    And more of them than one statement holds the keys of
    When the move deletes them again
    Then every one of them is gone from the server in use
    And its other rows and the rows of the old server stay

  @integration
  Scenario: Adding what a table gained takes the same memory for a table of any size
    Given a table that counts a row twice where it arrives twice
    And a base of it with more rows than one statement can hold within its limit
    When the last copy adds the rows shared gained since that base
    Then the managed server has every one of them once

  @integration
  Scenario: Deleting the old rows takes little of the shared server's memory
    Given shared holds the organization's old rows in large parts of 20 weeks
    When the full copy back runs with --replace-existing
    Then no part takes more than 16 MiB of memory while its rows are deleted

  @integration
  Scenario: A copy waits while a server has little memory left
    Given a server that uses more of its memory than --max-server-memory-percent allows
    When the full copy back runs with --replace-existing
    Then it stops after the longest wait and names the flag
    And it has deleted no row

  @integration
  Scenario: A copy that does not fit beside the old rows is refused
    Given shared holds the organization's old rows
    When the copied rows would leave less of its disk free than --min-free-disk-percent
    Then the copy back stops before it deletes or writes a row, and says how much is missing

  @integration
  Scenario: A target table with a projection is refused before any row is deleted
    Given a table on shared has a projection
    When the full copy back runs with --replace-existing
    Then it stops before it deletes or writes a row, and names the table

  @unit
  Scenario: The fullest replica decides whether a copy fits
    Given a target of three replicas
    When one of them has too little disk space, or none says how much it has
    Then the copy does not start

  @unit
  Scenario: Each replica's memory decides whether a copy goes on
    Given a server of three replicas
    When one of them uses more than its part, or does not say what it uses
    Then the copy waits for the first and stops for the second

  # The tables are partitioned by week, and a server refuses a block of more than 100 partitions.
  @integration
  Scenario: An organization with years of history is copied
    Given an organization whose rows fall in 150 weeks
    When the full copy runs
    Then every row of every week is on the target

  @unit
  Scenario: The target comes from the staged route, or the live one after cut-over
    Given CLICKHOUSE_STAGED_URL__acme__org_1 or CLICKHOUSE_URL__acme__org_1 names the target
    When the copy resolves its endpoints for "org_1" under the label "acme"
    Then it copies to that server
    And it refuses when both are set, when neither is, when a route names "org_1" under another label, or when the target is the shared server at the same host, port and database

  @unit @integration
  Scenario: The task is a dry run unless told otherwise
    Given clickhouse-copy-organization --org org_1 --label acme
    When the arguments are parsed
    Then it is a dry run
    And a dry run leaves the target without a table, since only a real copy migrates it
    And --dry-run=false makes it write

  @integration
  Scenario: The copy takes the organization and every project in its teams
    Given "org_1" with an application project, an archived project and a governance project
    And another organization with a project of its own
    When the task plans the copy of "org_1"
    Then it counts the rows of "org_1" and of each of its three projects
    And it names those four tenants as the ones to pause while the route changes
    And none of the other organization's

  @unit
  Scenario: An organization on a placement is not copied from the shared server
    Given "org_1" is recorded on a placement, so the shared server holds none of its rows
    When the task runs, as a dry run or not
    Then it is refused with the placement named, before anything is copied

  @integration
  Scenario: An empty shared password file is refused
    Given CLICKHOUSE_PASSWORD_FILE names an empty file
    When the task runs
    Then it fails with the file named, before it reads Postgres or ClickHouse

  # ---------------------------------------------------------------------------
  # Copying
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A dry run prints the plan and writes nothing
    Given a migrated source database holding rows for "org_1" and another organization
    And a migrated, empty target database
    When the copy runs as a dry run
    Then each copied table reports the source rows it would copy
    And the target holds no rows

  @integration
  Scenario: The copy moves only the organization's rows and verifies them
    Given a migrated source database holding rows for "org_1" and another organization
    And a migrated, empty target database
    When the copy runs
    Then the target holds every "org_1" row of each copied table and none of the other organization's
    And each copied table reports a matching row count
    And a view's target table on the target is refilled from the copied rows, once

  @integration
  Scenario: A second full copy is refused before it writes
    Given a target that already holds the organization's rows in a table that does not collapse repeats
    When the copy runs again without a window
    Then it is refused before any row is written

  @integration
  Scenario: A delta copy takes only rows written inside its window
    Given rows written on the shared server after the first copy
    And a row the first copy already took that falls inside the delta's window
    When the copy runs with --since set before the first copy's start
    Then it is refused while a rollup with no write-time column is left in the copy
    And with those tables excluded the target gains the new rows and nothing is counted twice

  @integration
  Scenario: A closed window that ends short fails the copy
    Given a copy with --since and --until
    When the target ends up with fewer of a table's rows than the source
    Then the copy fails with the table named as short

  @integration
  Scenario: A target missing a column is refused before any row is written
    Given a source table with a column the target lacks
    When the copy runs
    Then it is refused, naming the table and the column

  @unit @integration
  Scenario: A delta copy to a staged server replaces the tables it cannot window
    Given the target is still staged, so no request or job writes to it
    And a table that cannot take its rows twice, such as a rollup with no write-time column
    When the copy runs with --since
    Then the organization's rows in that table on the target are deleted and copied again in full
    And the tables its views write into are emptied with it and refilled once by those views
    And running the delta again leaves the same totals

  # A staged replace keeps the rows it copied in a base table beside the table on the target. After
  # the flip the shared server takes no more of the organization's writes, so what it gained since
  # the last staged delta is its rows now less the base.
  @unit @integration
  Scenario: A live delta catches up from the base the last staged delta left
    Given a staged delta replaced a rollup and a table whose rows cancel by Sign, leaving their bases
    And the route went live, the target took rows of its own and shared took more before the flip
    When a delta runs against the live route
    Then each table gains what shared gained since the base, and keeps the rows the target wrote
    And a sum goes in negated from the base, a Sign flipped, and a versioned table takes only new rows
    And the catch-up marks each table done, so a second run skips it instead of adding its rows again

  @unit
  Scenario: The source password never reaches an error
    Given the target server rejects a copy statement and echoes it
    When the copy fails
    Then the error names the table and carries no source password

  # ---------------------------------------------------------------------------
  # Copying to a managed server
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A managed target is dialled by shared at the address the operator names
    Given the server of "org_1" is declared managed
    When the copy resolves its endpoints
    Then shared dials CLICKHOUSE_COPY_TARGET_ADDRESS over TLS with the target URL's credentials
    And it refuses when that address is missing or the target URL is not https
    And the copy back asks for CLICKHOUSE_COPY_SOURCE_ADDRESS in the same way

  @unit
  Scenario: Every statement that reads shared's rows runs on shared
    Given a managed target
    When a table is copied, replaced or caught up
    Then the statement that reads the organization's rows runs on shared and writes to the target
    And every other statement runs on the target and names no remote server

  # Without `push` a managed server would be asked to read shared, which it cannot reach.
  @unit
  Scenario: The task lets shared write to a managed server
    Given the server of "org_1" is declared managed
    When the copy task runs for "org_1"
    Then the copy is made with shared as the writer, on the managed server's own cluster and replicas

  # insert_quorum = 'auto' never returns on a managed server of one replica.
  @unit
  Scenario: The quorum of a managed target is counted from its replicas
    Given a managed target whose cluster reports its replicas
    When a helper table is written on it
    Then the insert waits for a majority of them, and for none where there is one replica
    And a server that reports no replica is refused

  # A service may write one insert from several threads. Their blocks start two quorum writes at
  # once, and ClickHouse refuses the second (Code 286).
  @unit
  Scenario: A helper table larger than one block reaches its quorum
    When a helper table is written with a quorum of replicas
    Then one thread writes it, whatever the server's own number of insert threads

  # A majority leaves one replica of three behind. It refuses a consistent read until it has the
  # rows (Code 289), and a plain count on it is short.
  @integration
  Scenario: Every replica of a managed server catches up before the copy reads it
    Given a managed server of three replicas, where the one that answers lags
    When the copy writes a helper table and then reads it
    Then it waits for every replica first, with a question and no statement in the cluster's queue
    And a table whose first count is short is counted again after every replica caught up

  # A replica makes a new table after the one that was asked. An insert that needs two of them is
  # refused until then (Code 285), or waits for a replica that never counts itself in.
  @unit @integration
  Scenario: A new helper table is written only once every replica serves it
    Given a managed server of three replicas
    When the copy creates a helper table
    Then it writes no row to it before each replica says that it serves the table
    And a replica that never does stops the copy, which says how many do

  @integration
  Scenario: Shared fills a managed server with only the organization's rows
    Given a migrated source database holding rows for "org_1" and another organization
    And a migrated, empty target database that the source writes to
    When the full copy, a repeated delta and a repeated live delta run
    Then the target holds every "org_1" row once and none of the other organization's
    And the rows the target took itself after going live are kept

  @unit @integration
  Scenario: A copy that cannot reach the managed server writes nothing
    Given shared cannot reach the address named for the managed server
    When the copy runs
    Then it fails naming the table it probed and no password, before any row is written or deleted

  @integration
  Scenario: A dry run plans against a server whose database does not exist yet
    Given a staged server that holds no database for the organization
    When the copy runs as a dry run
    Then it reports the rows it would copy and creates no database

  # ---------------------------------------------------------------------------
  # Copying back to shared
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A retired route is never routed to
    Given CLICKHOUSE_RETIRED_URL__acme__org_1 names a server beside a shared CLICKHOUSE_URL
    When the routing variables are parsed and the process opens its stores
    Then the retired family maps "org_1" to that server
    And the clickhouse member has no private route for "org_1"

  @unit
  Scenario: The copy back reads the live route before the flip and the retired one after
    Given CLICKHOUSE_URL__acme__org_1 or CLICKHOUSE_RETIRED_URL__acme__org_1 names the organization's server
    When the copy back resolves its endpoints for "org_1" under the label "acme"
    Then it reads that server and writes the shared database
    And shared dials that server with the server's own credentials
    And it refuses when both are set, when neither is, when only a staged route is, when any route names "org_1" under another label, when a malformed live route sits beside a retired one, or when the source is the shared server at the same host, port and database

  @unit
  Scenario: The copy back is a dry run that refuses old rows on shared unless told to replace them
    Given clickhouse-copy-organization-back --org org_1 --label acme
    When the arguments are parsed
    Then it is a dry run that does not replace existing rows
    And --replace-existing with --since or --until is refused
    And the copy to the organization's own server takes no --replace-existing

  @unit @integration
  Scenario: Every write to shared is scoped to the organization's tenant ids
    Given shared holds rows of "org_1" and of another organization "org_2"
    When the copy back deletes, inserts and catches up rows on shared
    Then every statement filters on the tenant ids of "org_1"
    And an empty tenant id is refused before any statement runs
    And the rows of "org_2" in every table on shared are unchanged, counted and hashed before and after

  # Shared keeps the rows it had when the organization moved. Copying over them would keep rows the
  # organization's server deleted since, and would count rollups twice.
  @unit @integration
  Scenario: A copy back refuses the organization's old rows on shared unless told to replace them
    Given shared still holds the rows "org_1" had when it moved
    When the full copy back runs without --replace-existing
    Then every table holding them is refused, naming --replace-existing, before any row is written
    And --replace-existing is refused with a window, or once shared takes the organization's writes

  @integration
  Scenario: A copy back that cannot reach the organization's server deletes nothing
    Given shared cannot reach the native address of the organization's server
    When the full copy back runs with --replace-existing
    Then it fails, naming the table it probed and no password, before any row is deleted
    And so does a native address that reaches a server whose table is not the source's own, by the id each server gives it, or a source table with no id to compare

  @integration
  Scenario: A full copy back with --replace-existing leaves shared holding exactly the organization's server's rows
    Given shared still holds the rows "org_1" had when it moved, one of them deleted on its server since
    And the organization's server holds a row of another organization
    When the full copy back runs with --replace-existing while the live route still routes "org_1"
    Then the rows of "org_1" on shared are deleted in every planned table, view targets included
    And shared then holds exactly the rows of "org_1" its server holds, verified by count
    And the deleted row does not come back and the other organization's row is never copied
    And the recorded label of "org_1" stays set
    And every base and catch-up mark of "org_1" on shared is dropped, so no catch-up starts from them

  # ClickHouse drops an insert equal to a recent one, also when its rows were deleted in between.
  @integration
  Scenario: A copy that runs again writes the rows it has just deleted
    Given shared drops an insert equal to a recent one, as a replicated table does
    When the same copy back runs twice with --replace-existing
    Then shared holds the organization's rows after each run

  @unit @integration
  Scenario: Shared too old to repeat a push is refused
    Given a managed server that reads deduplicate_insert and a shared server without that setting
    When the copy to the managed server is planned
    Then it is refused before any write, naming the version shared needs
    And where a server knows the setting its statements carry it, and elsewhere insert_deduplicate alone

  @integration
  Scenario: A delta copy back before the flip takes new rows and replaces the rollups on shared
    Given the organization's server took rows after the full copy back
    When the copy back runs with --since while the live route still routes "org_1"
    Then shared gains the new rows, taking an overlap without counting it twice
    And the rollups of "org_1" on shared are replaced in full and keep a base, as often as it runs

  # After the flip shared takes the organization's writes, and workers that had not flipped yet may
  # have written late rows to the organization's server.
  @integration
  Scenario: A copy back after the flip catches shared up from the base the last delta left
    Given CLICKHOUSE_URL__acme__org_1 is renamed to CLICKHOUSE_RETIRED_URL__acme__org_1
    And shared took rows of its own and the organization's server took late rows before every worker flipped
    When the copy back runs with --since
    Then each table gains the late rows once and keeps the rows shared wrote
    And the catch-up marks each table done, so a second run skips it instead of adding its rows again

  # A catch-up writes to a server that serves the organization, so a failure must never leave half
  # of it applied or let a retry apply it twice.
  @integration
  Scenario: A catch-up that fails while reading the organization's server changes nothing
    Given the route flipped back and a base is on shared
    When the catch-up fails while it reads the late rows from the organization's server
    Then shared's rows of "org_1" and the base are as they were
    And the next catch-up adds the late rows once

  # The insert runs under a query id taken from its pending table, so the query log tells a retry
  # whether it reached shared.
  @integration
  Scenario: A catch-up that stopped while adding its rows resumes from the query log
    Given a catch-up stopped while it added its rows to a table on shared
    When the catch-up runs again
    Then a table whose insert finished is marked done and gains nothing more
    And a table whose insert failed before it started catches up again from its base, adding its rows once

  @integration
  Scenario: A catch-up that stopped while adding its rows is refused, never repeated
    Given a catch-up stopped while it added its rows to a table on shared
    And the query log has no answer for its insert, or shows it failed after it started, since blocks commit one by one
    When the catch-up runs again
    Then that table is refused, naming how to put it back as a base or mark it done
    And no row is added to it

  # In a Replicated database only a Replicated engine's rows reach every replica, and each
  # statement may reach another replica than the one before it.
  @unit @integration
  Scenario: On a Replicated shared database the copy's helper tables replicate
    Given shared's database uses the Replicated engine
    When the copy back creates a base or a pending table
    Then the table uses ReplicatedMergeTree, as the migrations do
    And every insert into a helper table waits for a quorum of replicas, and every read of one is sequentially consistent
    And a replace fills the base from the source and the live table from the base, so both hold one read
    And with CLICKHOUSE_CLUSTER set, a stopped catch-up reads the query log of every replica

  # The stores refuse an organization recorded as private whose route is gone, never serving it from
  # shared. A retired route naming the recorded label is the operator's flip back: it lifts that
  # refusal on every process that reads it, so no write is refused between the flip and the run.
  @unit
  Scenario: The flip back serves the organization from shared at once
    Given "org_1" is recorded on the ClickHouse label "acme"
    And CLICKHOUSE_URL__acme__org_1 is renamed to CLICKHOUSE_RETIRED_URL__acme__org_1
    When a process with that variable routes a tenant of "org_1"
    Then it serves it from shared and does not report it as recorded private
    And a retired route naming another label is still refused, never shared
    And an organization with a live route keeps it, whatever retired route it also has

  @integration
  Scenario: The flip back releases the recorded label so shared serves the organization
    Given "org_1" is recorded on the ClickHouse label "acme"
    And CLICKHOUSE_URL__acme__org_1 is renamed to CLICKHOUSE_RETIRED_URL__acme__org_1
    When the copy back runs with --dry-run=false
    Then it clears the recorded label after its plan is accepted and before it writes
    And a running process without the retired variable serves "org_1" from shared within a minute
    And a dry run reports the release and keeps the label
    And a label other than "acme" is refused, and kept


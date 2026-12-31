Feature: An operator puts stored rows on their project's retention without losing one

  Rows stored on fewer days than their project's setting would be deleted too early. The task
  stored-retention-repair raises them, for every project at once: one update per table and
  partition. It only ever raises: a row is never put on fewer days. It works on the shared
  ClickHouse servers, or with --organization on the server an organization has for itself.

  An update rewrites the part a row lies in, and while a table has a rule that deletes rows by
  date, ClickHouse also drops the part's rows that are past theirs. So the task never writes to a
  table that has such a rule on any replica: it leaves the table out and names it, and refuses when
  the table was asked for. It also refuses while members' own rewrites on the shared servers are
  not held (retention-rewrite-hold.feature). The operator takes the rules off first and puts them
  back after, outside this task.

  Don't put the delete rule back with a plain ALTER. The script for it follows separately.

  It shows what it would do unless it is run with --apply. A second run reads the rows again, so a
  run that stopped goes on where it ended: a partition with no short row is left alone.

  @unit
  Scenario: Without --apply nothing is written
    Given a project keeps its traces for 371 days and holds rows on 49 days
    When the repair runs without --apply
    Then the short rows, the parts to rewrite and their bytes are answered per table and partition
    And no row is changed

  @integration
  Scenario: Rows below their project's setting are raised
    Given two projects with different settings hold rows below them in one partition
    When the repair is applied
    Then one update puts each row on its own project's setting
    And counting again finds no short row

  @integration
  Scenario: A row on more days than the setting, or kept forever, is left as it is
    Given a project keeps its traces for 49 days
    And it holds rows on 371 days and rows kept forever
    When the repair is applied
    Then those rows keep their days

  @integration
  Scenario: Rows of a project that keeps its data forever are kept forever
    Given a project keeps its traces forever and holds rows on 49 days
    When the repair is applied
    Then its rows are kept forever

  @integration
  Scenario: No row is lost when every row of a part is past its date
    Given the table has no delete rule
    And every row of a part is past its date
    When the repair is applied
    Then every row is still stored

  @integration
  Scenario: Raised rows are still there after the rule is back
    Given rows past their old date were raised while the table had no delete rule
    When the rule is back with each part's end date read again from its rows
    And ClickHouse deletes by date again
    Then every raised row is still stored, and a row past its own date is gone
    And a table that got its rule back with a plain ALTER has lost the raised rows

  @integration
  Scenario: The event log is raised per category
    Given the event log holds trace events and scenario events of one project, below their settings
    When the repair is applied
    Then each event is put on its own category's setting
    And an event of a kind that is never deleted is kept forever

  # A sign-up card lives 90 days and a digest send 49, whatever the project's setting.
  @integration
  Scenario: An event of a kind with a fixed period keeps it
    Given the event log and its id index hold sign-up card events on 90 days and digest send events on 49
    And some of them are stored under a project whose setting is longer
    When the repair is applied
    Then each of them stays on its own days
    And the project's other events are raised

  # The index holds no event type, so its rows cannot be compared with the event's own days. Such
  # events are also stored under tenants that are no project, and their index rows are kept too.
  @integration
  Scenario: The index row of a never-expiring event is kept forever
    Given a project's trace holds an event that is never deleted
    And the event log's id index holds that trace's row on 49 days
    When the repair is applied
    Then the index row is kept forever
    And the row of a trace with no such event is put on the project's setting
    And without --apply the bytes that update can rewrite at most are logged

  @integration
  Scenario: An id index is raised with its source
    Given an id index holds rows below the setting of its source
    When the repair is applied
    Then its rows are put on that setting
    And its rows of a project that keeps its data forever are put on 65535 days, as the index marks them

  @integration
  Scenario: Every table with a retention takes the update
    Given every table the shipped migrations give a retention holds a row below its project's setting
    And none of them has a delete rule
    When the repair is applied
    Then no table holds a row below the setting

  @integration
  Scenario: A table with a delete rule is never written to
    Given one of the tables still has a rule that deletes rows by date
    And it holds a row past its date and a row below its project's setting
    When the repair is applied
    Then that table is named, and its rows are still stored on their own days
    And the short rows of the tables without a rule are raised
    And a repair asked for that table by name is refused before anything is written

  @unit
  Scenario: Nothing is repaired while every table has a delete rule
    Given every table has a rule that deletes rows by date
    When the repair is applied
    Then it is refused and no row is changed

  @integration
  Scenario: An organization's own ClickHouse server is repaired by itself
    Given an organization has a ClickHouse server of its own
    And that server and the shared servers both hold rows below their projects' settings
    When the repair is applied for that organization
    Then the rows on its own server are raised
    And the rows on the shared servers keep their days
    And an organization without a server of its own is refused by name

  # The switch covers the shared servers only.
  @unit
  Scenario: An organization's own server is repaired without the switch
    Given the operator switch that holds retention rewrites is off
    When the repair is applied for an organization with its own server
    Then its rows are raised
    And a delete rule on that server is respected as on the shared ones

  @unit
  Scenario: A delete rule put back during the repair stops it
    Given a table's delete rule is put back after the repair started
    When the repair reaches that table
    Then it stops before writing to it

  @unit
  Scenario: A delete rule put back during an update fails the run
    Given a table's delete rule is put back while an update of it runs
    When the update is done
    Then the run stops and says whether the update lost rows
    And it does so too when the update still runs at the time limit

  # The part log holds, for each part an update wrote, the rows it read and the rows it kept.
  @integration
  Scenario: Rows an update drops are counted, and the repair stops at once
    Given a table's delete rule is put back after the last look for one and before the update runs
    And the partition holds rows past their date that the update does not raise
    When the update is done
    Then the run fails with the table, the partition, and the rows before and after
    And no other partition is updated
    And the result line gives the number of lost rows

  @integration
  Scenario: A part the update does not touch is not taken for a loss
    Given a partition has a part with short rows and a part without one
    When the repair is applied
    Then both parts are checked and no row is reported as lost

  @unit
  Scenario: An update that could not be checked for lost rows fails the run
    Given an update is done
    When a part of it is in no replica's part log, or the log cannot be read
    Then the run fails and says that the update was not checked
    And the result line never says that the repair is complete

  @unit
  Scenario: Every replica has to tell about an update
    Given a table has several replicas
    When one of them wrote the new part and another fetched it
    Then the update counts as checked
    And it does not while a replica has logged nothing, or none has written the part itself

  @unit
  Scenario: The plan says whether lost rows could be seen
    Given the part log of a replica cannot be read or has no entry
    When the repair runs without --apply
    Then the plan is answered, and it says that --apply would be refused and why
    And --apply is refused before anything is written

  @unit
  Scenario: The last log lines are enough to judge a run
    When a repair ends, or stops
    Then one line per table gives its short rows left and its lost rows
    And one last line gives both in all, the projects left out, and whether the repair is complete

  @unit
  Scenario: A run that stops waiting names the update that may still run
    Given an update was sent
    When the run is cancelled, or a read fails, before that update is done
    Then the error names the update, the table and the partition
    And it does so too when sending the update failed, as the server may have taken it
    And it says to keep the delete rules off until the update is done or killed

  @unit
  Scenario: The repair is refused while members' rewrites are not held
    Given the operator switch that holds retention rewrites is off or cannot be read
    When the repair is applied
    Then it is refused and no row is changed

  @unit
  Scenario: A project without a setting is skipped and named
    Given a partition holds short rows of a project with no project row
    When the repair is applied
    Then that project's rows are left as they are and the project is named
    And the other projects' rows are raised

  @unit
  Scenario: The repair stops before a disk gets too full
    Given rewriting a partition would leave a replica's disk less than 12% free
    When the repair reaches that partition
    Then it waits for the space of earlier rewrites, then stops with the disk and the space named
    And the partitions before it stay repaired

  @unit
  Scenario: A replica that cannot be asked stops the repair
    Given the tables have more replicas than answer
    When the repair is applied
    Then it is refused and no row is changed

  @unit
  Scenario: An update still running on a table is not joined by another
    Given an update of another kind still runs on a table
    When the repair reaches that table
    Then it stops and names the table

  @unit
  Scenario: An update that fails on a replica stops the repair
    Given ClickHouse reports a reason why the update cannot finish on one replica
    When the repair waits for it
    Then it stops with the table, the partition and the reason

  # ClickHouse runs a cancelled part again by itself and lists the cancellation until it is done.
  @unit
  Scenario: An update whose part the server cancelled is waited for
    Given ClickHouse lists a cancelled part as the reason an update has not finished
    When the repair looks at the update
    Then the update still runs and can finish
    But any other listed reason says it cannot

  @unit
  Scenario: Rows stored below the setting while the update ran are raised once more
    Given a short row is stored in a partition while its update runs
    When the update is done
    Then the partition is counted again and updated once more
    And what is still short after that is answered
    And the task ends with an error that names the partitions still holding short rows

  @unit
  Scenario: The repair can be kept to named tables and one partition
    When the repair is run for one table and one partition
    Then only that partition is read and written
    And a table the repair does not cover is refused by name
    And so is a partition the table does not hold

  @unit
  Scenario: A partition too large for one read is read part by part
    Given a read of a partition stops at its time limit
    When the repair is applied
    Then the partition is read one part at a time, and a part merged meanwhile is read as its new one
    And a part answered as empty is read again after a pause, as a replica may not have it yet
    And its short rows are raised

  @unit
  Scenario: What could not be read is named and fails the run
    Given one part of a partition is too large to be read
    When the repair is applied
    Then the other partitions are raised
    And that partition is named, and the task ends with an error

  @unit
  Scenario: A run ends at its time limit
    Given the repair is run with a time limit
    When the limit has passed
    Then no other partition is begun, and those left are named
    And no other update is sent, and one still running is no longer waited for

  @integration
  Scenario: One part of a partition can be read by itself
    Given a partition has two parts
    When one of them is read
    Then only its rows are answered, and none for a part the server no longer holds

Feature: ClickHouse analytics stays available under concurrent query load
  When many dashboards, monitor graphs, and live "new traces" pollers hit ClickHouse
  at the same time, the server can briefly reject queries with
  "Too many simultaneous queries. Maximum: 100." This is a transient overload
  signal, not a failure of the request itself: a slot frees within moments.

  Reads are idempotent, so the platform should ride through a transient overload
  spike instead of surfacing it to the operator as a 500. Live pollers should ease
  off when ClickHouse is overloaded so the client does not amplify the storm.

  Background:
    Given a user is viewing analytics backed by ClickHouse

  @unit @regression
  Scenario: A read rejected for transient overload is retried and succeeds
    Given ClickHouse rejects the first read with "Too many simultaneous queries"
    And the next read would succeed once a query slot frees
    When the analytics query runs
    Then the read is retried after a short backoff
    And the user receives the query result instead of an error

  @unit @regression
  Scenario: A read that keeps failing transiently eventually surfaces the error
    Given ClickHouse rejects every read with a transient overload error
    When the analytics query runs
    Then the read is retried a bounded number of times with backoff
    And the error is surfaced only after retries are exhausted

  @unit @regression
  Scenario: A read failing with a non-transient error fails fast
    Given ClickHouse rejects a read with a query syntax error
    When the analytics query runs
    Then the read is not retried
    And the error is surfaced immediately

  # Writes are not idempotent: there is no insert dedup token, so a batch that
  # failed after it was sent (a reset, a hang up, a cancelled query) may already
  # have landed, and retrying it in place writes it twice. The job that owns the
  # write retries it instead. Two failures wrote nothing: a refused connection sent
  # nothing, and a server at its statement limit (Code 202) refuses before it runs.

  @unit @regression
  Scenario: An insert that failed after it was sent is not retried in place
    Given ClickHouse drops the connection while an insert is in flight
    When the insert runs
    Then the insert is attempted exactly once
    And the failure is surfaced to the caller unchanged

  @unit @regression
  Scenario: An insert whose connection was refused before sending is retried
    Given ClickHouse refuses the connection for the first insert attempt
    When the insert runs
    Then the insert is retried and the batch is written once

  @unit
  Scenario: A statement ClickHouse has no room for is retried in place
    Given ClickHouse refuses a statement with Code 202, whichever of its limits was reached
    When a read, an insert or an insert that carries several runs
    Then it is sent again after a wait, a bounded number of times
    And an insert's rows are written once

  # One write can wait four times: for its organization's move, for a statement slot, for a server
  # with no room, and for a delete to end. A caller of our API waits 20 seconds at least, so in an
  # API process all waits of one write end within 18 seconds. A worker has no caller that waits.

  @unit
  Scenario: All waits of one write in an API process share one limit
    Given an API process whose organization's writes are held for 15 seconds
    And a server that has no room for a statement after that
    When an insert runs
    Then it is refused within 18 seconds with a 503 that says to try again
    And none of its rows are stored, also not when the server has room again

  @unit
  Scenario: A write that is still held at its limit is refused and not sent later
    Given an API process whose insert may wait for less time than its organization is held
    When the time it may wait is over
    Then it is refused with a 503 that says to try again
    And its rows are not stored after the hold

  @unit
  Scenario: A write that was held waits for a statement slot only for the time left
    Given an API process whose organization's writes are held for 10 seconds
    And no statement slot is free after that
    When an insert runs
    Then it is refused after 18 seconds with a 503 that says to try again
    And its rows are not stored once a slot is free

  @unit
  Scenario: A write is not sent when its process wakes up after its limit
    Given an API process so busy that a wait of a write ends later than it should
    When the end of the hold, a statement slot or the next try comes only after the write's limit
    Then the write is refused with a 503 that says to try again
    And its rows are not stored

  @unit
  Scenario: A write with no time left still runs where it need not wait
    Given an API process whose write has used all the time it may wait
    When a statement slot is free and the server has room
    Then the write runs once

  @unit
  Scenario: A write with no time left is refused where it would have to wait
    Given an API process whose write has used all the time it may wait
    When every statement slot is taken
    Then the write is refused as overloaded
    And its rows are not stored when a slot comes free

  @unit
  Scenario: The limit of a write's waits never cuts off a statement the server runs
    Given an API process whose insert was held before it was sent
    When the server takes longer to store the rows than a write may wait
    Then the insert ends when the server has stored them

  # The server does not learn that the request ended: it stores the rows or not, and the client
  # cannot know which. So the client never sends such an insert again by itself.
  @integration
  Scenario: An insert whose request is cut off fails for its caller and may be stored
    Given an insert that the server still runs, or still holds in its buffer
    When the client's request for it is cut off
    Then its caller gets an error
    And the server stores the rows once all the same
    And after a second attempt a table that replaces rows by their key shows them once
    But a table that adds rows up has added them twice

  @unit
  Scenario: An insert shares a statement only with one that waits no longer than it may
    Given an API process where an insert waits for a statement slot
    When an insert that was held before joins, and has less time left
    Then it waits in a statement of its own until its own time is over

  @unit
  Scenario: A worker's write keeps the full time of each wait
    Given a worker and a server that has no room for a statement
    When an insert waits for a slot and is then refused by the server
    Then it is sent again as often as any statement is
    And the job gets the server's own refusal

  @integration
  Scenario: An insert and a delete of an API process both end before their caller gives up
    Given an API process whose organization's writes are held for 15 seconds
    When an insert meets a server with no room for it, and a delete is sent that does not end
    Then the insert is refused and the delete is told to run on, each within 18 seconds
    And the rows of the refused insert are not stored

  @unit @regression @unimplemented
  Scenario: The traces view updates on its server event and never on a timer
    Given the traces view is showing the newest traces
    When ClickHouse is overloaded and a read fails
    Then no timer retries it
    And the view updates again on the next server event that names new traces



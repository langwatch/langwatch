Feature: Migrations wait for a ClickHouse that is still starting
  The app and the workers run the ClickHouse migrations at boot. On a fresh
  Helm install the chart-managed ClickHouse takes about a minute to accept
  connections, and until then every connection is refused. The migration step
  waits for the server instead of exiting, so a new install boots without a
  pod restart.

  @unit
  Scenario: A ClickHouse that starts accepting connections is waited for
    Given ClickHouse refuses connections for the first attempts
    When the migration step checks the server
    Then it retries until the server answers
    And it logs that it is waiting for ClickHouse, without the password

  @unit
  Scenario: A ClickHouse that never comes up fails after the wait
    Given ClickHouse refuses every connection
    When the configured wait passes
    Then the migration step fails naming the server and the wait setting

  @unit
  Scenario: A ClickHouse that never answers fails at the wait
    Given a ClickHouse ping that never answers
    When the configured wait passes
    Then the migration step abandons the ping and fails

  @unit
  Scenario: A hung ping is abandoned and retried
    Given the first ClickHouse ping never answers
    And ClickHouse answers the next attempt
    When the migration step checks the server
    Then it gives up on the hung ping after one attempt's timeout
    And it succeeds on the retry within the wait

  @unit
  Scenario: A server that answers with an error is not retried
    Given ClickHouse answers the check with an authentication failure
    When the migration step checks the server
    Then it fails on the first attempt

  @unit
  Scenario: A busy ClickHouse is waited for with a growing backoff
    Given ClickHouse answers the first checks with Code 202, too many simultaneous queries
    When the migration step checks the server
    Then it retries with a backoff that doubles from two seconds up to ten
    And it succeeds once ClickHouse takes the query

  @unit
  Scenario: A ClickHouse that stays busy fails after the wait with a clear next step
    Given ClickHouse answers every check with Code 202
    When the configured wait passes
    Then the migration step fails in the preflight phase saying ClickHouse stayed too busy
    And it names CLICKHOUSE_MIGRATE_WAIT_SECONDS and how to get past it

  @unit
  Scenario: A migration statement refused by a busy ClickHouse is run again
    Given goose fails a statement with Code 202, which ClickHouse refuses before running it
    When the migration runs
    Then it runs again after a backoff until ClickHouse takes it
    And past the wait it fails saying ClickHouse stayed too busy
    But a dropped connection or a timeout on a write is not replayed, since the write may still run

  @unit
  Scenario: A zero wait fails on the first refused connection
    Given CLICKHOUSE_MIGRATE_WAIT_SECONDS is 0
    And ClickHouse refuses connections
    When the migration step checks the server
    Then it fails on the first attempt

  @unit
  Scenario: An unset wait setting uses the default
    Given CLICKHOUSE_MIGRATE_WAIT_SECONDS is not set
    When the wait is read
    Then it is 180 seconds

  @unit
  Scenario: Credentials in the ClickHouse URL never reach the log
    Given CLICKHOUSE_URL carries the user and password as query params
    When the migration step logs the server URL
    Then the logged URL has neither the user nor the password

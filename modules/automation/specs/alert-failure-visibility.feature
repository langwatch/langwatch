Feature: An alert that cannot be delivered says why, and a busy database never reads as a failure

  A Slack automation's default message used to carry every trace's whole
  input and output, so a large trace made Slack refuse the message with HTTP
  400, and the log said only "Slack webhook dispatch failed". The graph alert
  heartbeat logged a ClickHouse refusal for a project as an error although the
  next tick sweeps it again.

  @unit
  Scenario: A Slack default message about a large trace fits what Slack accepts
    Given a Slack automation with no custom template
    When it fires for a trace whose input and output are 100 KB each
    Then each value in the message is cut to 200 characters
    And the whole message stays under Slack's 40,000-character limit

  @unit
  Scenario: A Slack webhook refusal names the HTTP status Slack answered
    Given a Slack incoming webhook that answers HTTP 400
    When the automation fires
    Then the dispatch error names "HTTP 400"
    And it is not retried

  @unit
  Scenario: The log of a failed Slack send holds neither the alert nor the webhook address
    Given a value alert whose Slack incoming webhook answers HTTP 404
    When the alert fires
    Then the log line holds the error's names, codes and status
    And neither the alert's text nor the webhook address is in the line

  @unit
  Scenario: A graph alert heartbeat refused by ClickHouse warns and sweeps the project on the next tick
    Given ClickHouse refuses the heartbeat's read for one project with "clickhouse_overloaded"
    When the heartbeat sweeps
    Then a warning is logged for that project and no error
    And the other projects are still swept

  @unit
  Scenario: A long configured message on a default digest stays under Slack's limit
    Given a Slack automation with no custom template and a 100,000-character message
    When its digest renders the default message
    Then the message is cut to 3,000 characters
    And a cut never splits an emoji in half

  @unit
  Scenario: A default Slack digest lists at most ten matches and counts the rest
    Given a Slack automation with no custom template whose digest crosses its daily ceiling
    When the digest would list 30 matches
    Then it lists 10 of them
    And the other 20 join the count of matches not listed, linked to the traces page

Feature: Topic clustering writes trace assignments via the AssignTopic command queue

  Background:
    Topic clustering's `storeResults` is the gate between the clustering
    output (topics + per-trace assignments) and the systems that read it.
    It must write Postgres `Topic` rows AND emit AssignTopic commands so
    ClickHouse `trace_summaries.TopicId` gets populated; without the
    latter the UI "Top Topics" surface stays empty even when topics
    exist. There is no Elasticsearch dual-write any more, the storage is
    Postgres for topic catalog + ClickHouse for per-trace assignments.

  # Incremental runs used to re-read every unassigned trace in the hot tier each day, and their
  # assignments to traces older than the summary read window never landed, so the same traces
  # were embedded again on every run.

  @integration
  Scenario: A topic assignment lands on a trace older than the summary read window
    Given a trace that occurred 40 days ago
    When clustering assigns it a topic and subtopic
    Then the assignment is stamped with the trace's own time
    And trace_summaries carries the topic, so the next incremental run does not read the trace
    And an assignment stamped with the current time would not reach the trace
    And a trace whose time is unknown is stamped with the current time

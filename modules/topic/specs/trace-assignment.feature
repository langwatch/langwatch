Feature: Topic clustering writes trace assignments via the AssignTopic command queue

  Background:
    Topic clustering's `storeResults` is the gate between the clustering
    output (topics + per-trace assignments) and the systems that read it.
    It must write Postgres `Topic` rows AND emit AssignTopic commands so
    ClickHouse `trace_summaries.TopicId` gets populated; without the
    latter the UI "Top Topics" surface stays empty even when topics
    exist. There is no Elasticsearch dual-write any more, the storage is
    Postgres for topic catalog + ClickHouse for per-trace assignments.

  @unit
  Scenario: Trace assignments flow through the AssignTopic command queue
    Given the clustering run produced topics and per-trace assignments
    When storeResults persists the result
    Then no Elasticsearch call is made
    And one AssignTopic command is emitted per assigned trace
    And the topic name is forwarded so the projection can stamp it on trace_summaries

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

  @unit
  Scenario: A trace the service lists twice is assigned once
    Given the clustering service lists a trace under its topic and again under a new subtopic
    When storeResults persists the result
    Then one AssignTopic command is sent for that trace, carrying the subtopic

  @unit @integration
  Scenario: A finished run moves the clustering watermark so the next run skips what it read
    Given a project in incremental mode whose last finished run read traces up to a watermark
    When the daily wake or a manual request starts a run
    Then the run reads only traces that occurred after the watermark and at least an hour before the run started
    And every continuation page of that run reads the same window
    And when the run's last page lands the watermark moves to the end of the run's window
    And a project with no finished run yet reads the whole hot tier once

  @unit
  Scenario: A run that clustered nothing leaves the watermark where it was
    Given a project with a clustering watermark
    When its run fails, or its walk ends because no clustering model is configured or batch clustering ran recently
    Then the watermark does not move and the next run reads the same traces again
    And a run recorded before runs carried a window does not move the watermark

  @unit
  Scenario: A batch run still reads every trace in the hot tier
    Given a project that has fewer than 1200 assigned traces
    When a run starts with a watermark
    Then the page reads the hot tier without the watermark

  @unit
  Scenario: A rebuild replaces the project's topics on the first page that records any
    Given a batch run that walks several pages of conversations
    When a page records topics and no earlier page of the run did
    Then that page replaces the project's earlier topics
    And every later page of the same run merges, so the earlier pages' topics survive
    And a first page that records no topics leaves the replacement to the next page that does

  @unit
  Scenario: An incremental run repairs conversations labelled with a topic that no longer exists
    Given a project whose conversations carry labels naming topics that are no longer stored
    When an incremental run starts with a watermark
    Then its first page also reads those conversations, however old, within the hot tier, in a separate bounded read
    And conversations without any label are still read only from the watermark on
    And the cursor of later pages follows the unlabelled read alone

  @unit
  Scenario: A repaired conversation the service leaves unassigned is marked, so later runs skip it
    Given an incremental run read a conversation whose label names a missing topic
    When the clustering service assigns it no topic
    Then its label is set to the empty mark on each missing side
    And a later run does not read it again as a missing-topic label

  @unit
  Scenario: A rebuild's later pages place their conversations in the topics its earlier page recorded
    Given a batch run whose earlier page recorded topics
    When a later page of the same run clusters its conversations
    Then it places them into the topics the run already recorded, as an incremental page does
    And it mints no second set of topics, so the project ends the run with one topic per theme

  @unit
  Scenario: A rebuild's later page waits for the run's topics to be stored
    Given a batch run whose earlier page recorded topics that are not stored yet
    When a later page of the same run starts
    Then it checks the stored topics again, for up to a minute, until the store has finished saving a record made after the latest recording page was requested
    And when that never happens it fails without clustering or recording anything, so the page is retried

  @unit
  Scenario: A worker backlog that delays storing the run's topics does not end the run
    Given a run whose earlier page recorded topics that a worker backlog keeps from being stored
    When a later page of the run finds them missing, however often
    Then the page is offered again without spending one of its attempts, even its last
    And a page offered again after its minute looks once, so it holds no slot other projects need
    And no failed run is recorded
    And after 12 hours without them the page fails as any other failure does

  @unit
  Scenario: A rebuild's later page is not released by the seed of a project's first run
    Given a project whose topics predate event-sourced ownership and whose first run seeds them on page 1
    When a later page of that run starts while only the seed is stored
    Then it keeps waiting, because the seed carries the time of the newest pre-ownership topic, which is before any page was requested
    And it places its conversations in the topics page 1 recorded once they are stored

  @unit
  Scenario: An incremental run's later page waits for the topics its earlier page created
    Given an incremental run whose earlier page created new topics
    When a later page of the same run starts
    Then it waits until those topics are stored
    And it places its conversations among them, so it never creates the same topics again

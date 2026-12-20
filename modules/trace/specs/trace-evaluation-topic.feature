Feature: Trace labels a trace with a topic its project's topic evaluation found
  Topic hands trace each live topic of a project's default topic evaluation (ADR-266). Trace
  stamps the assignment with the trace's OccurredAt, so the summary folds read it back, and
  clears the trace's subtopic, since the evaluation keeps none.

  @unit
  Scenario: An evaluation topic is stamped with its trace's OccurredAt and clears the subtopic
    Given a trace stored a day before the topic was reported
    When topic asks trace to label it with a topic
    Then trace sends one topic assignment at the trace's OccurredAt with an empty subtopic

  @unit
  Scenario: A trace not stored within reach is skipped
    Given no trace is stored within reach of when the topic was reported
    When topic asks trace to label it with a topic
    Then no topic assignment is sent and the skip is logged

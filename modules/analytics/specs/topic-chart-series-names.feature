Feature: Charts grouped by topic name their series after the topic

  The Topics page charts (Threads Per Topic, Most Discussed Topics) and any custom chart grouped by
  topic or subtopic bucket on the topic id. The legend names each series after the topic, the same
  name the Top Topics list shows, so a reader never sees a raw id such as topic_lUnlgfpqEi7f (#9416).

  Rule: A topic series reads as the topic's name

    @unit
    Scenario: A series grouped by topic is named after the topic
      Given a chart grouped by topic
      And the project's topics name the id "topic_abc" as "Image Generation Requests"
      When the chart names the series for "topic_abc"
      Then the series reads "Image Generation Requests", not the id

    @unit
    Scenario: A series grouped by subtopic is named after the subtopic
      Given a chart grouped by subtopic
      And the project's subtopics name the id "sub_1" as "Logo requests"
      When the chart names the series for "sub_1"
      Then the series reads "Logo requests"

    @unit
    Scenario: Traces without a topic read as not yet in a topic
      Given a chart grouped by topic
      When the chart names the bucket of traces that have no topic
      Then the series reads "No topic yet", not "Topic unknown"

    @unit
    Scenario: A topic name is shown exactly as clustering wrote it
      Given a chart with one series, grouped by topic
      And a topic is named "Login Contains error handling"
      When the chart names the series for that topic
      Then the series reads "Login Contains error handling", untouched by the built-in label rewrites

  Rule: A topic the names do not cover still shows

    @unit
    Scenario: A topic whose name has not loaded keeps its id
      Given a chart grouped by topic
      And the topic names have not loaded, or do not include "topic_new"
      When the chart names the series for "topic_new"
      Then the series still reads its id, so no bucket goes unnamed

    @unit
    Scenario: Topic names never rename another group-by's buckets
      Given a chart grouped by user id
      And a topic named "Billing" has the id "u-1"
      When the chart names the series for "u-1"
      Then the series reads "user id u-1"

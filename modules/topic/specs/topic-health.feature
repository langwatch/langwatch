Feature: Topic health for an operator

  An operator checks whether a project's topic clustering is healthy without reading its topics'
  names or its conversations: how many topics and subtopics are stored, and whether the topic
  labels on the last 49 days of conversations still point at a stored topic. A full rebuild once
  deleted earlier pages' topics and left labels pointing at nothing (a dangling label); a rerun
  repairs them, and a conversation the repair could not place is marked with an empty label.
  Trace counts the labels, because it owns the conversations; topic names the known ids.

  @unit
  Scenario: Topic health counts the stored topics and classifies the labels against them
    Given a project stores two topics and one subtopic
    When an operator asks for the project's topic health
    Then it answers two topics and one subtopic
    And trace is asked to count the labels against exactly those topic and subtopic ids
    And the answer carries the label counts and weeks trace returned, with no topic name

  @unit
  Scenario: Topic health carries the last clustering run's state
    Given a project whose last clustering run failed with an error code
    When an operator asks for the project's topic health
    Then it answers when that run happened, its outcome, its mode, its error code and whether a run is in progress

  @integration
  Scenario: Trace counts conversation labels as resolved, dangling, empty or missing per week
    Given conversations in the last 49 days labelled with a stored topic, a topic no longer stored, an empty label and no label
    And one conversation whose latest version replaced a dangling label with a stored one
    And a conversation older than 49 days and one that was removed
    When trace counts the labels against the stored topic ids
    Then each conversation is counted once, at its latest version, in its week
    And the old and the removed conversations are not counted

  @unit
  Scenario: A week without conversations still answers a bucket of zeros
    Given a project with no conversations in the window's last week
    When trace counts the labels by week
    Then every week the 49-day window touches has a bucket, the quiet one with zero counts

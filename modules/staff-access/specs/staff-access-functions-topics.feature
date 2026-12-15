Feature: Topic ops functions
  A staff session checks whether topic clustering is healthy for the approved organization:
  how many topics each project stores, and whether the topic labels on its recent conversations
  still point at a stored topic. Ids and counts only, never a topic's name or a conversation's
  text. Topic answers through its Api and reads the labels through trace. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: org.topic_health answers stored topics and how each project's labels resolve
    Given ACME's project stores topics and its conversations carry resolved, dangling and empty labels
    When the agent calls "org.topic_health"
    Then the project's row carries its topic and subtopic counts
    And how many conversations of the last 49 days resolve, dangle, were marked unassignable or carry no label
    And when the last clustering run finished, how it ended and whether one is running
    And no topic name and no conversation text

  @integration
  Scenario: org.topic_health splits the labels per week when asked
    Given ACME's project stores topics and its conversations carry resolved, dangling and empty labels
    When the agent calls "org.topic_health" with weekly buckets
    Then the project's row carries one bucket per week, each with its own label counts
    When the agent calls "org.topic_health" without weekly buckets
    Then the row carries no buckets

  @integration
  Scenario: org.topic_health reads only the page's projects of the approved organization
    Given ACME holds three projects
    When the agent calls "org.topic_health" with a page of two
    Then topic is asked about those two projects only and the page reads on with a cursor
    And no project of another organization is read
